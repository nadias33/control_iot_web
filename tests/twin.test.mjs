import test from 'node:test';
import assert from 'node:assert/strict';

import { KINEMATIC_LIMITS, DIMENSION_DEVIATION_TABLE, HIERARCHY_NODE_NAMES } from '../js/twin/excavator-spec.js';
import {
  ExcavatorKinematicsEngine,
  computePistonGeometry,
  wrapAngleRad,
  resolveCanonicalCommand
} from '../js/twin/kinematics-engine.js';
import { INPUT_MODALITIES, InputModalityArbiter } from '../js/twin/input-arbiter.js';

test('computePistonGeometry calcula longitud, punto medio y vector unitario exactos', () => {
  const g = computePistonGeometry({ x: 0, y: 0, z: 0 }, { x: 0, y: 3, z: 4 });
  assert.equal(g.length, 5);
  assert.deepEqual(g.midpoint, { x: 0, y: 1.5, z: 2 });
  assert.ok(Math.abs(g.direction.y - 0.6) < 1e-6);
  assert.ok(Math.abs(g.direction.z - 0.8) < 1e-6);
  assert.ok(DIMENSION_DEVIATION_TABLE.length >= 8);
  assert.equal(HIERARCHY_NODE_NAMES.cab, 'cabina_blanca');
});

test('ExcavatorKinematicsEngine aplica desplazamiento diferencial, orugas independientes y límites sin colisión', () => {
  const eng = new ExcavatorKinematicsEngine({ vehicleId: 1 });
  assert.equal(eng.getSnapshot().mode, 'DEMO');
  assert.equal(eng.getSnapshot().realArmed, false);

  // Avance con delta acotado (un salto enorme de 2 s se acota a maxDeltaSec = 0.05 s)
  eng.applyDemoCommand('AVANZAR', 2000);
  eng.step(2.0);
  const afterFwd = eng.getSnapshot();
  assert.ok(afterFwd.pose.z > 0 && afterFwd.pose.z < 0.1, 'Delta debe estar acotado sin saltos bruscos');
  assert.equal(afterFwd.pose.trackLeftOffset, afterFwd.pose.trackRightOffset);

  // Giro diferencial a la izquierda: oruga izq y der se mueven en sentidos opuestos
  eng.applyDemoCommand('GIRAR_IZQUIERDA', 2000);
  eng.step(0.05);
  const afterTurn = eng.getSnapshot();
  assert.ok(afterTurn.pose.headingRad > 0);
  assert.notEqual(afterTurn.pose.trackLeftOffset, afterTurn.pose.trackRightOffset);

  // Límites articulares de brazo/cucharón (muchos pasos nunca rompen los límites ni generan deriva)
  eng.applyDemoCommand('BAJAR_GARRA', 9000);
  for (let i = 0; i < 80; i += 1) eng.step(0.05);
  const low = eng.getSnapshot().pose;
  assert.ok(low.boomPitchRad >= KINEMATIC_LIMITS.boomPitchMinRad);
  assert.ok(low.stickPitchRad <= KINEMATIC_LIMITS.stickPitchMaxRad);
  assert.ok(low.bucketPitchRad <= KINEMATIC_LIMITS.bucketPitchMaxRad);

  eng.applyDemoCommand('SUBIR_GARRA', 9000);
  for (let i = 0; i < 80; i += 1) eng.step(0.05);
  const high = eng.getSnapshot().pose;
  assert.ok(high.boomPitchRad <= KINEMATIC_LIMITS.boomPitchMaxRad);
  assert.ok(high.stickPitchRad >= KINEMATIC_LIMITS.stickPitchMinRad);
  assert.ok(high.bucketPitchRad >= KINEMATIC_LIMITS.bucketPitchMinRad);

  // Toggles discretos: LUZ inicia encendida (como la excavadora física 970 TOP) y VELOCIDAD inicia normal
  assert.equal(eng.getSnapshot().pose.lightOn, true);
  eng.applyDemoCommand('LUZ');
  assert.equal(eng.getSnapshot().pose.lightOn, false);
  eng.toggleLightLocalOnly();
  assert.equal(eng.getSnapshot().pose.lightOn, true);
  eng.applyDemoCommand('VELOCIDAD');
  assert.equal(eng.getSnapshot().pose.highSpeed, true);
  assert.ok(Math.abs(wrapAngleRad(Math.PI * 3) + Math.PI) < 1e-6 || Math.abs(wrapAngleRad(Math.PI * 3) - Math.PI) < 1e-6);
});

