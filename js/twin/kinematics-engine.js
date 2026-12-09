/**
 * @file kinematics-engine.js
 * Motor cinemático puro (SRP/OCP/DIP) del Gemelo Digital 3D.
 * Independiente de DOM, red y Three.js: gestiona cinemática diferencial de orugas,
 * articulaciones de cabina/brazo/cucharón sin interpenetración ni deriva numérica,
 * cálculo geométrico de pistones entre pasadores, filtrado/deduplicación WSS y modos DEMO/REAL.
 */

import { KINEMATIC_LIMITS } from './excavator-spec.js';

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function wrapAngleRad(rad) {
  const twoPi = Math.PI * 2;
  let a = ((Number(rad) || 0) + Math.PI) % twoPi;
  if (a < 0) a += twoPi;
  return a - Math.PI;
}

/**
 * Calcula punto medio, longitud y vector unitario de dirección entre dos anclajes 3D
 * para orientar pistones hidráulicos (camisa + vástago) entre pasadores reales.
 */
export function computePistonGeometry(anchorA, anchorB) {
  const dx = anchorB.x - anchorA.x;
  const dy = anchorB.y - anchorA.y;
  const dz = anchorB.z - anchorA.z;
  const length = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (!Number.isFinite(length) || length < 1e-6) {
    return {
      length: 0,
      midpoint: { x: anchorA.x, y: anchorA.y, z: anchorA.z },
      direction: { x: 0, y: 1, z: 0 }
    };
  }
  return {
    length,
    midpoint: {
      x: (anchorA.x + anchorB.x) * 0.5,
      y: (anchorA.y + anchorB.y) * 0.5,
      z: (anchorA.z + anchorB.z) * 0.5
    },
    direction: {
      x: dx / length,
      y: dy / length,
      z: dz / length
    }
  };
}

const CODE_TO_CANONICAL = Object.freeze({
  1: 'AVANZAR',
  2: 'RETROCEDER',
  3: 'GIRAR_IZQUIERDA',
  4: 'GIRAR_DERECHA',
  5: 'SUBIR_GARRA',
  6: 'BAJAR_GARRA',
  7: 'LUZ',
  8: 'SONIDO',
  9: 'DETENER',
  10: 'CABINA_IZQUIERDA',
  11: 'CABINA_DERECHA',
  12: 'VELOCIDAD',
  13: 'DEMO_AUTO'
});

const NAME_ALIASES = Object.freeze({
  AVANZAR: 'AVANZAR',
  ADELANTE: 'AVANZAR',
  FORWARD: 'AVANZAR',
  RETROCEDER: 'RETROCEDER',
  ATRAS: 'RETROCEDER',
  BACKWARD: 'RETROCEDER',
  GIRAR_IZQUIERDA: 'GIRAR_IZQUIERDA',
  GIRAR_IZQ: 'GIRAR_IZQUIERDA',
  IZQUIERDA: 'GIRAR_IZQUIERDA',
  TRACK_LEFT: 'GIRAR_IZQUIERDA',
  GIRAR_DERECHA: 'GIRAR_DERECHA',
  GIRAR_DER: 'GIRAR_DERECHA',
  DERECHA: 'GIRAR_DERECHA',
  TRACK_RIGHT: 'GIRAR_DERECHA',
  SUBIR_GARRA: 'SUBIR_GARRA',
  SUBIR_BRAZO: 'SUBIR_GARRA',
  SUBIR_PALA: 'SUBIR_GARRA',
  UNINSTALL: 'SUBIR_GARRA',
  DESCARGAR: 'SUBIR_GARRA',
  DESENGANCHE: 'SUBIR_GARRA',
  BAJAR_GARRA: 'BAJAR_GARRA',
  BAJAR_BRAZO: 'BAJAR_GARRA',
  BAJAR_PALA: 'BAJAR_GARRA',
  DIG: 'BAJAR_GARRA',
  CAVAR: 'BAJAR_GARRA',
  EXCAVAR: 'BAJAR_GARRA',
  LUZ: 'LUZ',
  LUCES: 'LUZ',
  LIGHT: 'LUZ',
  SONIDO: 'SONIDO',
  MUSICA: 'SONIDO',
  MUSIC: 'SONIDO',
  BOCINA: 'SONIDO',
  CLAXON: 'SONIDO',
  DETENER: 'DETENER',
  STOP: 'DETENER',
  PARAR: 'DETENER',
  ALTO: 'DETENER',
  CABINA_IZQUIERDA: 'CABINA_IZQUIERDA',
  CABINA_IZQ: 'CABINA_IZQUIERDA',
  GIRAR_CABINA_IZQ: 'CABINA_IZQUIERDA',
  GIRAR_CABINA_IZQUIERDA: 'CABINA_IZQUIERDA',
  ROTAR_CABINA_IZQUIERDA: 'CABINA_IZQUIERDA',
  TURNTABLE_LEFT: 'CABINA_IZQUIERDA',
  CABINA_DERECHA: 'CABINA_DERECHA',
  CABINA_DER: 'CABINA_DERECHA',
  GIRAR_CABINA_DER: 'CABINA_DERECHA',
  GIRAR_CABINA_DERECHA: 'CABINA_DERECHA',
  ROTAR_CABINA_DERECHA: 'CABINA_DERECHA',
  TURNTABLE_RIGHT: 'CABINA_DERECHA',
  VELOCIDAD: 'VELOCIDAD',
  SPEED: 'VELOCIDAD',
  DEMO_AUTO: 'DEMO_AUTO',
  ONE_KEY_DEMO: 'DEMO_AUTO',
  DEMO: 'DEMO_AUTO',
  AUTODEMO: 'DEMO_AUTO'
});

