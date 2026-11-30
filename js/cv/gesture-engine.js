/**
 * Motor geométrico puro y reutilizable de interpretación de gestos (cero DOM, cero red).
 * Convierte 21 landmarks por mano en un resultado determinista independiente del transporte.
 */

export const LANDMARK = {
  WRIST: 0,
  THUMB_CMC: 1,
  THUMB_MCP: 2,
  THUMB_IP: 3,
  THUMB_TIP: 4,
  INDEX_MCP: 5,
  INDEX_PIP: 6,
  INDEX_DIP: 7,
  INDEX_TIP: 8,
  MIDDLE_MCP: 9,
  MIDDLE_PIP: 10,
  MIDDLE_DIP: 11,
  MIDDLE_TIP: 12,
  RING_MCP: 13,
  RING_PIP: 14,
  RING_DIP: 15,
  RING_TIP: 16,
  PINKY_MCP: 17,
  PINKY_PIP: 18,
  PINKY_DIP: 19,
  PINKY_TIP: 20
};

export const DEFAULT_GESTURE_OPTIONS = {
  mirrored: true,
  tiltThresholdDeg: 24,
  deadzoneDeg: 14,
  hysteresisDeg: 5,
  verticalThreshold: 0.12,
  verticalHysteresis: 0.025,
  pinchThreshold: 0.38
};

export function distance2D(a, b) {
  if (!a || !b) return 0;
  const dx = Number(a.x || 0) - Number(b.x || 0);
  const dy = Number(a.y || 0) - Number(b.y || 0);
  return Math.hypot(dx, dy);
}

export function angleAtJointDeg(a, b, c) {
  if (!a || !b || !c) return 0;
  const bax = a.x - b.x;
  const bay = a.y - b.y;
  const bcx = c.x - b.x;
  const bcy = c.y - b.y;
  const mag1 = Math.hypot(bax, bay);
  const mag2 = Math.hypot(bcx, bcy);
  if (mag1 < 1e-6 || mag2 < 1e-6) return 0;
  const cos = Math.max(-1, Math.min(1, (bax * bcx + bay * bcy) / (mag1 * mag2)));
  return Math.acos(cos) * (180 / Math.PI);
}

/**
 * Tamaño de referencia de palma para normalizar distancias entre manos/distancias a cámara.
 */
export function computePalmSize(landmarks) {
  if (!Array.isArray(landmarks) || landmarks.length < 21) return 1e-4;
  const wristToMid = distance2D(landmarks[LANDMARK.WRIST], landmarks[LANDMARK.MIDDLE_MCP]);
  const palmWidth = distance2D(landmarks[LANDMARK.INDEX_MCP], landmarks[LANDMARK.PINKY_MCP]);
  return Math.max(wristToMid, palmWidth, 1e-4);
}

/**
 * Vector muñeca (0) -> MCP medio (9), inclinación lateral en grados y centro Y.
 */
export function computeHandVector(landmarks, mirrored = true) {
  const wrist = landmarks[LANDMARK.WRIST];
  const midMcp = landmarks[LANDMARK.MIDDLE_MCP];
  const rawDx = midMcp.x - wrist.x;
  const dx = mirrored ? -rawDx : rawDx;
  const dy = midMcp.y - wrist.y;
  const palmSize = computePalmSize(landmarks);
  // 0° = dedos apuntando hacia arriba; negativo = inclinada a la izquierda; positivo = derecha.
  const tiltDeg = Math.atan2(dx, -dy) * (180 / Math.PI);
  const centerY = (wrist.y + midMcp.y) / 2;
  return { dx, dy, palmSize, tiltDeg, centerY };
}

