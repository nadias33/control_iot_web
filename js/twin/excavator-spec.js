/**
 * @file excavator-spec.js
 * Especificación geométrica y cinemática de la excavadora física RC 1/64 modelo "870" (NO. 555-104)
 * basada en la fotografía de referencia proporcionada (vista 3/4 lateral-izquierda/frontal).
 *
 * SUPUESTOS DECLARADOS:
 * - Escala nominal 1/64 (verificada en publicación del producto junto a smartphone y manos).
 * - Medidas de referencia en milímetros (mm) estimadas a escala 1/64 hasta recibir mediciones
 *   físicas directas con regla/vernier en las 6 vistas.
 * - Factor de escena 3D: 1 unidad Three.js = 100 mm (0.10 m), facilitando precisión de sombras y zoom.
 */

export const SCENE_UNITS_PER_MM = 0.01; // 100 mm -> 1.0 unidad Three.js

export const EXCAVATOR_VISUAL_PALETTE = Object.freeze({
  amberBody: 0xe89c19,      // Amarillo-ámbar industrial de carrocería y brazos
  cabWhite: 0xf1f5f9,       // Cabina blanca característica del modelo 870
  cabGlass: 0x0f172a,       // Cristales oscuros tintados
  engineCoverGray: 0x3b4048,// Cubierta superior gris oscuro del motor
  trackFrameGray: 0x5c626b, // Bastidor gris metálico de orugas con 4 ranuras
  trackRubber: 0x1b1e24,    // Banda de orugas negras con tacos
  darkSteel: 0x242830,      // Torreta, pasadores, anclajes y cilindros
  bucketMetal: 0x949ca6,    // Cucharón gris metálico con 4 dientes
  chromeRod: 0xe2e8f0,      // Vástagos cromados de pistones hidráulicos
  stripeBlack: 0x16191f,    // Franja lateral negra y detalle 870
  accentRed: 0xdc2626,      // Detalle rojo en brazo ("TRUCK") y pilotos traseros
  headlightOn: 0xfef08a,    // LED frontal cabina encendido
  headlightOff: 0x475569    // LED frontal cabina apagado
});

/**
 * Dimensiones en mm (modelo 1/64 "870") y tabla de desviaciones declaradas.
 * `medidoFisicoMm` permanece null hasta que el usuario ingrese mediciones físicas reales.
 */
export const EXCAVATOR_DIMENSIONS_MM = Object.freeze({
  totalLengthRepose: 196,
  totalWidth: 54,
  totalHeightRepose: 98,
  trackLength: 78,
  trackWidth: 14,
  trackHeight: 19,
  trackGaugeCenters: 40,      // Separación entre centros de oruga izq y der
  turretClearance: 7,
  platformLength: 74,
  platformWidth: 48,
  platformHeight: 24,
  cabLength: 30,
  cabWidth: 21,
  cabHeight: 30,
  boomLowerPinToKnee: 48,
  boomKneeToTip: 54,
  stickPinToPin: 60,
  bucketLength: 34,
  bucketWidth: 25,
  bucketDepth: 21
});