export function resolveCanonicalCommand({ comando, codigo } = {}) {
  const norm = String(comando || '')
    .trim()
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\s-]+/g, '_');
  if (NAME_ALIASES[norm]) return NAME_ALIASES[norm];
  const numCode = Number(codigo);
  if (CODE_TO_CANONICAL[numCode]) return CODE_TO_CANONICAL[numCode];
  return null;
}

const LOCAL_DEMO_SCRIPT = Object.freeze([
  { cmd: 'AVANZAR', durationMs: 1200 },
  { cmd: 'GIRAR_DERECHA', durationMs: 900 },
  { cmd: 'CABINA_DERECHA', durationMs: 1000 },
  { cmd: 'BAJAR_GARRA', durationMs: 1300 },
  { cmd: 'SUBIR_GARRA', durationMs: 1300 },
  { cmd: 'CABINA_IZQUIERDA', durationMs: 1100 },
  { cmd: 'GIRAR_IZQUIERDA', durationMs: 900 },
  { cmd: 'RETROCEDER', durationMs: 1200 },
  { cmd: 'BAJAR_GARRA', durationMs: 1100 },
  { cmd: 'SUBIR_GARRA', durationMs: 1100 },
  { cmd: 'DETENER', durationMs: 400 }
]);

export class ExcavatorKinematicsEngine {
  constructor(options = {}) {
    this.vehicleId = Number(options.vehicleId) || 1;
    this.limits = { ...KINEMATIC_LIMITS, ...(options.limits || {}) };
    this.speeds = { ...KINEMATIC_LIMITS.speeds, ...(options.speeds || {}) };
    this.onStateChange = typeof options.onStateChange === 'function' ? options.onStateChange : () => {};

    // Modo seguro inicial: DEMO local (sin escritura física), REAL desarmado por defecto
    this.mode = 'DEMO'; // 'DEMO' | 'REAL'
    this.realArmed = false;
    this.wsConnected = false;

    // Deduplicación y protección contra eventos WSS obsoletos
    this.lastEventTimestampMs = 0;
    this.lastEventSignature = '';
    this.lastEventReceivedAtMs = 0;
    this.lastDiscreteToggle = { cmd: '', atMs: 0 };
    // Cola 1-a-1 de ecos locales pendientes (hasta 6000 ms) para evitar doble toggle cuando RDS+WSS tarda > 700 ms
    this.pendingMirrorEchoes = [];

    // La excavadora física 1/64 "970 TOP" enciende con su LED frontal y sonido encendidos por defecto
    this.initialLightOn = options.initialLightOn !== undefined ? Boolean(options.initialLightOn) : true;
    this.initialSoundOn = options.initialSoundOn !== undefined ? Boolean(options.initialSoundOn) : true;

    // Secuencia DEMO automática (DEMO_AUTO #13)
    this.demoSequenceActive = false;
    this.demoStepIdx = 0;
    this.demoStepElapsedMs = 0;
    this.demoStartedAtMs = 0;

    this.resetPose();
  }