function evalLongFinger(landmarks, palmSize, mcpIdx, pipIdx, dipIdx, tipIdx) {
  const wrist = landmarks[LANDMARK.WRIST];
  const mcp = landmarks[mcpIdx];
  const pip = landmarks[pipIdx];
  const dip = landmarks[dipIdx];
  const tip = landmarks[tipIdx];

  const pipAngleDeg = angleAtJointDeg(mcp, pip, tip);
  const dipAngleDeg = angleAtJointDeg(pip, dip, tip);
  const wristToPip = distance2D(wrist, pip);
  const wristToTip = distance2D(wrist, tip);
  const ratioTipPip = wristToPip > 1e-5 ? wristToTip / wristToPip : 0;
  const tipNorm = wristToTip / palmSize;

  const extended = pipAngleDeg >= 142 && ratioTipPip >= 1.07 && tipNorm >= 1.18;
  const folded = pipAngleDeg <= 130 || ratioTipPip <= 1.02 || tipNorm <= 1.08;

  return {
    extended,
    folded,
    pipAngleDeg,
    dipAngleDeg,
    tipNorm
  };
}

function evalThumb(landmarks, palmSize) {
  const mcp = landmarks[LANDMARK.THUMB_MCP];
  const ip = landmarks[LANDMARK.THUMB_IP];
  const tip = landmarks[LANDMARK.THUMB_TIP];
  const indexMcp = landmarks[LANDMARK.INDEX_MCP];
  const pinkyMcp = landmarks[LANDMARK.PINKY_MCP];

  const ipAngleDeg = angleAtJointDeg(mcp, ip, tip);
  const tipToPinkyNorm = distance2D(tip, pinkyMcp) / palmSize;
  const tipToIndexNorm = distance2D(tip, indexMcp) / palmSize;

  const extended = ipAngleDeg >= 138 && tipToPinkyNorm >= 0.85 && tipToIndexNorm >= 0.52;
  const folded = tipToPinkyNorm <= 0.78 || ipAngleDeg <= 125 || tipToIndexNorm <= 0.45;

  return {
    extended,
    folded,
    ipAngleDeg,
    tipToPinkyNorm,
    tipToIndexNorm
  };
}

/**
 * Evalúa estado geométrico de los 5 dedos + distancia normalizada pulgar (4) a índice (8).
 */
export function analyzeFingerStates(landmarks, mirrored = true) {
  const vec = computeHandVector(landmarks, mirrored);
  const { palmSize } = vec;

  const thumb = evalThumb(landmarks, palmSize);
  const index = evalLongFinger(landmarks, palmSize, LANDMARK.INDEX_MCP, LANDMARK.INDEX_PIP, LANDMARK.INDEX_DIP, LANDMARK.INDEX_TIP);
  const middle = evalLongFinger(landmarks, palmSize, LANDMARK.MIDDLE_MCP, LANDMARK.MIDDLE_PIP, LANDMARK.MIDDLE_DIP, LANDMARK.MIDDLE_TIP);
  const ring = evalLongFinger(landmarks, palmSize, LANDMARK.RING_MCP, LANDMARK.RING_PIP, LANDMARK.RING_DIP, LANDMARK.RING_TIP);
  const pinky = evalLongFinger(landmarks, palmSize, LANDMARK.PINKY_MCP, LANDMARK.PINKY_PIP, LANDMARK.PINKY_DIP, LANDMARK.PINKY_TIP);

  const pinchNorm = distance2D(landmarks[LANDMARK.THUMB_TIP], landmarks[LANDMARK.INDEX_TIP]) / palmSize;
  const extendedCount = [thumb, index, middle, ring, pinky].filter(f => f.extended).length;
  const foldedCount = [thumb, index, middle, ring, pinky].filter(f => f.folded).length;
  const isFist = extendedCount === 0 && foldedCount >= 4;

  return {
    vector: vec,
    palmSize,
    pinchNorm,
    fingers: { thumb, index, middle, ring, pinky },
    extendedCount,
    foldedCount,
    isFist
  };
}

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

export class GestureEngine {
  constructor(options = {}) {
    this.options = { ...DEFAULT_GESTURE_OPTIONS, ...options };
    this.calibration = {
      calibrated: false,
      centerTiltDeg: 0,
      centerY: 0.65
    };
    this.activeLeftCommand = null;
  }

  getOptions() {
    return { ...this.options };
  }

  updateOptions(partial = {}) {
    this.options = { ...this.options, ...partial };
    return this.getOptions();
  }

  getCalibration() {
    return { ...this.calibration };
  }