test('WSS filtra vehículo, ignora duplicados/obsoletos y desconexión desarma sin replay', () => {
  const eng = new ExcavatorKinematicsEngine({ vehicleId: 1 });
  // No puede entrar a REAL sin WSS
  assert.equal(eng.setMode('REAL').ok, false);

  eng.setWsConnected(true);
  assert.equal(eng.setMode('REAL').ok, true);
  assert.equal(eng.getSnapshot().realArmed, false); // Desarmado por defecto
  assert.equal(eng.setRealArmed(true).ok, true);

  // Evento de otro vehículo ignorado
  const wrongVeh = eng.applyWssEvent('MOVIMIENTO_INDIVIDUAL', {
    id_vehiculo: 2,
    comando: 'AVANZAR',
    codigo: 1,
    timestamp: '2026-12-07T11:30:00.000Z'
  }, 1000);
  assert.equal(wrongVeh.applied, false);

  // Evento válido de vehículo #1 aceptado
  const okEv = eng.applyWssEvent('MOVIMIENTO_INDIVIDUAL', {
    id_vehiculo: 1,
    comando: 'CABINA_DERECHA',
    codigo: 11,
    origen: 'VOZ_CABINA_DERECHA',
    timestamp: '2026-12-07T11:30:05.000Z'
  }, 1050);
  assert.equal(okEv.applied, true);
  assert.equal(eng.getSnapshot().activeCommand, 'CABINA_DERECHA');

  // Duplicado en < 120 ms ignorado
  const dupEv = eng.applyWssEvent('MOVIMIENTO_INDIVIDUAL', {
    id_vehiculo: 1,
    comando: 'CABINA_DERECHA',
    codigo: 11,
    origen: 'VOZ_CABINA_DERECHA',
    timestamp: '2026-12-07T11:30:05.000Z'
  }, 1090);
  assert.equal(dupEv.applied, false);

  // Evento obsoleto con timestamp anterior ignorado
  const staleEv = eng.applyWssEvent('MOVIMIENTO_INDIVIDUAL', {
    id_vehiculo: 1,
    comando: 'AVANZAR',
    codigo: 1,
    timestamp: '2026-12-07T11:29:59.000Z'
  }, 1500);
  assert.equal(staleEv.applied, false);

  // Pérdida de WSS desarma y detiene; reconexión no re-arma ni hace replay
  eng.setWsConnected(false);
  assert.equal(eng.getSnapshot().realArmed, false);
  assert.equal(eng.getSnapshot().activeCommand, 'DETENER');

  eng.setWsConnected(true);
  assert.equal(eng.getSnapshot().realArmed, false);
  assert.equal(eng.getSnapshot().activeCommand, 'DETENER');
  assert.equal(resolveCanonicalCommand({ codigo: 10 }), 'CABINA_IZQUIERDA');
});

