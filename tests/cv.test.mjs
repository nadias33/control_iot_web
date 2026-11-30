import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeHandedness } from '../js/cv/hand-tracker.js';
import {
  LANDMARK,
  GestureEngine,
  analyzeFingerStates,
  computeHandVector
} from '../js/cv/gesture-engine.js';
import { CvCommandController } from '../js/cv/command-controller.js';

/**
 * Construye una mano sintética de 21 landmarks con proporciones anatómicas reales.
 */
function buildSyntheticHand({
  side = 'LEFT',
  mirrored = true,
  wristX = 0.5,
  wristY = 0.62,
  palmSize = 0.15,
  tiltDeg = 0,
  fingers = { thumb: true, index: true, middle: true, ring: true, pinky: true },
  pinch = false,
  handednessScore = 0.95
} = {}) {
  const s = side === 'RIGHT' ? 1 : -1;
  const rad = (tiltDeg * Math.PI) / 180;
  const ux = Math.sin(rad);
  const uy = -Math.cos(rad);
  const rx = Math.cos(rad);
  const ry = Math.sin(rad);

  const toRaw = (lateralUnits, axialUnits) => {
    const vx = wristX + lateralUnits * palmSize * rx + axialUnits * palmSize * ux;
    const vy = wristY + lateralUnits * palmSize * ry + axialUnits * palmSize * uy;
    return {
      x: mirrored ? 1 - vx : vx,
      y: vy,
      z: 0
    };
  };

  const lm = new Array(21);
  lm[LANDMARK.WRIST] = toRaw(0, 0);

  // Pulgar
  lm[LANDMARK.THUMB_CMC] = toRaw(-0.42 * s, 0.30);
  lm[LANDMARK.THUMB_MCP] = toRaw(-0.70 * s, 0.56);
  if (pinch) {
    lm[LANDMARK.THUMB_IP] = toRaw(-0.58 * s, 0.85);
    lm[LANDMARK.THUMB_TIP] = toRaw(-0.44 * s, 1.24);
  } else if (fingers.thumb) {
    lm[LANDMARK.THUMB_IP] = toRaw(-0.98 * s, 0.78);
    lm[LANDMARK.THUMB_TIP] = toRaw(-1.24 * s, 1.00);
  } else {
    lm[LANDMARK.THUMB_IP] = toRaw(-0.35 * s, 0.70);
    lm[LANDMARK.THUMB_TIP] = toRaw(0.08 * s, 0.80);
  }

  const buildLong = (mcpIdx, pipIdx, dipIdx, tipIdx, lat, ax, extended, pinchTarget = false) => {
    lm[mcpIdx] = toRaw(lat, ax);
    if (pinchTarget) {
      lm[pipIdx] = toRaw(lat - 0.05 * s, ax + 0.18);
      lm[dipIdx] = toRaw(lat - 0.08 * s, ax + 0.25);
      lm[tipIdx] = toRaw(-0.42 * s, 1.25);
      return;
    }
    if (extended) {
      lm[pipIdx] = toRaw(lat, ax + 0.35);
      lm[dipIdx] = toRaw(lat, ax + 0.58);
      lm[tipIdx] = toRaw(lat, ax + 0.82);
    } else {
      lm[pipIdx] = toRaw(lat, ax + 0.24);
      lm[dipIdx] = toRaw(lat, ax + 0.08);
      lm[tipIdx] = toRaw(lat, ax - 0.14);
    }
  };

  buildLong(LANDMARK.INDEX_MCP, LANDMARK.INDEX_PIP, LANDMARK.INDEX_DIP, LANDMARK.INDEX_TIP, -0.35 * s, 0.96, fingers.index, pinch);
  buildLong(LANDMARK.MIDDLE_MCP, LANDMARK.MIDDLE_PIP, LANDMARK.MIDDLE_DIP, LANDMARK.MIDDLE_TIP, 0, 1.00, fingers.middle);
  buildLong(LANDMARK.RING_MCP, LANDMARK.RING_PIP, LANDMARK.RING_DIP, LANDMARK.RING_TIP, 0.30 * s, 0.94, fingers.ring);
  buildLong(LANDMARK.PINKY_MCP, LANDMARK.PINKY_PIP, LANDMARK.PINKY_DIP, LANDMARK.PINKY_TIP, 0.58 * s, 0.84, fingers.pinky);

  return {
    side,
    rawHandedness: mirrored ? (side === 'LEFT' ? 'Left' : 'Right') : (side === 'LEFT' ? 'Right' : 'Left'),
    handednessScore,
    landmarks: lm
  };
}