  resetCalibration() {
    this.calibration = {
      calibrated: false,
      centerTiltDeg: 0,
      centerY: 0.65
    };
    this.activeLeftCommand = null;
    return this.getCalibration();
  }

  /**
   * Calibra inclinación neutra y centro vertical con la mano izquierda abierta en reposo.
   */
  calibrate(hands = []) {
    const left = hands.find(h => h && h.side === 'LEFT' && Array.isArray(h.landmarks) && h.landmarks.length >= 21);
    if (!left) {
      return {
        ok: false,
        reason: 'Coloca la mano izquierda abierta en posición neutra para calibrar.',
        calibration: this.getCalibration()
      };
    }
    const vec = computeHandVector(left.landmarks, this.options.mirrored);
    this.calibration = {
      calibrated: true,
      centerTiltDeg: Number(vec.tiltDeg.toFixed(2)),
      centerY: Number(vec.centerY.toFixed(4))
    };
    this.activeLeftCommand = null;
    return {
      ok: true,
      calibration: this.getCalibration()
    };
  }

  /**
   * Calibra promediando múltiples muestras estables de mano izquierda ({ tiltDeg, centerY } o arreglos de manos).
   */
  calibrateFromSamples(samples = []) {
    const valid = [];
    for (const item of samples || []) {
      if (!item) continue;
      if (Array.isArray(item)) {
        const left = item.find(h => h && h.side === 'LEFT' && Array.isArray(h.landmarks) && h.landmarks.length >= 21);
        if (left) {
          const vec = computeHandVector(left.landmarks, this.options.mirrored);
          valid.push({ tiltDeg: vec.tiltDeg, centerY: vec.centerY });
        }
      } else if (Number.isFinite(Number(item.tiltDeg)) && Number.isFinite(Number(item.centerY))) {
        valid.push({ tiltDeg: Number(item.tiltDeg), centerY: Number(item.centerY) });
      }
    }

    if (valid.length === 0) {
      return {
        ok: false,
        reason: 'No se detectó la mano izquierda para calibrar.',
        calibration: this.getCalibration()
      };
    }

    const avgTilt = valid.reduce((acc, s) => acc + s.tiltDeg, 0) / valid.length;
    const avgY = valid.reduce((acc, s) => acc + s.centerY, 0) / valid.length;
    this.calibration = {
      calibrated: true,
      centerTiltDeg: Number(avgTilt.toFixed(2)),
      centerY: Number(avgY.toFixed(4))
    };
    this.activeLeftCommand = null;
    return {
      ok: true,
      samplesUsed: valid.length,
      calibration: this.getCalibration()
    };
  }

