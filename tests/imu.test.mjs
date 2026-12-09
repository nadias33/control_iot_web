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

test('calibrateFromSamples calcula media circular en 359/0 y reduce sensibilidad accidental', () => {
  const engine = new OrientationEngine();
  const cal = engine.calibrateFromSamples([
    { alpha: 358, beta: 34, gamma: -1, screenAngle: 0 },
    { alpha: 2, beta: 36, gamma: 1, screenAngle: 0 },
    { alpha: 359, beta: 35, gamma: 0, screenAngle: 0 },
    { alpha: 1, beta: 35, gamma: 0, screenAngle: 0 }
  ]);
  assert.equal(cal.ok, true);
  assert.equal(cal.samplesUsed, 4);
  assert.ok(Math.abs(circularDeltaDeg(cal.calibration.alpha, 0)) < 1);
  assert.equal(cal.calibration.beta, 35);

  // Pequeña inclinación accidental de 15° permanece en NEUTRAL (sin disparos nerviosos)
  const smallTilt = engine.evaluate({ alpha: 8, beta: 20, gamma: 5, screenAngle: 0 });
  assert.equal(smallTilt.isNeutral, true);
  assert.equal(smallTilt.targetCommand, 'DETENER');
});

test('OrientationEngine filtra ruido, resuelve cabina y detiene conflictos', () => {
  const engine = new OrientationEngine({ emaAlpha: 0.4, cabinDeadzoneDeg: 24, cabinThresholdDeg: 42 });
  assert.equal(engine.evaluate({ alpha: null, beta: 0, gamma: 0 }).valid, false);

  engine.calibrate({ alpha: 355, beta: 30, gamma: 0, screenAngle: 0 });
  assert.equal(engine.evaluate({ alpha: 358, beta: 32, gamma: -2, screenAngle: 0 }).targetCommand, 'DETENER');

  let out = null;
  for (let i = 0; i < 12; i++) {
    out = engine.evaluate({ alpha: 42, beta: 30, gamma: 0, screenAngle: 0 });
  }
  assert.equal(out.targetCommand, 'CABINA_IZQUIERDA');

  engine.updateOptions({ emaAlpha: 1, tracksThresholdDeg: 32 });
  const conflict = engine.evaluate({ alpha: 42, beta: -10, gamma: 38, screenAngle: 0 });
  assert.equal(conflict.conflict, true);
  assert.equal(conflict.targetCommand, 'DETENER');
});

test('ShakeEngine proyecta vertical mundo y valida sacudida calibrada anti-rebote', () => {
  assert.equal(projectWorldVerticalAccel(0, 0, 7.5, 0, 0), 7.5);
  assert.equal(projectWorldVerticalAccel(0, 6.2, 0, 90, 0), 6.2);

  const shake = new ShakeEngine({ thresholdMs2: 9.0, lockoutMs: 1100 });
  // Movimiento suave de 5.5 m/s² ya no dispara por accidente
  assert.equal(shake.processSample({ azWorld: 5.5, nowMs: 500 }).phase, 'IDLE');

  const peak = shake.processSample({ azWorld: 10.5, nowMs: 1000 });
  assert.equal(peak.suspendedOrientation, true);

  const trig = shake.processSample({ azWorld: -5.5, nowMs: 1160 });
  assert.equal(trig.triggered, true);
  assert.equal(trig.targetCommand, 'SUBIR_GARRA');

  const bounce = shake.processSample({ azWorld: 10.0, nowMs: 1400 });
  assert.equal(bounce.triggered, false);
});