  setVehicleId(vehicleId) {
    this.vehicleId = Number(vehicleId) || 1;
    this.lastEventTimestampMs = 0;
    this.lastEventSignature = '';
    this.stopMotion('CAMBIO_VEHICULO');
  }

  resetPose() {
    const p = this.limits.initialPose;
    this.pose = {
      x: p.x,
      z: p.z,
      headingRad: p.headingRad,
      cabinYawRad: p.cabinYawRad,
      boomPitchRad: p.boomPitchRad,
      stickPitchRad: p.stickPitchRad,
      bucketPitchRad: p.bucketPitchRad,
      trackLeftOffset: 0,
      trackRightOffset: 0,
      lightOn: this.initialLightOn,
      soundOn: this.initialSoundOn,
      highSpeed: false,
      soundPulseMs: 0,
      soundWavePhase: 0
    };
    this.activeCommand = 'DETENER';
    this.activeOrigin = 'INICIAL';
    this.motionRemainingMs = 0;
    this.demoSequenceActive = false;
    this.demoStartedAtMs = 0;
    this.poseStatusLabel = this.mode === 'DEMO' ? 'DEMO local (sin escritura física)' : 'Pose estimada (sin sensores físicos)';
    this._emit();
  }

  /**
   * Invierte únicamente el estado visual de la luz en el modelo 3D (sin enviar orden al carro físico)
   * para realinear en 1 clic si la excavadora física se encendió o cambió de estado fuera de la app.
   */
  toggleLightLocalOnly() {
    this.pose.lightOn = !this.pose.lightOn;
    this.poseStatusLabel = `Luz 3D ajustada manualmente (${this.pose.lightOn ? 'ENCENDIDA' : 'APAGADA'})`;
    this._emit();
    return this.pose.lightOn;
  }

  /**
   * Invierte únicamente el estado visual del sonido/música en el modelo 3D (sin enviar orden al carro físico).
   */
  toggleSoundLocalOnly() {
    this.pose.soundOn = !this.pose.soundOn;
    this.pose.soundPulseMs = this.pose.soundOn ? 900 : 0;
    this.poseStatusLabel = `Sonido 3D ajustado manualmente (${this.pose.soundOn ? 'ENCENDIDO' : 'APAGADO'})`;
    this._emit();
    return this.pose.soundOn;
  }

  _prunePendingEchoes(nowMs) {
    this.pendingMirrorEchoes = this.pendingMirrorEchoes.filter((e) => nowMs - e.atMs >= -500 && nowMs - e.atMs <= 6000);
  }

  _recordPendingEcho(cmd, origen, nowMs) {
    this._prunePendingEchoes(nowMs);
    this.pendingMirrorEchoes.push({
      cmd,
      origen: String(origen || '').slice(0, 30),
      atMs: nowMs
    });
  }

  _consumePendingEcho(cmd, origen, nowMs) {
    this._prunePendingEchoes(nowMs);
    const normOrigin = String(origen || '').slice(0, 30);
    let idx = this.pendingMirrorEchoes.findIndex((e) => e.cmd === cmd && e.origen === normOrigin);
    if (idx === -1) {
      idx = this.pendingMirrorEchoes.findIndex((e) => e.cmd === cmd);
    }
    if (idx !== -1) {
      this.pendingMirrorEchoes.splice(idx, 1);
      return true;
    }
    return false;
  }

  _startDemoAutoSequence(originStr, label, nowMs = Date.now()) {
    this.demoSequenceActive = true;
    this.demoStartedAtMs = nowMs;
    this.demoStepIdx = 0;
    this.demoStepElapsedMs = 0;
    const first = LOCAL_DEMO_SCRIPT[0];
    this._activateCommand(first.cmd, originStr, first.durationMs);
    this.poseStatusLabel = label;
    this._emit();
  }

