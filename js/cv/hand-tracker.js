import { CONFIG } from '../config.js';

/**
 * Conexiones anatómicas estándar de los 21 puntos de MediaPipe Hand Landmarker.
 */
export const HAND_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [0, 17], [17, 18], [18, 19], [19, 20]
];

/**
 * Convierte la clasificación cruda de lateralidad de MediaPipe a lado físico real del operador,
 * considerando si la vista previa frontal se muestra en espejo.
 */
export function normalizeHandedness(rawLabel, mirrored = true) {
  const norm = String(rawLabel || '').trim().toLowerCase();
  if (norm !== 'left' && norm !== 'right') {
    return 'UNKNOWN';
  }
  if (mirrored) {
    // MediaPipe Tasks Vision HandLandmarker devuelve lateralidad en convención selfie espejo:
    // "Left" corresponde a la mano izquierda real del usuario y "Right" a su derecha real.
    return norm === 'left' ? 'LEFT' : 'RIGHT';
  }
  return norm === 'left' ? 'RIGHT' : 'LEFT';
}

/**
 * Wrapper asíncrono sobre MediaPipe Tasks Vision (HandLandmarker en modo VIDEO).
 * Usa marcas de tiempo monotónicas, procesa únicamente fotogramas nuevos y dibuja
 * los 21 puntos + etiquetas derecha/izquierda sin invertir texto en Canvas.
 */
export class HandTracker {
  constructor(cvConfig = CONFIG.CV) {
    this.cvConfig = cvConfig;
    this.handLandmarker = null;
    this.delegate = 'NONE';
    this.initialized = false;
    this.initPromise = null;
    this.rafId = null;
    this.running = false;
    this.lastVideoTime = -1;
    this.lastFrameProcessedAt = 0;
    this.lastDetectTimestampMs = 0;
    this.fpsWindowStart = 0;
    this.fpsFrames = 0;
    this.currentFps = 0;
  }

  isInitialized() {
    return Boolean(this.initialized && this.handLandmarker);
  }