test('ImuCommandController exige calibración + neutral, estabilidad 420 ms y bloquea LIVE en simulador', () => {
  const dispatches = [];
  const controller = new ImuCommandController({
    stabilityMs: 420,
    shakePulseMs: 600,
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
  const shake = new ShakeEngine({ thresholdMs2: 9.0 });

  const neutralEval = ori.evaluate({ alpha: 0, beta: 0, gamma: 0, screenAngle: 0 });
  assert.equal(controller.setHoldActive(true, { isNeutral: neutralEval.isNeutral, nowMs: 200 }).armed, true);

  // Inclinación deliberada de -36° (> 32°) sostenida 420 ms -> AVANZAR
  const fwdEval = ori.evaluate({ alpha: 0, beta: -36, gamma: 0, screenAngle: 0 });
  const idleShake = shake.processSample({ azWorld: 0.1, nowMs: 300 });
  controller.processSensors({ orientationEval: fwdEval, shakeEval: idleShake }, 300);
  assert.equal(controller.getState().activeCommand, 'DETENER');
  controller.processSensors({ orientationEval: fwdEval, shakeEval: idleShake }, 740);
  assert.equal(controller.getState().activeCommand, 'AVANZAR');

  controller.setSimulatorActive(true);
  assert.equal(controller.setMode('LIVE').ok, false);
  assert.equal(buildCatalogMap(MOCK_CATALOG).CABINA_IZQUIERDA.id_comando, 21);
  assert.ok(dispatches.some((d) => d.nombre === 'AVANZAR'));
});

test('IMU no traga comandos durante minDispatchIntervalMs, prioriza DETENER y compensa gimbal lock vertical', () => {
  const dispatches = [];
  const controller = new ImuCommandController({
    stabilityMs: 150,
    minDispatchIntervalMs: 300,
    fallbackCatalog: CONFIG.COMANDOS,
    onDispatch: (d) => dispatches.push(d)
  });
  controller.setCatalog(MOCK_CATALOG);
  controller.setConnectivity({ apiReachable: false, wsConnected: true });
  assert.equal(controller.setMode('LIVE').ok, true, 'Debe permitir LIVE cuando WSS está en línea');
  controller.setSensorHealthy(true);
  controller.setCalibrated(true);

  const ori = new OrientationEngine({
    emaAlpha: 1,
    tracksDeadzoneDeg: 12,
    tracksThresholdDeg: 22,
    cabinDeadzoneDeg: 22,
    cabinThresholdDeg: 40
  });
  // Celular sostenido en mano a 65° de inclinación natural (upright)
  ori.calibrate({ alpha: 100, beta: 65, gamma: 0, screenAngle: 0 });
  const neutral = ori.evaluate({ alpha: 100, beta: 65, gamma: 0, screenAngle: 0 });
  assert.equal(controller.setHoldActive(true, { isNeutral: neutral.isNeutral, nowMs: 100 }).armed, true);

  const idleShake = { suspendedOrientation: false, triggered: false };

  // Inclinación derecha con salto de alpha (+50° por gimbal lock a beta=65°) NO dispara CONFLICTO_EJES
  const rightTilt = ori.evaluate({ alpha: 150, beta: 65, gamma: 26, screenAngle: 0 });
  assert.equal(rightTilt.conflict, false);
  assert.equal(rightTilt.targetCommand, 'GIRAR_DERECHA');

  // Sostiene 160 ms -> despacha GIRAR_DERECHA en t=560
  controller.processSensors({ orientationEval: rightTilt, shakeEval: idleShake }, 400);
  controller.processSensors({ orientationEval: rightTilt, shakeEval: idleShake }, 560);
  assert.equal(controller.getState().activeCommand, 'GIRAR_DERECHA');

  // Regresa a neutral solo 80 ms después (< 300 ms minDispatchIntervalMs): DETENER SIEMPRE debe enviarse
  controller.processSensors({ orientationEval: neutral, shakeEval: idleShake }, 640);
  assert.equal(controller.getState().activeCommand, 'DETENER');
  assert.equal(dispatches[dispatches.length - 1].canonicalName, 'DETENER');

  // Vuelve a inclinar 180 ms después (t=820 < 640+300=940): espera SIN corromper activeCommand y SÍ despacha en t=960
  controller.processSensors({ orientationEval: rightTilt, shakeEval: idleShake }, 660);
  controller.processSensors({ orientationEval: rightTilt, shakeEval: idleShake }, 820);
  assert.equal(controller.getState().activeCommand, 'DETENER', 'Mientras espera intervalo mínimo no debe marcar activo');
  controller.processSensors({ orientationEval: rightTilt, shakeEval: idleShake }, 960);
  assert.equal(controller.getState().activeCommand, 'GIRAR_DERECHA', 'Al cumplirse el intervalo debe despachar');
  assert.equal(dispatches.filter((d) => d.canonicalName === 'GIRAR_DERECHA').length, 2);
});
