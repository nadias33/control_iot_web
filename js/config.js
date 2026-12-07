/**
 * Configuración centralizada de la aplicación de control IoT.
 * Apunta al servidor público AWS EC2 (HTTPS/WSS en puerto 8000).
 */
export const API_BASE_URL = 'https://52.202.139.21:8000';
export const WS_BASE_URL = 'wss://52.202.139.21:8000';

export const CONFIG = {
  // Identificador del vehículo configurado en RDS
  VEHICLE_ID: 1,

  // URLs base unificadas hacia AWS EC2
  API_BASE_URL,
  WS_BASE_URL,

  // URL WebSocket Seguro (WSS puerto 8000) segregado por vehículo
  WS_URL: `${WS_BASE_URL}/ws/vehiculos/1`,

  getWsUrl(vehicleId = this.VEHICLE_ID, authOpts = {}) {
    const base = `${WS_BASE_URL}/ws/vehiculos/${vehicleId}`;
    const params = new URLSearchParams();
    if (authOpts?.token) {
      params.set('token', authOpts.token);
    } else if (authOpts?.guestToken) {
      params.set('guest_token', authOpts.guestToken);
    }
    const qs = params.toString();
    return qs ? `${base}?${qs}` : base;
  },

  // Intervalo de reconexión automática y backoff exponencial acotado (WSS)
  WS_RECONNECT_INTERVAL_MS: 3000,
  WS_RECONNECT_BASE_MS: 1500,
  WS_RECONNECT_MAX_MS: 20000,
  WS_RECONNECT_MAX_ATTEMPTS: 8,

  // Intervalo de comprobación periódica de salud de la API (en milisegundos)
  HEALTH_CHECK_INTERVAL_MS: 15000,

  // Tiempo de espera máximo para peticiones Fetch (ms)
  REQUEST_TIMEOUT_MS: 6000,

  // Configuración del laboratorio integrado de Visión por Computadora (MediaPipe Hand Landmarker)
  CV: {
    MEDIAPIPE_VERSION: '0.10.14',
    MEDIAPIPE_BUNDLE_URL: 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs',
    MEDIAPIPE_WASM_URL: 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm',
    MODEL_ASSET_URL: 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
    NUM_HANDS: 2,
    MIRROR: true,
    MAX_FPS: 24,
    MIN_DETECTION_CONFIDENCE: 0.55,
    MIN_PRESENCE_CONFIDENCE: 0.55,
    MIN_TRACKING_CONFIDENCE: 0.5,
    CONFIRM_MS: 250,
    LOSS_STOP_MS: 200,
    TILT_THRESHOLD_DEG: 24,
    DEADZONE_DEG: 14,
    HYSTERESIS_DEG: 5,
    VERTICAL_THRESHOLD: 0.12,
    VERTICAL_HYSTERESIS: 0.025,
    PINCH_THRESHOLD: 0.38,
    MAX_CONSOLE_LINES: 80
  },

  // Configuración del laboratorio integrado de Sensores Inerciales (IMU - Práctica 5.2)
  // Valores calibrados para evitar disparos bruscos en teléfono real (ajustables en UI)
  IMU: {
    TRACKS_DEADZONE_DEG: 18,
    TRACKS_THRESHOLD_DEG: 32,
    TRACKS_HYSTERESIS_DEG: 6,
    CABIN_DEADZONE_DEG: 24,
    CABIN_THRESHOLD_DEG: 42,
    CABIN_HYSTERESIS_DEG: 8,
    STABILITY_MS: 420,
    SENSOR_STALE_MS: 1200,
    EMA_ALPHA: 0.18,
    GRAVITY_LPF_ALPHA: 0.85,
    SHAKE_THRESHOLD_MS2: 9.0,
    SHAKE_BRAKE_RATIO: 0.5,
    SHAKE_MIN_WINDOW_MS: 100,
    SHAKE_MAX_WINDOW_MS: 320,
    SHAKE_LOCKOUT_MS: 1100,
    SHAKE_PULSE_MS: 600,
    CALIB_SAMPLES: 10,
    CALIB_SETTLE_MS: 220,
    MAX_CONSOLE_LINES: 80
  },

  // Mapeo canónico de comandos hacia códigos reales del control NO. 555-104 (+ DETENER)
  COMANDOS: {
    AVANZAR: 1,
    RETROCEDER: 2,
    GIRAR_IZQUIERDA: 3,
    GIRAR_IZQ: 3,
    GIRAR_DERECHA: 4,
    GIRAR_DER: 4,
    SUBIR_GARRA: 5,
    SUBIR_BRAZO: 5,
    BAJAR_GARRA: 6,
    BAJAR_BRAZO: 6,
    LUZ: 7,
    SONIDO: 8,
    DETENER: 9,
    CABINA_IZQUIERDA: 10,
    CABINA_IZQ: 10,
    CABINA_DERECHA: 11,
    CABINA_DER: 11,
    VELOCIDAD: 12,
    DEMO_AUTO: 13
  }
};