  async init() {
    if (this.initialized && this.handLandmarker) {
      return { delegate: this.delegate, version: this.cvConfig.MEDIAPIPE_VERSION };
    }
    if (this.initPromise) {
      return this.initPromise;
    }

    this.initPromise = (async () => {
      const visionPkg = await import(this.cvConfig.MEDIAPIPE_BUNDLE_URL);
      const { FilesetResolver, HandLandmarker } = visionPkg;
      if (!FilesetResolver || !HandLandmarker) {
        throw new Error('No se pudieron cargar FilesetResolver y HandLandmarker desde MediaPipe.');
      }

      const vision = await FilesetResolver.forVisionTasks(this.cvConfig.MEDIAPIPE_WASM_URL);
      const baseConfig = {
        runningMode: 'VIDEO',
        numHands: this.cvConfig.NUM_HANDS ?? 2,
        minHandDetectionConfidence: this.cvConfig.MIN_DETECTION_CONFIDENCE ?? 0.55,
        minHandPresenceConfidence: this.cvConfig.MIN_PRESENCE_CONFIDENCE ?? 0.55,
        minTrackingConfidence: this.cvConfig.MIN_TRACKING_CONFIDENCE ?? 0.5
      };

      try {
        this.handLandmarker = await HandLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: this.cvConfig.MODEL_ASSET_URL,
            delegate: 'GPU'
          },
          ...baseConfig
        });
        this.delegate = 'GPU';
      } catch (_) {
        this.handLandmarker = await HandLandmarker.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: this.cvConfig.MODEL_ASSET_URL,
            delegate: 'CPU'
          },
          ...baseConfig
        });
        this.delegate = 'CPU';
      }

      this.initialized = true;
      return { delegate: this.delegate, version: this.cvConfig.MEDIAPIPE_VERSION };
    })();

    try {
      return await this.initPromise;
    } finally {
      this.initPromise = null;
    }
  }

  startLoop(videoEl, canvasEl, onFrame, options = {}) {
    if (!this.isInitialized()) {
      throw new Error('HandTracker no está inicializado. Llama init() antes de iniciar el bucle.');
    }
    this.stopLoop();

    let maxFps = Number(options.maxFps ?? this.cvConfig.MAX_FPS ?? 24);
    const mirror = options.mirror !== undefined ? Boolean(options.mirror) : Boolean(this.cvConfig.MIRROR);

    this.running = true;
    this.lastVideoTime = -1;
    this.lastFrameProcessedAt = 0;
    this.fpsWindowStart = performance.now();
    this.fpsFrames = 0;
    this.currentFps = 0;

    const tick = () => {
      if (!this.running) return;
      this.rafId = requestAnimationFrame(tick);

      if (!videoEl || videoEl.readyState < 2 || videoEl.videoWidth === 0) {
        return;
      }

      const now = performance.now();
      const minIntervalMs = maxFps > 0 ? 1000 / maxFps : 0;
      if (minIntervalMs > 0 && now - this.lastFrameProcessedAt < minIntervalMs) {
        return;
      }

      // Solo analizar fotogramas nuevos de video
      if (videoEl.currentTime === this.lastVideoTime) {
        return;
      }
      this.lastVideoTime = videoEl.currentTime;
      this.lastFrameProcessedAt = now;

      if (canvasEl && (canvasEl.width !== videoEl.videoWidth || canvasEl.height !== videoEl.videoHeight)) {
        canvasEl.width = videoEl.videoWidth;
        canvasEl.height = videoEl.videoHeight;
      }

      // Tiempo estrictamente monotónico para modo VIDEO
      const ts = Math.max(now, this.lastDetectTimestampMs + 1);
      this.lastDetectTimestampMs = ts;

      let result = null;
      try {
        result = this.handLandmarker.detectForVideo(videoEl, ts);
      } catch (err) {
        if (typeof options.onError === 'function') {
          options.onError(err);
        }
        return;
      }

      const hands = this.#extractHands(result, mirror);
      if (canvasEl) {
        this.#drawOverlay(canvasEl, hands, mirror);
      }

      this.fpsFrames++;
      const windowElapsed = now - this.fpsWindowStart;
      if (windowElapsed >= 500) {
        this.currentFps = Math.round((this.fpsFrames * 1000) / windowElapsed);
        this.fpsFrames = 0;
        this.fpsWindowStart = now;
      }

      if (typeof onFrame === 'function') {
        onFrame({
          hands,
          timestampMs: ts,
          fps: this.currentFps,
          delegate: this.delegate
        });
      }
    };

    this.rafId = requestAnimationFrame(tick);
    return {
      setMaxFps: (nextFps) => {
        maxFps = Math.max(5, Math.min(60, Number(nextFps) || 24));
      }
    };
  }

  #extractHands(result, mirrored) {
    const rawLandmarks = result?.landmarks || [];
    const rawHandednesses = result?.handednesses || [];
    const hands = [];

    for (let i = 0; i < rawLandmarks.length; i++) {
      const lm = rawLandmarks[i];
      if (!Array.isArray(lm) || lm.length < 21) continue;
      const cat = rawHandednesses[i]?.[0] || {};
      const rawLabel = cat.categoryName || cat.displayName || '';
      const score = Number(cat.score ?? 0);
      hands.push({
        side: normalizeHandedness(rawLabel, mirrored),
        rawHandedness: rawLabel || 'Unknown',
        handednessScore: Number.isFinite(score) ? score : 0,
        landmarks: lm
      });
    }
    return hands;
  }

  #drawOverlay(canvasEl, hands, mirrored) {
    const ctx = canvasEl.getContext('2d');
    if (!ctx) return;

    const w = canvasEl.width;
    const h = canvasEl.height;
    ctx.clearRect(0, 0, w, h);

    if (!hands.length) return;

    hands.forEach((hand) => {
      const isLeft = hand.side === 'LEFT';
      const lineColor = isLeft ? 'rgba(0, 240, 255, 0.85)' : 'rgba(245, 158, 11, 0.88)';
      const pointFill = isLeft ? '#00f0ff' : '#fbbf24';
      const labelPrefix = isLeft ? 'IZQ' : hand.side === 'RIGHT' ? 'DER' : 'MANO';

      const project = (pt) => ({
        x: (mirrored ? 1 - pt.x : pt.x) * w,
        y: pt.y * h
      });

      // Conexiones
      ctx.strokeStyle = lineColor;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      HAND_CONNECTIONS.forEach(([a, b]) => {
        const p1 = project(hand.landmarks[a]);
        const p2 = project(hand.landmarks[b]);
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
      });
      ctx.stroke();

      // 21 puntos
      hand.landmarks.forEach((pt, idx) => {
        const { x, y } = project(pt);
        const radius = idx === 0 || idx === 4 || idx === 8 || idx === 9 ? 4.5 : 3;
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fillStyle = idx === 4 || idx === 8 ? '#ffffff' : pointFill;
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = '#040814';
        ctx.stroke();
      });

      // Etiqueta legible no espejada cerca de muñeca (0)
      const wrist = project(hand.landmarks[0]);
      const pct = Math.round((hand.handednessScore || 0) * 100);
      const label = `${labelPrefix} · lat:${pct}%`;
      ctx.font = 'bold 12px ui-monospace, SFMono-Regular, Menlo, monospace';
      const textWidth = ctx.measureText(label).width;
      const boxW = textWidth + 12;
      const boxH = 20;
      const boxX = Math.max(6, Math.min(w - boxW - 6, wrist.x - boxW / 2));
      const boxY = Math.max(6, Math.min(h - boxH - 6, wrist.y + 12));

      ctx.fillStyle = 'rgba(4, 8, 20, 0.85)';
      ctx.fillRect(boxX, boxY, boxW, boxH);
      ctx.strokeStyle = pointFill;
      ctx.lineWidth = 1;
      ctx.strokeRect(boxX, boxY, boxW, boxH);
      ctx.fillStyle = pointFill;
      ctx.fillText(label, boxX + 6, boxY + 14);
    });
  }

  stopLoop() {
    this.running = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  dispose() {
    this.stopLoop();
    if (this.handLandmarker) {
      try {
        this.handLandmarker.close();
      } catch (_) {}
      this.handLandmarker = null;
    }
    this.initialized = false;
    this.delegate = 'NONE';
  }
}