  setMode(nextMode) {
    const normalized = nextMode === 'REAL' ? 'REAL' : 'DEMO';
    if (normalized === 'REAL' && !this.wsConnected) {
      return { ok: false, reason: 'Requiere WSS en línea para cambiar a modo REAL.' };
    }
    this.mode = normalized;
    this.realArmed = false; // REAL siempre entra desarmado por seguridad
    this.demoSequenceActive = false;
    this.stopMotion(normalized === 'REAL' ? 'MODO_REAL_DESARMADO' : 'MODO_DEMO');
    return { ok: true };
  }

  setRealArmed(armed) {
    const next = Boolean(armed);
    if (next && (this.mode !== 'REAL' || !this.wsConnected)) {
      this.realArmed = false;
      this._emit();
      return { ok: false, reason: 'Activa modo REAL con WSS conectado antes de armar.' };
    }
    this.realArmed = next;
    if (!next) {
      this.stopMotion('REAL_DESARMADO');
    } else {
      this.poseStatusLabel = 'REAL armado · Pose estimada desde WSS';
      this._emit();
    }
    return { ok: true };
  }

  setWsConnected(connected) {
    const next = Boolean(connected);
    const wasConnected = this.wsConnected;
    this.wsConnected = next;
    if (!next && wasConnected) {
      // Pérdida de WSS implica desarme y parada visual inmediata (sin replay al reconectar)
      this.realArmed = false;
      this.lastEventSignature = '';
      if (this.mode === 'REAL') {
        this.stopMotion('WSS_PERDIDO_STOP');
        this.poseStatusLabel = 'DESARMADO · WSS desconectado (parada visual)';
      }
      this._emit();
    } else if (next && !wasConnected) {
      // Al reconectar permanece desarmado; nunca reproduce eventos anteriores
      this.realArmed = false;
      this._emit();
    }
  }

  /**
   * Aplica un comando local únicamente permitido en modo DEMO (sin escribir en backend/RDS).
   */
  applyDemoCommand(commandName, durationMs = this.limits.defaultCommandDurationMs) {
    if (this.mode !== 'DEMO') {
      return { ok: false, reason: 'Los comandos locales solo aplican en modo DEMO.' };
    }
    const canonical = resolveCanonicalCommand({ comando: commandName });
    if (!canonical) return { ok: false, reason: `Comando desconocido: ${commandName}` };

    if (canonical === 'DEMO_AUTO') {
      this._startDemoAutoSequence('DEMO_LOCAL_AUTO', 'DEMO local · Secuencia automática', Date.now());
      return { ok: true, canonical };
    }

    this.demoSequenceActive = false;
    this._activateCommand(canonical, 'DEMO_LOCAL', durationMs);
    this.poseStatusLabel = 'DEMO local (sin escritura física)';
    this._emit();
    return { ok: true, canonical };
  }