const RDS_CATALOG_EXCAVATOR = [
  { id_comando: 1, nombre: 'AVANZAR', codigo: 1, activo: 1 },
  { id_comando: 2, nombre: 'RETROCEDER', codigo: 2, activo: 1 },
  { id_comando: 3, nombre: 'GIRAR_IZQUIERDA', codigo: 3, activo: 1 },
  { id_comando: 4, nombre: 'GIRAR_DERECHA', codigo: 4, activo: 1 },
  { id_comando: 5, nombre: 'SUBIR_GARRA', codigo: 5, activo: 1 },
  { id_comando: 6, nombre: 'BAJAR_GARRA', codigo: 6, activo: 1 },
  { id_comando: 7, nombre: 'LUZ', codigo: 7, activo: 1 },
  { id_comando: 8, nombre: 'SONIDO', codigo: 8, activo: 1 },
  { id_comando: 9, nombre: 'DETENER', codigo: 9, activo: 1 },
  { id_comando: 21, nombre: 'CABINA_IZQUIERDA', codigo: 10, activo: 1 },
  { id_comando: 22, nombre: 'CABINA_DERECHA', codigo: 11, activo: 1 },
  { id_comando: 23, nombre: 'VELOCIDAD', codigo: 12, activo: 1 },
  { id_comando: 24, nombre: 'DEMO_AUTO', codigo: 13, activo: 1 }
];

test('normalizeHandedness respeta coordenadas espejo vs sin espejo', () => {
  assert.equal(normalizeHandedness('Left', true), 'LEFT');
  assert.equal(normalizeHandedness('Right', true), 'RIGHT');
  assert.equal(normalizeHandedness('Left', false), 'RIGHT');
  assert.equal(normalizeHandedness('Right', false), 'LEFT');
  assert.equal(normalizeHandedness('Other', true), 'UNKNOWN');
});

test('Geometría: inclinación, vector palma y estados de dedos en mano sintética', () => {
  const hand = buildSyntheticHand({ side: 'LEFT', tiltDeg: -28, wristY: 0.62 });
  const vec = computeHandVector(hand.landmarks, true);
  assert.ok(Math.abs(vec.tiltDeg - (-28)) < 1.5);

  const states = analyzeFingerStates(hand.landmarks, true);
  assert.equal(states.extendedCount, 5);
  assert.equal(states.isFist, false);
});

test('Mano izquierda: calibración, zona muerta, desplazamiento e histéresis', () => {
  const engine = new GestureEngine({ mirrored: true });
  const neutralHand = buildSyntheticHand({ side: 'LEFT', tiltDeg: 0, wristY: 0.60 });
  const cal = engine.calibrate([neutralHand]);
  assert.equal(cal.ok, true);

  assert.equal(engine.evaluate([neutralHand]).commandKey, 'NEUTRO');

  // Dentro de zona muerta (+/- 10 deg < 14 deg) -> NEUTRO
  const insideDeadzone = buildSyntheticHand({ side: 'LEFT', tiltDeg: -10, wristY: 0.60 });
  assert.equal(engine.evaluate([insideDeadzone]).commandKey, 'NEUTRO');

  // Inclinación a la izquierda (-28 deg <= -24 deg) -> GIRAR_IZQUIERDA
  const turnLeft = buildSyntheticHand({ side: 'LEFT', tiltDeg: -28, wristY: 0.60 });
  assert.equal(engine.evaluate([turnLeft]).commandKey, 'GIRAR_IZQUIERDA');

  // Histéresis: al regresar a -21 deg (entre umbral 24 y salida 24-5=19), mantiene GIRAR_IZQUIERDA
  const hysteresisHold = buildSyntheticHand({ side: 'LEFT', tiltDeg: -21, wristY: 0.60 });
  assert.equal(engine.evaluate([hysteresisHold]).commandKey, 'GIRAR_IZQUIERDA');

  // Al cruzar salida (-10 deg), vuelve a NEUTRO
  assert.equal(engine.evaluate([insideDeadzone]).commandKey, 'NEUTRO');

  // Inclinación derecha (+28 deg) -> GIRAR_DERECHA
  const turnRight = buildSyntheticHand({ side: 'LEFT', tiltDeg: 28, wristY: 0.60 });
  assert.equal(engine.evaluate([turnRight]).commandKey, 'GIRAR_DERECHA');

  // Elevar palma arriba -> AVANZAR
  const forward = buildSyntheticHand({ side: 'LEFT', tiltDeg: 0, wristY: 0.40 });
  assert.equal(engine.evaluate([forward]).commandKey, 'AVANZAR');

  // Bajar palma -> RETROCEDER
  const back = buildSyntheticHand({ side: 'LEFT', tiltDeg: 0, wristY: 0.80 });
  assert.equal(engine.evaluate([back]).commandKey, 'RETROCEDER');
});