  #selectPrimaryHands(hands) {
    let left = null;
    let right = null;
    for (const hand of hands || []) {
      if (!hand || !Array.isArray(hand.landmarks) || hand.landmarks.length < 21) continue;
      if (hand.side === 'LEFT') {
        if (!left || (hand.handednessScore || 0) > (left.handednessScore || 0)) {
          left = hand;
        }
      } else if (hand.side === 'RIGHT') {
        if (!right || (hand.handednessScore || 0) > (right.handednessScore || 0)) {
          right = hand;
        }
      }
    }
    return { left, right };
  }

  #classifyLeft(hand) {
    const analysis = analyzeFingerStates(hand.landmarks, this.options.mirrored);
    const { fingers, isFist, vector } = analysis;
    const {
      tiltThresholdDeg,
      deadzoneDeg,
      hysteresisDeg,
      verticalThreshold,
      verticalHysteresis
    } = this.options;

    const relTilt = vector.tiltDeg - this.calibration.centerTiltDeg;
    const relY = vector.centerY - this.calibration.centerY;

    if (isFist) {
      this.activeLeftCommand = null;
      return {
        side: 'LEFT',
        commandKey: 'DETENER',
        gestureLabel: 'PUNO_IZQUIERDO',
        heuristicScore: 0.96,
        handednessScore: hand.handednessScore || 0,
        isFist: true,
        ambiguous: false,
        metrics: { relTilt, relY, tiltDeg: vector.tiltDeg, palmSize: analysis.palmSize }
      };
    }

    // Desplazamiento con palma abierta (>= 4 dedos largos extendidos o pulgar incluido)
    const openPalm = [fingers.index, fingers.middle, fingers.ring, fingers.pinky].filter(f => f.extended).length >= 3;
    if (!openPalm) {
      this.activeLeftCommand = null;
      return {
        side: 'LEFT',
        commandKey: null,
        gestureLabel: 'IZQ_AMBIGUO',
        heuristicScore: 0.25,
        handednessScore: hand.handednessScore || 0,
        isFist: false,
        ambiguous: true,
        metrics: { relTilt, relY, tiltDeg: vector.tiltDeg, palmSize: analysis.palmSize }
      };
    }

    const enterTilt = tiltThresholdDeg;
    const exitTilt = Math.max(deadzoneDeg, tiltThresholdDeg - hysteresisDeg);
    const enterVert = verticalThreshold;
    const exitVert = Math.max(0.04, verticalThreshold - verticalHysteresis);

    let cmd = 'NEUTRO';
    let label = 'PALMA_NEUTRA';
    let score = 0.85;

    const tiltLeftActive = this.activeLeftCommand === 'GIRAR_IZQUIERDA';
    const tiltRightActive = this.activeLeftCommand === 'GIRAR_DERECHA';
    const forwardActive = this.activeLeftCommand === 'AVANZAR';
    const backActive = this.activeLeftCommand === 'RETROCEDER';

    const leftTiltThreshold = tiltLeftActive ? exitTilt : enterTilt;
    const rightTiltThreshold = tiltRightActive ? exitTilt : enterTilt;
    const upThreshold = forwardActive ? exitVert : enterVert;
    const downThreshold = backActive ? exitVert : enterVert;

    const tiltScoreLeft = Math.abs(relTilt) / Math.max(leftTiltThreshold, 1);
    const tiltScoreRight = Math.abs(relTilt) / Math.max(rightTiltThreshold, 1);
    const vertScore = Math.abs(relY) / Math.max(Math.min(upThreshold, downThreshold), 0.01);

    if (relTilt <= -leftTiltThreshold && tiltScoreLeft >= vertScore) {
      cmd = 'GIRAR_IZQUIERDA';
      label = 'INCLINAR_IZQUIERDA';
      score = clamp01(0.65 + (Math.abs(relTilt) - leftTiltThreshold) / 35);
    } else if (relTilt >= rightTiltThreshold && tiltScoreRight >= vertScore) {
      cmd = 'GIRAR_DERECHA';
      label = 'INCLINAR_DERECHA';
      score = clamp01(0.65 + (Math.abs(relTilt) - rightTiltThreshold) / 35);
    } else if (relY <= -upThreshold) {
      cmd = 'AVANZAR';
      label = 'PALMA_ARRIBA_AVANZAR';
      score = clamp01(0.65 + (Math.abs(relY) - upThreshold) / 0.2);
    } else if (relY >= downThreshold || vector.dy > 0.35) {
      cmd = 'RETROCEDER';
      label = 'PALMA_ABAJO_RETROCEDER';
      score = clamp01(0.65 + Math.max(Math.abs(relY) - downThreshold, vector.dy - 0.35) / 0.2);
    } else if (Math.abs(relTilt) <= deadzoneDeg && Math.abs(relY) < exitVert) {
      cmd = 'NEUTRO';
      label = 'PALMA_NEUTRA';
      score = clamp01(1 - Math.abs(relTilt) / Math.max(deadzoneDeg, 1));
    } else if (this.activeLeftCommand) {
      // Zona de histéresis entre umbral de entrada y salida: mantiene comando previo si no cruzó salida
      cmd = 'NEUTRO';
      label = 'PALMA_NEUTRA';
      score = 0.72;
    }

    this.activeLeftCommand = cmd === 'NEUTRO' ? null : cmd;

    return {
      side: 'LEFT',
      commandKey: cmd,
      gestureLabel: label,
      heuristicScore: Number(score.toFixed(2)),
      handednessScore: hand.handednessScore || 0,
      isFist: false,
      ambiguous: false,
      metrics: { relTilt, relY, tiltDeg: vector.tiltDeg, palmSize: analysis.palmSize }
    };
  }

  #classifyRight(hand) {
    const analysis = analyzeFingerStates(hand.landmarks, this.options.mirrored);
    const { fingers, isFist, pinchNorm, extendedCount } = analysis;
    const t = fingers.thumb.extended;
    const i = fingers.index.extended;
    const m = fingers.middle.extended;
    const r = fingers.ring.extended;
    const p = fingers.pinky.extended;

    if (isFist) {
      return {
        side: 'RIGHT',
        commandKey: 'DETENER',
        gestureLabel: 'PUNO_DERECHO',
        heuristicScore: 0.96,
        handednessScore: hand.handednessScore || 0,
        isFist: true,
        ambiguous: false,
        metrics: { pinchNorm, extendedCount, palmSize: analysis.palmSize }
      };
    }

    // Pinza pulgar (4) + índice (8) con el resto recogido -> BAJAR_GARRA (Cavar)
    if (pinchNorm <= this.options.pinchThreshold && !m && !r && !p) {
      const pinchScore = clamp01(0.7 + (this.options.pinchThreshold - pinchNorm));
      return {
        side: 'RIGHT',
        commandKey: 'BAJAR_GARRA',
        gestureLabel: 'PINZA_BAJAR_GARRA',
        heuristicScore: Number(pinchScore.toFixed(2)),
        handednessScore: hand.handednessScore || 0,
        isFist: false,
        ambiguous: false,
        metrics: { pinchNorm, extendedCount, palmSize: analysis.palmSize }
      };
    }

    let cmd = null;
    let label = 'DER_AMBIGUO';
    let score = 0.25;
    let ambiguous = false;

    if (t && i && m && r && p) {
      cmd = 'NEUTRO';
      label = 'PALMA_DER_NEUTRA';
      score = 0.92;
    } else if (!t && i && !m && !r && !p && pinchNorm > this.options.pinchThreshold) {
      cmd = 'SUBIR_GARRA';
      label = 'INDICE_SUBIR_GARRA';
      score = 0.9;
    } else if (!t && i && m && !r && !p) {
      cmd = 'CABINA_IZQUIERDA';
      label = 'DOS_DEDOS_CABINA_IZQ';
      score = 0.88;
    } else if (!t && i && m && r && !p) {
      cmd = 'CABINA_DERECHA';
      label = 'TRES_DEDOS_CABINA_DER';
      score = 0.88;
    } else if (!t && i && m && r && p) {
      cmd = 'LUZ';
      label = 'CUATRO_DEDOS_LUZ';
      score = 0.88;
    } else if (t && !i && !m && !r && !p) {
      cmd = 'SONIDO';
      label = 'PULGAR_SONIDO';
      score = 0.87;
    } else if (t && !i && !m && !r && p) {
      cmd = 'VELOCIDAD';
      label = 'SHAKA_VELOCIDAD';
      score = 0.86;
    } else if (!t && i && !m && !r && p) {
      cmd = 'DEMO_AUTO';
      label = 'CUERNOS_DEMO_AUTO';
      score = 0.86;
    } else {
      ambiguous = true;
    }

    return {
      side: 'RIGHT',
      commandKey: cmd,
      gestureLabel: label,
      heuristicScore: score,
      handednessScore: hand.handednessScore || 0,
      isFist: false,
      ambiguous,
      metrics: { pinchNorm, extendedCount, palmSize: analysis.palmSize }
    };
  }

  /**
   * Evalúa hasta 2 manos y produce una única orden segura sin ambigüedades ni conflictos.
   */
  evaluate(hands = []) {
    const { left, right } = this.#selectPrimaryHands(hands);

    if (!left && !right) {
      this.activeLeftCommand = null;
      return {
        commandKey: null,
        gestureLabel: 'SIN_MANOS',
        heuristicScore: 0,
        leftSummary: null,
        rightSummary: null,
        emergencyStop: false,
        conflict: false,
        ambiguous: false,
        noHands: true,
        reason: 'NO_SE_DETECTAN_MANOS'
      };
    }

    const leftSummary = left ? this.#classifyLeft(left) : null;
    const rightSummary = right ? this.#classifyRight(right) : null;
    if (!left) this.activeLeftCommand = null;

    // Prioridad 1: ambos puños -> paro de emergencia inmediato
    if (leftSummary?.isFist && rightSummary?.isFist) {
      return {
        commandKey: 'DETENER',
        gestureLabel: 'AMBOS_PUNOS_STOP',
        heuristicScore: 0.99,
        leftSummary,
        rightSummary,
        emergencyStop: true,
        conflict: false,
        ambiguous: false,
        noHands: false,
        reason: 'AMBOS_PUNOS_STOP'
      };
    }

    // Un solo puño también exige detención inmediata
    if (leftSummary?.isFist || rightSummary?.isFist) {
      const winner = leftSummary?.isFist ? leftSummary : rightSummary;
      return {
        commandKey: 'DETENER',
        gestureLabel: winner.gestureLabel,
        heuristicScore: winner.heuristicScore,
        leftSummary,
        rightSummary,
        emergencyStop: true,
        conflict: false,
        ambiguous: false,
        noHands: false,
        reason: winner.gestureLabel
      };
    }

    const leftActive = Boolean(leftSummary?.commandKey && leftSummary.commandKey !== 'NEUTRO' && leftSummary.commandKey !== 'DETENER');
    const rightActive = Boolean(rightSummary?.commandKey && rightSummary.commandKey !== 'NEUTRO' && rightSummary.commandKey !== 'DETENER');

    // Prioridad 2: conflicto de órdenes simultáneas en ambas manos -> STOP
    if (leftActive && rightActive) {
      return {
        commandKey: 'DETENER',
        gestureLabel: 'CONFLICTO_AMBAS_MANOS',
        heuristicScore: 0,
        leftSummary,
        rightSummary,
        emergencyStop: false,
        conflict: true,
        ambiguous: false,
        noHands: false,
        reason: `Conflicto: ${leftSummary.commandKey} + ${rightSummary.commandKey}`
      };
    }

    if (leftActive) {
      return {
        commandKey: leftSummary.commandKey,
        gestureLabel: leftSummary.gestureLabel,
        heuristicScore: leftSummary.heuristicScore,
        leftSummary,
        rightSummary,
        emergencyStop: false,
        conflict: false,
        ambiguous: false,
        noHands: false,
        reason: leftSummary.gestureLabel
      };
    }

    if (rightActive) {
      return {
        commandKey: rightSummary.commandKey,
        gestureLabel: rightSummary.gestureLabel,
        heuristicScore: rightSummary.heuristicScore,
        leftSummary,
        rightSummary,
        emergencyStop: false,
        conflict: false,
        ambiguous: false,
        noHands: false,
        reason: rightSummary.gestureLabel
      };
    }

    const hasNeutral = leftSummary?.commandKey === 'NEUTRO' || rightSummary?.commandKey === 'NEUTRO';
    const hasAmbiguous = Boolean(leftSummary?.ambiguous || rightSummary?.ambiguous);

    if (hasAmbiguous && !hasNeutral) {
      return {
        commandKey: null,
        gestureLabel: leftSummary?.ambiguous ? leftSummary.gestureLabel : rightSummary.gestureLabel,
        heuristicScore: 0.25,
        leftSummary,
        rightSummary,
        emergencyStop: false,
        conflict: false,
        ambiguous: true,
        noHands: false,
        reason: 'POSTURA_AMBIGUA'
      };
    }

    if (hasAmbiguous && hasNeutral) {
      return {
        commandKey: null,
        gestureLabel: 'POSTURA_AMBIGUA',
        heuristicScore: 0.3,
        leftSummary,
        rightSummary,
        emergencyStop: false,
        conflict: false,
        ambiguous: true,
        noHands: false,
        reason: 'POSTURA_AMBIGUA_CON_NEUTRO'
      };
    }

    const neutralWinner = leftSummary || rightSummary;
    return {
      commandKey: 'NEUTRO',
      gestureLabel: neutralWinner.gestureLabel,
      heuristicScore: neutralWinner.heuristicScore,
      leftSummary,
      rightSummary,
      emergencyStop: false,
      conflict: false,
      ambiguous: false,
      noHands: false,
      reason: neutralWinner.gestureLabel
    };
  }
}