  /**
   * Refleja de inmediato en el modelo 3D cualquier movimiento disparado por el usuario
   * desde Joysticks, Voz Mickey, Gestos CV o Giroscopio IMU para moverse a la par
   * de la excavadora física sin esperar ida/vuelta de red y sin doble toggle.
   */
  applyLiveMirrorCommand({ comando, codigo, origen = 'CONTROL', durationMs = this.limits.defaultCommandDurationMs, isLive = false } = {}, nowMs = Date.now()) {
    const canonical = resolveCanonicalCommand({ comando, codigo });
    if (!canonical) {
      return { applied: false, reason: 'Comando no reconocido para espejo 3D' };
    }

    const originStr = String(origen || 'CONTROL');

    if (canonical === 'DETENER') {
      this.demoSequenceActive = false;
      this.activeCommand = 'DETENER';
      this.activeOrigin = originStr;
      this.motionRemainingMs = 0;
      this.poseStatusLabel = isLive
        ? 'Sincronizado en vivo · En reposo'
        : 'Vista espejo · En reposo';
      this._emit();
      return { applied: true, canonical };
    }

    if (canonical === 'DEMO_AUTO') {
      if (isLive) {
        this._recordPendingEcho('DEMO_AUTO', originStr, nowMs);
      }
      this._startDemoAutoSequence(
        originStr,
        isLive ? 'Sincronizado en vivo · Secuencia DEMO' : 'Vista espejo · Secuencia DEMO',
        nowMs
      );
      return { applied: true, canonical };
    }

    if (canonical === 'LUZ' || canonical === 'VELOCIDAD' || canonical === 'SONIDO') {
      // Antirrebote corto de 250 ms para evitar doble toque accidental del mismo botón (sin bloquear toques intencionales)
      if (this.lastDiscreteToggle.cmd === canonical && Math.abs(nowMs - this.lastDiscreteToggle.atMs) < 250) {
        return { applied: false, reason: 'Toggle discreto deduplicado' };
      }
      this.lastDiscreteToggle = { cmd: canonical, atMs: nowMs };
      if (isLive) {
        this._recordPendingEcho(canonical, originStr, nowMs);
      }
      this._activateCommand(canonical, originStr, durationMs);
      this.poseStatusLabel = isLive
        ? 'Sincronizado en vivo · Pose estimada'
        : 'Vista espejo local (simulación)';
      this._emit();
      return { applied: true, canonical };
    }

    this.demoSequenceActive = false;
    this._activateCommand(canonical, originStr, durationMs);
    this.poseStatusLabel = isLive
      ? 'Sincronizado en vivo · Pose estimada'
      : 'Vista espejo local (simulación)';
    this._emit();
    return { applied: true, canonical };
  }