test('Mano derecha: los 8 mecanismos de excavadora y puño STOP', () => {
  const engine = new GestureEngine({ mirrored: true });
  const F = (thumb, index, middle, ring, pinky) => ({ thumb, index, middle, ring, pinky });

  assert.equal(engine.evaluate([buildSyntheticHand({ side: 'RIGHT', fingers: F(true, true, true, true, true) })]).commandKey, 'NEUTRO');
  assert.equal(engine.evaluate([buildSyntheticHand({ side: 'RIGHT', pinch: true, fingers: F(false, false, false, false, false) })]).commandKey, 'BAJAR_GARRA');
  assert.equal(engine.evaluate([buildSyntheticHand({ side: 'RIGHT', fingers: F(false, true, false, false, false) })]).commandKey, 'SUBIR_GARRA');
  assert.equal(engine.evaluate([buildSyntheticHand({ side: 'RIGHT', fingers: F(false, true, true, false, false) })]).commandKey, 'CABINA_IZQUIERDA');
  assert.equal(engine.evaluate([buildSyntheticHand({ side: 'RIGHT', fingers: F(false, true, true, true, false) })]).commandKey, 'CABINA_DERECHA');
  assert.equal(engine.evaluate([buildSyntheticHand({ side: 'RIGHT', fingers: F(false, true, true, true, true) })]).commandKey, 'LUZ');
  assert.equal(engine.evaluate([buildSyntheticHand({ side: 'RIGHT', fingers: F(true, false, false, false, false) })]).commandKey, 'SONIDO');
  assert.equal(engine.evaluate([buildSyntheticHand({ side: 'RIGHT', fingers: F(true, false, false, false, true) })]).commandKey, 'VELOCIDAD');
  assert.equal(engine.evaluate([buildSyntheticHand({ side: 'RIGHT', fingers: F(false, true, false, false, true) })]).commandKey, 'DEMO_AUTO');
  assert.equal(engine.evaluate([buildSyntheticHand({ side: 'RIGHT', fingers: F(false, false, false, false, false) })]).commandKey, 'DETENER');
});

test('Seguridad de gestos: ambos puños y conflicto simultáneo activan DETENER', () => {
  const engine = new GestureEngine({ mirrored: true });
  const fistL = buildSyntheticHand({ side: 'LEFT', fingers: { thumb: false, index: false, middle: false, ring: false, pinky: false } });
  const fistR = buildSyntheticHand({ side: 'RIGHT', fingers: { thumb: false, index: false, middle: false, ring: false, pinky: false } });

  const bothFists = engine.evaluate([fistL, fistR]);
  assert.equal(bothFists.commandKey, 'DETENER');
  assert.equal(bothFists.emergencyStop, true);

  // Conflicto: izquierda AVANZAR + derecha SUBIR_GARRA simultáneos -> STOP
  const leftAdv = buildSyntheticHand({ side: 'LEFT', wristY: 0.36 });
  const rightUp = buildSyntheticHand({ side: 'RIGHT', fingers: { thumb: false, index: true, middle: false, ring: false, pinky: false } });
  const conflict = engine.evaluate([leftAdv, rightUp]);
  assert.equal(conflict.conflict, true);
  assert.equal(conflict.commandKey, 'DETENER');
});

