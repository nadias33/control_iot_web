import test from 'node:test';
import assert from 'node:assert/strict';

import {
  OrientationEngine,
  circularDeltaDeg,
  remapAnglesByScreenOrientation
} from '../js/imu/orientation-engine.js';
import { ShakeEngine, projectWorldVerticalAccel } from '../js/imu/shake-engine.js';
import { ImuCommandController, buildCatalogMap } from '../js/imu/command-controller.js';
import { CONFIG } from '../js/config.js';

const MOCK_CATALOG = [
  { id_comando: 1, nombre: 'AVANZAR', codigo: 1, activo: true },
  { id_comando: 2, nombre: 'RETROCEDER', codigo: 2, activo: true },
  { id_comando: 3, nombre: 'GIRAR_IZQUIERDA', codigo: 3, activo: true },
  { id_comando: 4, nombre: 'GIRAR_DERECHA', codigo: 4, activo: true },
  { id_comando: 5, nombre: 'SUBIR_GARRA', codigo: 5, activo: true },
  { id_comando: 6, nombre: 'BAJAR_GARRA', codigo: 6, activo: true },
  { id_comando: 7, nombre: 'LUZ', codigo: 7, activo: true },
  { id_comando: 8, nombre: 'SONIDO', codigo: 8, activo: true },
  { id_comando: 9, nombre: 'DETENER', codigo: 9, activo: true },
  { id_comando: 21, nombre: 'CABINA_IZQUIERDA', codigo: 10, activo: true },
  { id_comando: 22, nombre: 'CABINA_DERECHA', codigo: 11, activo: true },
  { id_comando: 23, nombre: 'VELOCIDAD', codigo: 12, activo: true },
  { id_comando: 24, nombre: 'DEMO_AUTO', codigo: 13, activo: true }
];

test('circularDeltaDeg maneja cruce 359° <-> 0° sin discontinuidad', () => {
  assert.equal(circularDeltaDeg(1, 359), 2);
  assert.equal(circularDeltaDeg(359, 1), -2);
  assert.equal(circularDeltaDeg(15, 345), 30);
  assert.equal(circularDeltaDeg(330, 10), -40);
});

test('remapAnglesByScreenOrientation normaliza pantalla 0/90/180/270', () => {
  assert.deepEqual(remapAnglesByScreenOrientation(20, -10, 0), { pitch: 20, roll: -10, normalizedAngle: 0 });
  assert.deepEqual(remapAnglesByScreenOrientation(20, -10, 90), { pitch: 10, roll: 20, normalizedAngle: 90 });
  assert.deepEqual(remapAnglesByScreenOrientation(20, -10, 180), { pitch: -20, roll: 10, normalizedAngle: 180 });
  assert.deepEqual(remapAnglesByScreenOrientation(20, -10, 270), { pitch: -10, roll: -20, normalizedAngle: 270 });
});

test('OrientationEngine detecta neutral, filtra ruido, resuelve cabina y detiene conflictos', () => {
  const engine = new OrientationEngine({ emaAlpha: 0.4, cabinDeadzoneDeg: 15, cabinThresholdDeg: 28 });
  assert.equal(engine.evaluate({ alpha: null, beta: 0, gamma: 0 }).valid, false);

  engine.calibrate({ alpha: 355, beta: 30, gamma: 0, screenAngle: 0 });
  assert.equal(engine.evaluate({ alpha: 358, beta: 32, gamma: -2, screenAngle: 0 }).targetCommand, 'DETENER');

  let out = null;
  for (let i = 0; i < 10; i++) {
    out = engine.evaluate({ alpha: 26, beta: 30, gamma: 0, screenAngle: 0 });
  }
  assert.equal(out.targetCommand, 'CABINA_IZQUIERDA');

  engine.updateOptions({ emaAlpha: 1 });
  const conflict = engine.evaluate({ alpha: 26, beta: 5, gamma: 25, screenAngle: 0 });
  assert.equal(conflict.conflict, true);
  assert.equal(conflict.targetCommand, 'DETENER');
});

test('ShakeEngine proyecta vertical mundo y valida sacudida + frenado anti-rebote', () => {
  assert.equal(projectWorldVerticalAccel(0, 0, 7.5, 0, 0), 7.5);
  assert.equal(projectWorldVerticalAccel(0, 6.2, 0, 90, 0), 6.2);

  const shake = new ShakeEngine();
  const peak = shake.processSample({ azWorld: 7.0, nowMs: 1000 });
  assert.equal(peak.suspendedOrientation, true);

  const trig = shake.processSample({ azWorld: -4.0, nowMs: 1150 });
  assert.equal(trig.triggered, true);
  assert.equal(trig.targetCommand, 'SUBIR_GARRA');

  const bounce = shake.processSample({ azWorld: 6.5, nowMs: 1300 });
  assert.equal(bounce.triggered, false);
});

test('ImuCommandController exige hold + neutral, suspende en sacudida y bloquea LIVE en simulador', () => {
  const dispatches = [];
  const controller = new ImuCommandController({
    stabilityMs: 250,
    shakePulseMs: 500,
    minDispatchIntervalMs: 100,
    fallbackCatalog: CONFIG.COMANDOS,
    onDispatch: (d) => dispatches.push(d)
  });
  controller.setCatalog(MOCK_CATALOG);
  controller.setConnectivity({ apiReachable: true, wsConnected: true });
  controller.setSensorHealthy(true);
  controller.setCalibrated(true);

  const ori = new OrientationEngine({ emaAlpha: 1 });
  ori.calibrate({ alpha: 0, beta: 0, gamma: 0, screenAngle: 0 });
  const shake = new ShakeEngine();

  const neutralEval = ori.evaluate({ alpha: 0, beta: 0, gamma: 0, screenAngle: 0 });
  assert.equal(controller.setHoldActive(true, { isNeutral: neutralEval.isNeutral, nowMs: 200 }).armed, true);

  const fwdEval = ori.evaluate({ alpha: 0, beta: -25, gamma: 0, screenAngle: 0 });
  const idleShake = shake.processSample({ azWorld: 0.1, nowMs: 300 });
  controller.processSensors({ orientationEval: fwdEval, shakeEval: idleShake }, 300);
  controller.processSensors({ orientationEval: fwdEval, shakeEval: idleShake }, 560);
  assert.equal(controller.getState().activeCommand, 'AVANZAR');

  shake.processSample({ azWorld: 7.2, nowMs: 700 });
  const sTrig = shake.processSample({ azWorld: -4.2, nowMs: 850 });
  controller.processSensors({ orientationEval: fwdEval, shakeEval: sTrig }, 850);
  assert.equal(controller.getState().activeCommand, 'SUBIR_GARRA');
  assert.equal(controller.getState().needsNeutralAfterShake, true);

  controller.setSimulatorActive(true);
  assert.equal(controller.setMode('LIVE').ok, false);
  assert.equal(buildCatalogMap(MOCK_CATALOG).CABINA_IZQUIERDA.id_comando, 21);
  assert.ok(dispatches.length >= 2);
});