  /**
   * Procesa eventos WSS reales con filtrado de vehículo, deduplicación y descarte de obsoletos.
   * En modo REAL anima únicamente a partir de eventos WSS válidos.
   */
  applyWssEvent(eventType, payload, nowMs = Date.now()) {
    const tipo = String(eventType || '').toUpperCase();
    const allowed = new Set([
      'ESTADO_INICIAL',
      'MOVIMIENTO_INDIVIDUAL',
      'DEMO_INICIO',
      'DEMO_MOVIMIENTO',
      'DEMO_FIN',
      'DEMO_CANCELADA'
    ]);
    if (!allowed.has(tipo) || !payload || typeof payload !== 'object') {
      return { applied: false, reason: 'Tipo de evento ignorado' };
    }

    const data = payload.datos && typeof payload.datos === 'object' ? payload.datos : payload;
    const msgVeh = payload.id_vehiculo ?? data.id_vehiculo ?? null;
    if (msgVeh !== null && Number(msgVeh) !== this.vehicleId) {
      return { applied: false, reason: 'Evento corresponde a otro vehículo' };
    }

    if (tipo === 'DEMO_INICIO') {
      this.demoSequenceActive = false;
      this.lastEventSignature = '';
      this.lastEventTimestampMs = 0;
      this.activeOrigin = `WSS_DEMO_${data.id_demo ?? ''}`.replace(/_$/, '');
      this.poseStatusLabel = 'DEMO RDS en vivo · Ejecutando pasos WSS';
      this._emit();
      return { applied: true, canonical: 'DETENER' };
    }

    if (tipo === 'DEMO_FIN' || tipo === 'DEMO_CANCELADA') {
      this.stopMotion(`WSS_${tipo}`);
      this.poseStatusLabel = 'Pose estimada · DEMO finalizada por servidor';
      this._emit();
      return { applied: true, canonical: 'DETENER' };
    }

    const canonical = resolveCanonicalCommand({
      comando: data.comando ?? payload.comando,
      codigo: data.codigo ?? payload.codigo
    });
    if (!canonical) {
      return { applied: false, reason: 'Evento WSS sin comando del catálogo' };
    }

    // Validación de obsolescencia por timestamp para movimientos individuales (los pasos DEMO_MOVIMIENTO siguen su orden del servidor)
    const tsRaw = data.timestamp || payload.timestamp || data.fecha_actualizacion || null;
    const parsedTs = tsRaw ? Date.parse(String(tsRaw)) : NaN;
    if (Number.isFinite(parsedTs) && tipo === 'MOVIMIENTO_INDIVIDUAL') {
      if (parsedTs + 50 < this.lastEventTimestampMs) {
        return { applied: false, reason: 'Evento WSS obsoleto descartado' };
      }
      this.lastEventTimestampMs = parsedTs;
    }

    // Deduplicación de eventos idénticos consecutivos en ventana corta (< 120 ms), respetando número de orden DEMO
    const ordenTag = data.orden ?? payload.orden ?? '';
    const sig = `${tipo}|${ordenTag}|${canonical}|${data.origen || payload.origen || ''}|${tsRaw || ''}`;
    if (sig === this.lastEventSignature && nowMs - this.lastEventReceivedAtMs < 120) {
      return { applied: false, reason: 'Evento WSS duplicado ignorado' };
    }
    this.lastEventSignature = sig;
    this.lastEventReceivedAtMs = nowMs;

    if (tipo === 'ESTADO_INICIAL') {
      // Estado inicial informativo: no inicia desplazamiento autónomo peligroso
      this.activeCommand = canonical;
      this.activeOrigin = 'WSS_ESTADO_INICIAL';
      this.motionRemainingMs = 0;
      this.poseStatusLabel = 'Pose estimada · Estado inicial RDS';
      this._emit();
      return { applied: true, canonical };
    }

    const originStr = String(
      data.origen || payload.origen || (tipo === 'DEMO_MOVIMIENTO' ? `DEMO_PASO_${ordenTag || 1}` : `WSS_${tipo}`)
    );

    // Si llega DEMO_AUTO (#13) por WSS: consume el eco propio sin reiniciar/cortar la secuencia
    if (canonical === 'DEMO_AUTO') {
      const wasOwnEcho = this._consumePendingEcho('DEMO_AUTO', originStr, nowMs);
      if (wasOwnEcho || (this.demoSequenceActive && Math.abs(nowMs - this.demoStartedAtMs) < 6000)) {
        this.activeOrigin = originStr;
        this.poseStatusLabel = 'Sincronizado WSS · Secuencia DEMO en curso';
        this._emit();
        return { applied: true, canonical };
      }
      this._startDemoAutoSequence(originStr, 'Sincronizado WSS · Secuencia DEMO en curso', nowMs);
      return { applied: true, canonical };
    }

    const hasExplicitDur = Number.isFinite(Number(data.duracion_ms));
    const durMs = hasExplicitDur
      ? clamp(Number(data.duracion_ms), 150, 30000)
      : (this.activeCommand === canonical && this.motionRemainingMs > this.limits.defaultCommandDurationMs
        ? this.motionRemainingMs
        : this.limits.defaultCommandDurationMs);

    // Evita doble toggle en LUZ / VELOCIDAD / SONIDO al consumir 1-a-1 el eco WSS de un botón pulsado localmente (hasta 6 s)
    if (canonical === 'LUZ' || canonical === 'VELOCIDAD' || canonical === 'SONIDO') {
      if (tipo !== 'DEMO_MOVIMIENTO') {
        const consumedEcho = this._consumePendingEcho(canonical, originStr, nowMs);
        const recentLocal = this.lastDiscreteToggle.cmd === canonical && Math.abs(nowMs - this.lastDiscreteToggle.atMs) < 700;
        if (consumedEcho || recentLocal) {
          this.activeOrigin = originStr;
          this.poseStatusLabel = 'Sincronizado WSS · Pose estimada';
          this._emit();
          return { applied: true, canonical, deduplicatedToggle: true };
        }
      }
      this.lastDiscreteToggle = { cmd: canonical, atMs: nowMs };
    }

    // En modo REAL (o vista espejo WSS / DEMO RDS), anima a partir del evento validado
    this.demoSequenceActive = false;
    this._activateCommand(canonical, originStr, durMs);
    this.poseStatusLabel = tipo === 'DEMO_MOVIMIENTO'
      ? `DEMO RDS en vivo · Paso #${ordenTag || 1} (${canonical})`
      : 'Pose estimada · Evento WSS (sin encoders físicos)';
    this._emit();
    return { applied: true, canonical };
  }

  stopMotion(origin = 'STOP_PRIORITARIO') {
    this.demoSequenceActive = false;
    this.activeCommand = 'DETENER';
    this.activeOrigin = origin;
    this.motionRemainingMs = 0;
    this._emit();
  }