test('Controlador seguro: inicia desarmado en simulación, exige estabilidad 250ms, pérdida 200ms -> STOP y bloquea Live sin API/WSS', () => {
  const dispatched = [];
  const ctrl = new CvCommandController({
    confirmMs: 250,
    lossStopMs: 200,
    onDispatch: (pkt) => dispatched.push(pkt)
  });

  // Estado inicial seguro
  assert.equal(ctrl.getState().mode, 'SIMULATION');
  assert.equal(ctrl.getState().armed, false);

  // Rechaza modo LIVE si API o WSS no están disponibles
  assert.equal(ctrl.setMode('LIVE').ok, false);
  ctrl.setCatalog(RDS_CATALOG_EXCAVATOR);
  ctrl.setConnectivity({ apiOk: true, wsConnected: false });
  assert.equal(ctrl.setMode('LIVE').ok, false);

  // Con API + WSS + Catálogo permite modo LIVE, pero sigue desarmado hasta activar interruptor
  ctrl.setConnectivity({ apiOk: true, wsConnected: true });
  assert.equal(ctrl.setMode('LIVE').ok, true);
  assert.equal(ctrl.getState().armed, false);
  assert.equal(ctrl.setArmed(true).ok, true);

  // Estabilidad: a los 200 ms aún no confirma; a los 250 ms despacha una sola vez (sin spam por frame)
  const avanzarEval = { commandKey: 'AVANZAR', gestureLabel: 'PALMA_ARRIBA', reason: 'PALMA_ARRIBA' };
  ctrl.processFrame(avanzarEval, 1000);
  ctrl.processFrame(avanzarEval, 1200);
  assert.equal(dispatched.length, 0);

  ctrl.processFrame(avanzarEval, 1260);
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].commandKey, 'AVANZAR');
  assert.equal(dispatched[0].id_comando, 1);
  assert.equal(dispatched[0].dispatchedMode, 'LIVE');

  // Frames repetidos del mismo gesto no envían más comandos
  ctrl.processFrame(avanzarEval, 1300);
  ctrl.processFrame(avanzarEval, 1340);
  assert.equal(dispatched.length, 1);

  // Pérdida de manos durante 200 ms -> DETENER automático
  const noHands = { noHands: true, commandKey: null, gestureLabel: 'SIN_MANOS' };
  ctrl.processFrame(noHands, 1400);
  ctrl.processFrame(noHands, 1550);
  assert.equal(dispatched.length, 1);

  ctrl.processFrame(noHands, 1610);
  assert.equal(dispatched.length, 2);
  assert.equal(dispatched[1].commandKey, 'DETENER');
  assert.equal(dispatched[1].id_comando, 9);

  // Prioridad inmediata: conflicto o ambos puños omiten espera de 250 ms
  ctrl.processFrame({ commandKey: 'GIRAR_IZQUIERDA', reason: 'LEFT' }, 2000);
  ctrl.processFrame({ commandKey: 'GIRAR_IZQUIERDA', reason: 'LEFT' }, 2260);
  assert.equal(dispatched.length, 3);
  assert.equal(dispatched[2].commandKey, 'GIRAR_IZQUIERDA');

  ctrl.processFrame({ emergencyStop: true, commandKey: 'DETENER', reason: 'AMBOS_PUNOS_STOP' }, 2270);
  assert.equal(dispatched.length, 4);
  assert.equal(dispatched[3].commandKey, 'DETENER');

  // Caída de WSS desarma automáticamente y solicita STOP si había movimiento activo (sin encolar para reconexión)
  ctrl.processFrame({ commandKey: 'SUBIR_GARRA', reason: 'INDEX' }, 3000);
  ctrl.processFrame({ commandKey: 'SUBIR_GARRA', reason: 'INDEX' }, 3260);
  assert.equal(dispatched.length, 5);
  ctrl.setConnectivity({ apiOk: true, wsConnected: false });
  assert.equal(ctrl.getState().armed, false);
  assert.equal(dispatched.length, 6);
  assert.equal(dispatched[5].commandKey, 'DETENER');
});

test('calibrateFromSamples promedia múltiples muestras y permite inclinación con deriva vertical leve', () => {
  const engine = new GestureEngine({ mirrored: true });
  const samples = [
    [buildSyntheticHand({ side: 'LEFT', tiltDeg: 1, wristY: 0.64 })],
    [buildSyntheticHand({ side: 'LEFT', tiltDeg: 3, wristY: 0.66 })],
    [buildSyntheticHand({ side: 'LEFT', tiltDeg: 2, wristY: 0.65 })]
  ];
  const cal = engine.calibrateFromSamples(samples);
  assert.equal(cal.ok, true);
  assert.equal(cal.samplesUsed, 3);
  assert.ok(Math.abs(cal.calibration.centerTiltDeg - 2) < 0.5);

  // En el centro promediado marca NEUTRO
  const centered = buildSyntheticHand({ side: 'LEFT', tiltDeg: 2, wristY: 0.65 });
  assert.equal(engine.evaluate([centered]).commandKey, 'NEUTRO');

  // Inclinación izquierda con leve deriva vertical sigue clasificando GIRAR_IZQUIERDA
  const tiltedLeftWithDrift = buildSyntheticHand({ side: 'LEFT', tiltDeg: -28, wristY: 0.55 });
  assert.equal(engine.evaluate([tiltedLeftWithDrift]).commandKey, 'GIRAR_IZQUIERDA');

  // Muestras vacías devuelven ok: false sin romper calibración previa
  assert.equal(engine.calibrateFromSamples([]).ok, false);
});