test('InputModalityArbiter mantiene una sola entrada activa y dispara STOP al cambiar', () => {
  const switches = [];
  const arbiter = new InputModalityArbiter({
    onSwitchStop: (ev) => switches.push(ev)
  });

  assert.equal(arbiter.getActive(), INPUT_MODALITIES.CONTROL_JOYSTICK);
  assert.equal(arbiter.activate(INPUT_MODALITIES.CONTROL_JOYSTICK).changed, false);
  assert.equal(switches.length, 0);

  const r1 = arbiter.activate(INPUT_MODALITIES.SENSORES_IMU);
  assert.equal(r1.changed, true);
  assert.equal(arbiter.getActive(), INPUT_MODALITIES.SENSORES_IMU);
  assert.equal(switches.length, 1);

  const r2 = arbiter.activate(INPUT_MODALITIES.TWIN_3D);
  assert.equal(r2.changed, true);
  assert.equal(switches.length, 2);
});

test('Gemelo 3D refleja movimientos WSS sin importar el origen (IMU, Manos CV, Voz Mickey, Joystick)', () => {
  const eng = new ExcavatorKinematicsEngine({ vehicleId: 1 });
  eng.setWsConnected(true);

  const sources = [
    { origen: 'IMU_INCLINAR_ADELANTE', comando: 'AVANZAR', codigo: 1, ts: '2026-12-07T11:40:01.000Z', t: 1000 },
    { origen: 'CV_SUBIR_GARRA', comando: 'SUBIR_GARRA', codigo: 5, ts: '2026-12-07T11:40:02.000Z', t: 2000 },
    { origen: 'VOZ_CABINA_DERECHA', comando: 'CABINA_DERECHA', codigo: 11, ts: '2026-12-07T11:40:03.000Z', t: 3000 },
    { origen: 'JOY_DER_GIRAR_DERECHA', comando: 'GIRAR_DERECHA', codigo: 4, ts: '2026-12-07T11:40:04.000Z', t: 4000 }
  ];

  for (const s of sources) {
    const res = eng.applyWssEvent('MOVIMIENTO_INDIVIDUAL', {
      id_vehiculo: 1,
      comando: s.comando,
      codigo: s.codigo,
      origen: s.origen,
      timestamp: s.ts
    }, s.t);
    assert.equal(res.applied, true, `Debió reflejar movimiento de ${s.origen}`);
    assert.equal(eng.getSnapshot().activeCommand, s.comando);
    assert.equal(eng.getSnapshot().activeOrigin, s.origen);
  }
});