  _activateCommand(canonical, origin, durationMs) {
    this.activeOrigin = origin;

    if (canonical === 'DETENER') {
      this.activeCommand = 'DETENER';
      this.motionRemainingMs = 0;
      return;
    }
    if (canonical === 'LUZ') {
      this.pose.lightOn = !this.pose.lightOn;
      return;
    }
    if (canonical === 'VELOCIDAD') {
      this.pose.highSpeed = !this.pose.highSpeed;
      return;
    }
    if (canonical === 'SONIDO') {
      this.pose.soundOn = !this.pose.soundOn;
      this.pose.soundPulseMs = this.pose.soundOn ? 900 : 0;
      return;
    }

    this.activeCommand = canonical;
    this.motionRemainingMs = clamp(Number(durationMs) || this.limits.defaultCommandDurationMs, 150, 30000);
  }

  /**
   * Avanza la cinemática un paso con delta acotado (<= maxDeltaSec).
   */
  step(rawDtSec) {
    const dt = clamp(Number(rawDtSec) || 0, 0, this.limits.maxDeltaSec);
    if (dt <= 0) return this.getSnapshot();

    const dtMs = dt * 1000;
    if (this.pose.soundPulseMs > 0) {
      this.pose.soundPulseMs = Math.max(0, this.pose.soundPulseMs - dtMs);
    }
    if (this.pose.soundOn) {
      this.pose.soundWavePhase = (this.pose.soundWavePhase + dt * 0.9) % 1;
    } else {
      this.pose.soundWavePhase = 0;
    }

    // Secuencia DEMO encadenada (funciona tanto en DEMO local como en vivo al disparar DEMO_AUTO #13)
    if (this.demoSequenceActive) {
      this.demoStepElapsedMs += dtMs;
      const curStep = LOCAL_DEMO_SCRIPT[this.demoStepIdx];
      if (curStep && this.demoStepElapsedMs >= curStep.durationMs) {
        this.demoStepIdx += 1;
        this.demoStepElapsedMs = 0;
        if (this.demoStepIdx >= LOCAL_DEMO_SCRIPT.length) {
          this.demoSequenceActive = false;
          this.stopMotion('DEMO_FIN');
        } else {
          const next = LOCAL_DEMO_SCRIPT[this.demoStepIdx];
          this._activateCommand(next.cmd, 'DEMO_AUTO', next.durationMs);
          this._emit();
        }
      }
    }

    if (this.activeCommand === 'DETENER' || this.motionRemainingMs <= 0) {
      if (this.activeCommand !== 'DETENER' && this.motionRemainingMs <= 0) {
        this.activeCommand = 'DETENER';
        this._emit();
      }
      return this.getSnapshot();
    }

    this.motionRemainingMs = Math.max(0, this.motionRemainingMs - dtMs);

    const mul = this.pose.highSpeed ? this.speeds.highSpeedMultiplier : 1.0;
    const linSpeed = this.speeds.linearUnitsPerSec * mul;
    const turnSpeed = this.speeds.trackTurnRadPerSec * mul;
    const cabSpeed = this.speeds.cabinYawRadPerSec * mul;
    const boomSpeed = this.speeds.boomPitchRadPerSec * mul;
    const stickSpeed = this.speeds.stickPitchRadPerSec * mul;
    const bucketSpeed = this.speeds.bucketPitchRadPerSec * mul;

    switch (this.activeCommand) {
      case 'AVANZAR': {
        const dist = linSpeed * dt;
        this.pose.x = clamp(this.pose.x + Math.sin(this.pose.headingRad) * dist, -this.limits.arenaLimitUnits, this.limits.arenaLimitUnits);
        this.pose.z = clamp(this.pose.z + Math.cos(this.pose.headingRad) * dist, -this.limits.arenaLimitUnits, this.limits.arenaLimitUnits);
        this.pose.trackLeftOffset = (this.pose.trackLeftOffset + dist) % 1;
        this.pose.trackRightOffset = (this.pose.trackRightOffset + dist) % 1;
        break;
      }
      case 'RETROCEDER': {
        const dist = linSpeed * dt;
        this.pose.x = clamp(this.pose.x - Math.sin(this.pose.headingRad) * dist, -this.limits.arenaLimitUnits, this.limits.arenaLimitUnits);
        this.pose.z = clamp(this.pose.z - Math.cos(this.pose.headingRad) * dist, -this.limits.arenaLimitUnits, this.limits.arenaLimitUnits);
        this.pose.trackLeftOffset = (this.pose.trackLeftOffset - dist + 1) % 1;
        this.pose.trackRightOffset = (this.pose.trackRightOffset - dist + 1) % 1;
        break;
      }
      case 'GIRAR_IZQUIERDA': {
        // Giro diferencial en sitio: oruga izq atrás, oruga der adelante -> +headingRad (CCW visto desde arriba)
        const dYaw = turnSpeed * dt;
        this.pose.headingRad = wrapAngleRad(this.pose.headingRad + dYaw);
        this.pose.trackLeftOffset = (this.pose.trackLeftOffset - dYaw * 0.3 + 1) % 1;
        this.pose.trackRightOffset = (this.pose.trackRightOffset + dYaw * 0.3) % 1;
        break;
      }
      case 'GIRAR_DERECHA': {
        const dYaw = turnSpeed * dt;
        this.pose.headingRad = wrapAngleRad(this.pose.headingRad - dYaw);
        this.pose.trackLeftOffset = (this.pose.trackLeftOffset + dYaw * 0.3) % 1;
        this.pose.trackRightOffset = (this.pose.trackRightOffset - dYaw * 0.3 + 1) % 1;
        break;
      }
      case 'CABINA_IZQUIERDA': {
        this.pose.cabinYawRad = wrapAngleRad(this.pose.cabinYawRad + cabSpeed * dt);
        break;
      }
      case 'CABINA_DERECHA': {
        this.pose.cabinYawRad = wrapAngleRad(this.pose.cabinYawRad - cabSpeed * dt);
        break;
      }
      case 'SUBIR_GARRA': {
        // Eleva brazo principal, abre suavemente brazo secundario y nivela/descarga cucharón sin colisiones
        this.pose.boomPitchRad = clamp(
          this.pose.boomPitchRad + boomSpeed * dt,
          this.limits.boomPitchMinRad,
          this.limits.boomPitchMaxRad
        );
        this.pose.stickPitchRad = clamp(
          this.pose.stickPitchRad - stickSpeed * 0.55 * dt,
          this.limits.stickPitchMinRad,
          this.limits.stickPitchMaxRad
        );
        this.pose.bucketPitchRad = clamp(
          this.pose.bucketPitchRad - bucketSpeed * 0.7 * dt,
          this.limits.bucketPitchMinRad,
          this.limits.bucketPitchMaxRad
        );
        break;
      }
      case 'BAJAR_GARRA': {
        // Baja brazo principal (acotado para no traspasar el suelo) y recoge brazo secundario + cucharón en pose de excavación
        this.pose.boomPitchRad = clamp(
          this.pose.boomPitchRad - boomSpeed * dt,
          this.limits.boomPitchMinRad,
          this.limits.boomPitchMaxRad
        );
        this.pose.stickPitchRad = clamp(
          this.pose.stickPitchRad + stickSpeed * 0.55 * dt,
          this.limits.stickPitchMinRad,
          this.limits.stickPitchMaxRad
        );
        this.pose.bucketPitchRad = clamp(
          this.pose.bucketPitchRad + bucketSpeed * 0.75 * dt,
          this.limits.bucketPitchMinRad,
          this.limits.bucketPitchMaxRad
        );
        break;
      }
      default:
        break;
    }

    if (this.motionRemainingMs <= 0) {
      this.activeCommand = 'DETENER';
      this._emit();
    }

    return this.getSnapshot();
  }

  getSnapshot() {
    return {
      mode: this.mode,
      realArmed: this.realArmed,
      wsConnected: this.wsConnected,
      activeCommand: this.activeCommand,
      activeOrigin: this.activeOrigin,
      demoSequenceActive: this.demoSequenceActive,
      motionRemainingMs: Math.round(this.motionRemainingMs),
      poseStatusLabel: this.poseStatusLabel,
      pose: { ...this.pose }
    };
  }

  _emit() {
    this.onStateChange(this.getSnapshot());
  }
}