export const DIMENSION_DEVIATION_TABLE = Object.freeze([
  { parte: 'Largo total (reposo)', estimadoMm: 196, modelo3dMm: 196, medidoFisicoMm: null, estado: 'Supuesto escala 1/64 (2 fotos ref.)' },
  { parte: 'Ancho total entre orugas', estimadoMm: 54, modelo3dMm: 54, medidoFisicoMm: null, estado: 'Supuesto escala 1/64 (2 fotos ref.)' },
  { parte: 'Alto total (reposo)', estimadoMm: 98, modelo3dMm: 98, medidoFisicoMm: null, estado: 'Supuesto escala 1/64 (2 fotos ref.)' },
  { parte: 'Oruga (largo × ancho × alto)', estimadoMm: '78×14×19', modelo3dMm: '78×14×19', medidoFisicoMm: null, estado: 'Bastidor gris 4 ranuras + banda negra' },
  { parte: 'Plataforma / carrocería 970 TOP', estimadoMm: '74×48×24', modelo3dMm: '74×48×24', medidoFisicoMm: null, estado: 'Ámbar + motor gris + barandal + badge 970 TOP' },
  { parte: 'Cabina frontal izquierda', estimadoMm: '30×21×30', modelo3dMm: '30×21×30', medidoFisicoMm: null, estado: 'Blanca + rejilla protectora gris + baliza techo' },
  { parte: 'Brazo principal (pasador a pasador)', estimadoMm: 96, modelo3dMm: 96, medidoFisicoMm: null, estado: 'Ámbar 2 tramos + decal TRUCK + bloque negro' },
  { parte: 'Brazo secundario (pasador a pasador)', estimadoMm: 60, modelo3dMm: 60, medidoFisicoMm: null, estado: 'Ámbar + acople articulado oscuro' },
  { parte: 'Cucharón metálico (5 dientes)', estimadoMm: '34×25×21', modelo3dMm: '34×25×21', medidoFisicoMm: null, estado: 'Gris metálico fiel a foto (5 dientes)' }
]);

/**
 * Jerarquía cinemática estable y límites seguros para evitar interpenetraciones.
 * Convención de ejes locales Three.js:
 *  +X: derecha del vehículo | +Y: arriba | +Z: frente del vehículo (hacia el brazo/cucharón).
 */
export const KINEMATIC_LIMITS = Object.freeze({
  // Límites articulares en radianes (calibrados para evitar colisión con suelo y cabina)
  boomPitchMinRad: -0.34,   // ~ -19.5° (posición de excavación baja, sin tocar suelo)
  boomPitchMaxRad: 0.58,    // ~ +33.2° (elevación alta sin chocar cabina)
  stickPitchMinRad: -0.78,  // ~ -44.7° (brazo secundario extendido)
  stickPitchMaxRad: 0.42,   // ~ +24.0° (brazo secundario retraído hacia cabina sin colisión)
  bucketPitchMinRad: -0.88, // ~ -50.4° (cucharón abierto/descarga)
  bucketPitchMaxRad: 0.68,  // ~ +39.0° (cucharón cerrado/recolección)

  // Pose inicial en reposo (coincide con la postura de la fotografía 3/4)
  initialPose: Object.freeze({
    x: 0,
    z: 0,
    headingRad: 0,
    cabinYawRad: 0,
    boomPitchRad: 0.24,
    stickPitchRad: -0.18,
    bucketPitchRad: 0.14
  }),

  // Velocidades base calibrables (en unidades de escena / rad por segundo)
  speeds: Object.freeze({
    linearUnitsPerSec: 1.05,     // ~10.5 cm/s reales en escala 1/64
    trackTurnRadPerSec: 1.35,    // ~77°/s giro diferencial de orugas
    cabinYawRadPerSec: 1.20,     // ~69°/s rotación de plataforma/cabina
    boomPitchRadPerSec: 0.68,
    stickPitchRadPerSec: 0.86,
    bucketPitchRadPerSec: 1.05,
    highSpeedMultiplier: 1.55
  }),

  // Arena acotada en el visor 3D (evita deriva fuera del suelo visible)
  arenaLimitUnits: 3.6,
  maxDeltaSec: 0.05,             // Delta máximo acotado por frame (50 ms)
  defaultCommandDurationMs: 3000 // Igualado a DURACION_MANUAL_MS = 3000 del ESP8266 (Regla RN10)
});

export const HIERARCHY_NODE_NAMES = Object.freeze({
  root: 'excavator_root',
  chassis: 'chasis_base',
  trackLeft: 'oruga_izq',
  trackRight: 'oruga_der',
  platform: 'plataforma_superior',
  body: 'carroceria_870',
  cab: 'cabina_blanca',
  cabLight: 'luz_cabina',
  boom: 'brazo_principal',
  stick: 'brazo_secundario',
  bucket: 'cucharon_metalico',
  pistonBoomL: 'piston_boom_izq',
  pistonBoomR: 'piston_boom_der',
  pistonStick: 'piston_stick',
  pistonBucket: 'piston_cucharon'
});