test('Espejo en vivo (Joysticks, CV, IMU, Voz) mueve de inmediato, respeta STOP y evita doble toggle con eco WSS', () => {
  const eng = new ExcavatorKinematicsEngine({ vehicleId: 1 });
  eng.setWsConnected(true);

  // 1. Joystick izquierdo empuja AVANZAR (igualado a DURACION_MANUAL_MS = 3000 ms del ESP8266 RN10)
  const mir = eng.applyLiveMirrorCommand({
    comando: 'AVANZAR',
    codigo: 1,
    origen: 'JOY_IZQ_AVANZAR',
    isLive: true
  }, 1000);
  assert.equal(mir.applied, true);
  assert.equal(eng.getSnapshot().activeCommand, 'AVANZAR');
  assert.equal(eng.getSnapshot().motionRemainingMs, 3000);

  // 2. Eco WSS 40 ms después sin duracion_ms mantiene la ventana RN10 de 3000 ms
  eng.applyWssEvent('MOVIMIENTO_INDIVIDUAL', {
    id_vehiculo: 1,
    comando: 'AVANZAR',
    codigo: 1,
    origen: 'JOY_IZQ_AVANZAR',
    timestamp: '2026-12-07T12:00:01.000Z'
  }, 1040);
  assert.equal(eng.getSnapshot().activeCommand, 'AVANZAR');
  assert.equal(eng.getSnapshot().motionRemainingMs, 3000);

  // 3. Soltar joystick -> DETENER frena de inmediato
  eng.applyLiveMirrorCommand({ comando: 'DETENER', codigo: 9, origen: 'JOY_NEUTRO', isLive: true }, 1500);
  assert.equal(eng.getSnapshot().activeCommand, 'DETENER');
  assert.equal(eng.getSnapshot().motionRemainingMs, 0);

  // 4. Toggle discreto LUZ local (arranca ON -> apaga a OFF) + eco WSS lento 1400 ms después NO hace doble toggle
  assert.equal(eng.getSnapshot().pose.lightOn, true);
  eng.applyLiveMirrorCommand({ comando: 'LUZ', codigo: 7, origen: 'CONTROL_LUZ', isLive: true }, 2000);
  assert.equal(eng.getSnapshot().pose.lightOn, false);

  const echoLuz = eng.applyWssEvent('MOVIMIENTO_INDIVIDUAL', {
    id_vehiculo: 1,
    comando: 'LUZ',
    codigo: 7,
    origen: 'CONTROL_LUZ',
    timestamp: '2026-12-07T12:00:03.400Z'
  }, 3400);
  assert.equal(echoLuz.applied, true);
  assert.equal(echoLuz.deduplicatedToggle, true);
  assert.equal(eng.getSnapshot().pose.lightOn, false, 'Un eco WSS lento (1400 ms) no debe volver a poner verde la luz apagada');

  // 5. Segundo toque intencional sí vuelve a encender la luz y consume su propio eco sin invertir
  eng.applyLiveMirrorCommand({ comando: 'LUZ', codigo: 7, origen: 'CONTROL_LUZ', isLive: true }, 4000);
  assert.equal(eng.getSnapshot().pose.lightOn, true);
  const echoLuz2 = eng.applyWssEvent('MOVIMIENTO_INDIVIDUAL', {
    id_vehiculo: 1,
    comando: 'LUZ',
    codigo: 7,
    origen: 'CONTROL_LUZ',
    timestamp: '2026-12-07T12:00:05.200Z'
  }, 5200);
  assert.equal(echoLuz2.deduplicatedToggle, true);
  assert.equal(eng.getSnapshot().pose.lightOn, true);

  // 6. Toggle discreto SONIDO (arranca ON -> apaga a OFF) + eco WSS lento 1600 ms después NO invierte
  assert.equal(eng.getSnapshot().pose.soundOn, true);
  eng.step(0.05);
  assert.ok(eng.getSnapshot().pose.soundWavePhase > 0, 'Con sonido ON las ondas deben animarse');

  eng.applyLiveMirrorCommand({ comando: 'SONIDO', codigo: 8, origen: 'CONTROL_SONIDO', isLive: true }, 6000);
  assert.equal(eng.getSnapshot().pose.soundOn, false);
  const echoSon = eng.applyWssEvent('MOVIMIENTO_INDIVIDUAL', {
    id_vehiculo: 1,
    comando: 'SONIDO',
    codigo: 8,
    origen: 'CONTROL_SONIDO',
    timestamp: '2026-12-08T20:10:01.600Z'
  }, 7600);
  assert.equal(echoSon.deduplicatedToggle, true);
  assert.equal(eng.getSnapshot().pose.soundOn, false, 'Un eco WSS lento (1600 ms) no debe volver a poner verde el sonido apagado');

  // Evento externo real de otro dispositivo (sin toque local pendiente) SÍ sincroniza
  const extSon = eng.applyWssEvent('MOVIMIENTO_INDIVIDUAL', {
    id_vehiculo: 1,
    comando: 'SONIDO',
    codigo: 8,
    origen: 'OTRO_CONTROL',
    timestamp: '2026-12-08T20:10:05.000Z'
  }, 11000);
  assert.equal(extSon.deduplicatedToggle, undefined);
  assert.equal(eng.getSnapshot().pose.soundOn, true);

  eng.toggleSoundLocalOnly();
  assert.equal(eng.getSnapshot().pose.soundOn, false);
});

test('DEMO_AUTO (#13) no se congela con el eco WSS y DEMO RDS (DEMO_INICIO/DEMO_MOVIMIENTO) anima cada paso', () => {
  const eng = new ExcavatorKinematicsEngine({ vehicleId: 1 });
  eng.setWsConnected(true);

  // Caso A: switch Demo (DEMO_AUTO #13) en Control + eco WSS 35 ms después
  eng.applyLiveMirrorCommand({ comando: 'DEMO_AUTO', codigo: 13, origen: 'CONTROL_DEMO_AUTO', isLive: true }, 1000);
  assert.equal(eng.getSnapshot().demoSequenceActive, true);
  assert.equal(eng.getSnapshot().activeCommand, 'AVANZAR');

  const echoDemo = eng.applyWssEvent('MOVIMIENTO_INDIVIDUAL', {
    id_vehiculo: 1,
    comando: 'DEMO_AUTO',
    codigo: 13,
    origen: 'CONTROL_DEMO_AUTO',
    timestamp: '2026-12-08T20:00:01.000Z'
  }, 1035);
  assert.equal(echoDemo.applied, true);
  assert.equal(eng.getSnapshot().demoSequenceActive, true, 'El eco WSS de DEMO_AUTO nunca debe cancelar la secuencia');
  assert.equal(eng.getSnapshot().activeCommand, 'AVANZAR');

  // Avanza 1.3s en pasos de 50 ms -> debe pasar automáticamente al paso 2 (GIRAR_DERECHA) y desplazar Z
  for (let i = 0; i < 26; i += 1) eng.step(0.05);
  assert.ok(eng.getSnapshot().pose.z > 0.5, 'La excavadora debió moverse en paso 1 del DEMO_AUTO');
  assert.equal(eng.getSnapshot().activeCommand, 'GIRAR_DERECHA');

  // Caso B: DEMO de servidor RDS (DEMO_INICIO -> DEMO_MOVIMIENTO x2 -> DEMO_FIN)
  eng.applyWssEvent('DEMO_INICIO', { id_vehiculo: 1, id_demo: 5, total_movimientos: 2 }, 3000);
  assert.equal(eng.getSnapshot().demoSequenceActive, false);

  const step1 = eng.applyWssEvent('DEMO_MOVIMIENTO', {
    orden: 1,
    id_comando: 10,
    comando: 'CABINA_IZQUIERDA',
    codigo: 10,
    duracion_ms: 1500,
    pausa_ms: 200,
    timestamp: '2026-12-08T20:00:03.000Z'
  }, 3050);
  assert.equal(step1.applied, true);
  assert.equal(eng.getSnapshot().activeCommand, 'CABINA_IZQUIERDA');
  for (let i = 0; i < 10; i += 1) eng.step(0.05);
  assert.ok(eng.getSnapshot().pose.cabinYawRad > 0.2, 'La cabina debió girar en DEMO_MOVIMIENTO');

  // Paso 2 con el mismo comando y orden distinto no se descarta como duplicado
  const step2 = eng.applyWssEvent('DEMO_MOVIMIENTO', {
    orden: 2,
    id_comando: 10,
    comando: 'CABINA_IZQUIERDA',
    codigo: 10,
    duracion_ms: 1000,
    pausa_ms: 0,
    timestamp: '2026-12-08T20:00:03.000Z'
  }, 3100);
  assert.equal(step2.applied, true);

  eng.applyWssEvent('DEMO_FIN', { id_vehiculo: 1, id_demo: 5 }, 5000);
  assert.equal(eng.getSnapshot().activeCommand, 'DETENER');
});

test('TwinView se instancia sin lanzar TypeError antes de init() cuando el motor emite estado inicial', async () => {
  const { TwinView } = await import('../js/components/twinView.js');
  const tv = new TwinView();
  assert.equal(tv.engine.getSnapshot().activeCommand, 'DETENER');
  const res = tv.mirrorCommand({ comando: 'AVANZAR', codigo: 1, origen: 'JOY_IZQ_AVANZAR', isLive: true });
  assert.equal(res.applied, true);
  assert.equal(tv.engine.getSnapshot().activeCommand, 'AVANZAR');
});
