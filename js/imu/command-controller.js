/**
 * @file command-controller.js
 * Máquina de estados de seguridad y arbitraje de comandos IMU.
 * Garantiza modo local predeterminado, habilitación mantenida, posición neutral obligatoria
 * antes de armar o rearmar tras sacudida, estabilidad temporal, un movimiento activo,
 * STOP prioritario sin ráfagas y cero reproducción de comandos pendientes al reconectar.
 */

export const CANONICAL_CMD_ALIASES = Object.freeze({
    AVANZAR: ['AVANZAR', 'ADELANTE', 'FORWARD'],
    RETROCEDER: ['RETROCEDER', 'ATRAS', 'BACKWARD'],
    GIRAR_IZQUIERDA: ['GIRAR_IZQUIERDA', 'IZQUIERDA', 'LEFT'],
    GIRAR_DERECHA: ['GIRAR_DERECHA', 'DERECHA', 'RIGHT'],
    SUBIR_GARRA: ['SUBIR_GARRA', 'SUBIR_PALA', 'SUBIR_BRAZO', 'CLAW_UP'],
    BAJAR_GARRA: ['BAJAR_GARRA', 'BAJAR_PALA', 'BAJAR_BRAZO', 'CLAW_DOWN'],
    LUZ: ['LUZ', 'LUCES', 'LIGHT'],
    SONIDO: ['SONIDO', 'CLAXON', 'BOCINA', 'SOUND'],
    DETENER: ['DETENER', 'STOP', 'ALTO'],
    CABINA_IZQUIERDA: ['CABINA_IZQUIERDA', 'ROTAR_CABINA_IZQUIERDA', 'CABIN_LEFT'],
    CABINA_DERECHA: ['CABINA_DERECHA', 'ROTAR_CABINA_DERECHA', 'CABIN_RIGHT'],
    VELOCIDAD: ['VELOCIDAD', 'SPEED'],
    DEMO_AUTO: ['DEMO_AUTO', 'DEMO'],
});

export function normalizeCmdName(name) {
    return String(name || '')
        .trim()
        .toUpperCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[\s-]+/g, '_');
}

/**
 * Construye un diccionario normalizado nombreCanónico -> objeto de catálogo real del backend.
 * @param {Array<object>} commandsList
 */
export function buildCatalogMap(commandsList = []) {
    const map = {};
    const list = Array.isArray(commandsList) ? commandsList : [];

    for (const item of list) {
        if (!item || item.activo === false) continue;
        const norm = normalizeCmdName(item.nombre);
        if (!norm) continue;

        let matchedCanonical = null;
        for (const [canonical, aliases] of Object.entries(CANONICAL_CMD_ALIASES)) {
            if (aliases.includes(norm)) {
                matchedCanonical = canonical;
                break;
            }
        }
        const key = matchedCanonical || norm;
        map[key] = {
            id_comando: Number(item.id_comando),
            nombre: String(item.nombre),
            codigo: Number(item.codigo),
            descripcion: item.descripcion ? String(item.descripcion) : '',
        };
    }

    return map;
}

export class ImuCommandController {
    /**
     * @param {{
     *   stabilityMs?: number,
     *   shakePulseMs?: number,
     *   minDispatchIntervalMs?: number,
     *   fallbackCatalog?: Record<string, number>,
     *   onDispatch?: (dispatchInfo: object) => void,
     *   onStateChange?: (stateSnapshot: object) => void,
     *   onLog?: (level: string, message: string) => void
     * }} [deps]
     */
    constructor(deps = {}) {
        this.stabilityMs = Math.max(50, Number(deps.stabilityMs) || 420);
        this.shakePulseMs = Math.max(150, Number(deps.shakePulseMs) || 600);
        this.minDispatchIntervalMs = Math.max(80, Number(deps.minDispatchIntervalMs) || 350);

        this.onDispatch = typeof deps.onDispatch === 'function' ? deps.onDispatch : () => {};
        this.onStateChange = typeof deps.onStateChange === 'function' ? deps.onStateChange : () => {};
        this.onLog = typeof deps.onLog === 'function' ? deps.onLog : () => {};

        this.catalog = {};
        if (deps.fallbackCatalog) {
            for (const [nombre, id_comando] of Object.entries(deps.fallbackCatalog)) {
                this.catalog[normalizeCmdName(nombre)] = {
                    id_comando: Number(id_comando),
                    nombre,
                    codigo: Number(id_comando),
                    descripcion: 'Referencia catálogo local',
                };
            }
        }

        // Estado seguro inicial
        this.mode = 'SIMULATION'; // 'SIMULATION' | 'LIVE'
        this.armed = false;
        this.holdActive = false;
        this.sensorHealthy = false;
        this.calibrated = false;
        this.simulatorActive = false;
        this.apiReachable = false;
        this.wsConnected = false;

        this.activeCommand = 'DETENER';
        this.lastGesture = 'NEUTRAL';
        this.needsNeutralAfterShake = false;
        this.shakePulseUntilMs = 0;

        this.pendingCandidate = null;
        this.pendingSinceMs = 0;
        this.lastDispatchCmd = null;
        this.lastDispatchTimeMs = -Infinity;
    }

    updateTimings({ stabilityMs, shakePulseMs } = {}) {
        if (Number.isFinite(Number(stabilityMs))) {
            this.stabilityMs = Math.max(50, Number(stabilityMs));
        }
        if (Number.isFinite(Number(shakePulseMs))) {
            this.shakePulseMs = Math.max(150, Number(shakePulseMs));
        }
    }

    setCatalog(commandsList) {
        const mapped = buildCatalogMap(commandsList);
        if (Object.keys(mapped).length > 0) {
            this.catalog = mapped;
        }
        this._emitState();
    }

    setConnectivity({ apiReachable, wsConnected } = {}) {
        const prevChannel = this.hasLiveChannel();
        if (typeof apiReachable === 'boolean') this.apiReachable = apiReachable;
        if (typeof wsConnected === 'boolean') this.wsConnected = wsConnected;

        if (this.mode === 'LIVE' && !this.hasLiveChannel()) {
            // Al perder conectividad durante envío real: desarma y limpia cualquier candidato (sin cola pendiente)
            this.armed = false;
            this.holdActive = false;
            this.pendingCandidate = null;
            this.pendingSinceMs = 0;
            this.activeCommand = 'DETENER';
            if (prevChannel) {
                this.onLog('warn', '[SEGURIDAD] Canal API/WSS perdido en ENVÍO REAL -> desarmado automático sin cola pendiente.');
            }
        }
        this._emitState();
    }

    setSensorHealthy(healthy, reason = '') {
        const next = Boolean(healthy);
        if (this.sensorHealthy !== next) {
            this.sensorHealthy = next;
            if (!next) {
                this.disarmAndStop(reason || 'Pérdida o invalidez de lecturas del sensor', performanceNowSafe());
                return;
            }
        }
        this._emitState();
    }

    setCalibrated(calibrated) {
        this.calibrated = Boolean(calibrated);
        if (!this.calibrated && this.armed) {
            this.disarmAndStop('Calibración reiniciada', performanceNowSafe());
            return;
        }
        this._emitState();
    }

    setSimulatorActive(active) {
        this.simulatorActive = Boolean(active);
        if (this.simulatorActive && this.mode === 'LIVE') {
            this.mode = 'SIMULATION';
            this.disarmAndStop('Simulador de escritorio restringido a modo local', performanceNowSafe());
            this.onLog('warn', '[SEGURIDAD] El simulador de escritorio solo opera en Modo Local.');
            return;
        }
        this._emitState();
    }

    hasLiveChannel() {
        return this.apiReachable || this.wsConnected;
    }

    setMode(nextMode) {
        const normalized = nextMode === 'LIVE' ? 'LIVE' : 'SIMULATION';
        if (normalized === 'LIVE' && this.simulatorActive) {
            this.onLog('error', '[SEGURIDAD] Bloqueado: el simulador de escritorio no puede habilitar Envío Real.');
            this._emitState();
            return { ok: false, reason: 'Simulador activo: solo modo local permitido' };
        }
        if (normalized === 'LIVE' && !this.hasLiveChannel()) {
            this.onLog('warn', '[SEGURIDAD] No hay conexión WSS ni REST verificada para activar Envío Real.');
            this._emitState();
            return { ok: false, reason: 'Sin conexión WSS ni API REST verificada' };
        }

        if (this.mode !== normalized) {
            const prevMode = this.mode;
            this.mode = normalized;
            // Al cambiar de modo siempre desarma por seguridad y envía STOP si salía de LIVE
            if (prevMode === 'LIVE') {
                this.disarmAndStop('Cambio de modo a Simulación Local', performanceNowSafe());
            } else {
                this.armed = false;
                this.holdActive = false;
                this.pendingCandidate = null;
                this.activeCommand = 'DETENER';
                this._emitState();
            }
            this.onLog('info', `[MODO] Cambiado a ${normalized === 'LIVE' ? 'ENVÍO REAL (AWS)' : 'SIMULACIÓN LOCAL'} (desarmado por seguridad).`);
        }
        return { ok: true };
    }

    /**
     * Habilitación mantenida (Deadman switch): exige sensor sano, calibrado y posición neutral al iniciar.
     */
    setHoldActive(held, { isNeutral = false, nowMs = performanceNowSafe() } = {}) {
        const nextHeld = Boolean(held);
        if (!nextHeld) {
            this.holdActive = false;
            if (this.armed || this.activeCommand !== 'DETENER') {
                this.disarmAndStop('Botón de habilitación mantenida liberado', nowMs);
            } else {
                this._emitState();
            }
            return { armed: false, reason: 'Habilitación liberada' };
        }

        if (!this.sensorHealthy) {
            this.holdActive = false;
            this.onLog('warn', '[SEGURIDAD] No se puede armar: sensores inactivos o con datos atrasados.');
            this._emitState();
            return { armed: false, reason: 'Sensores no saludables' };
        }
        if (!this.calibrated) {
            this.holdActive = false;
            this.onLog('warn', '[SEGURIDAD] Calibre la postura neutral antes de armar.');
            this._emitState();
            return { armed: false, reason: 'Falta calibrar posición neutral' };
        }
        if (!isNeutral) {
            this.holdActive = false;
            this.onLog('warn', '[SEGURIDAD] Coloque el teléfono en posición NEUTRAL antes de armar.');
            this._emitState();
            return { armed: false, reason: 'Requiere postura neutral para armar' };
        }
        if (this.mode === 'LIVE' && (this.simulatorActive || !this.hasLiveChannel())) {
            this.holdActive = false;
            this.onLog('error', '[SEGURIDAD] Canal real no disponible o simulador activo.');
            this._emitState();
            return { armed: false, reason: 'Canal real no disponible' };
        }

        this.holdActive = true;
        this.armed = true;
        this.needsNeutralAfterShake = false;
        this.pendingCandidate = null;
        this.pendingSinceMs = nowMs;
        this.onLog('info', `[ARMADO] Habilitación mantenida activa en ${this.mode}.`);
        this._emitState();
        return { armed: true, reason: 'Armado en neutral' };
    }

    /**
     * Botón DETENER prioritario. Tiene precedencia sobre cualquier inclinación o sacudida.
     */
    triggerEmergencyStop(reason = 'DETENER prioritario accionado', nowMs = performanceNowSafe(), { disarm = false } = {}) {
        this.pendingCandidate = null;
        this.pendingSinceMs = nowMs;
        this.shakePulseUntilMs = 0;
        if (disarm) {
            this.armed = false;
            this.holdActive = false;
        }
        this.lastGesture = 'STOP_PRIORITARIO';
        const dispatched = this._emitCommand('DETENER', 'STOP_PRIORITARIO', reason, nowMs, { forceIfLive: true });
        this._emitState();
        return dispatched;
    }

    disarmAndStop(reason = 'Desarmado seguro', nowMs = performanceNowSafe()) {
        const wasLiveAndActive = this.mode === 'LIVE' && (this.activeCommand !== 'DETENER' || this.armed);
        this.armed = false;
        this.holdActive = false;
        this.pendingCandidate = null;
        this.shakePulseUntilMs = 0;
        this.needsNeutralAfterShake = false;
        if (wasLiveAndActive || this.activeCommand !== 'DETENER') {
            this._emitCommand('DETENER', 'SEGURIDAD_STOP', reason, nowMs, { forceIfLive: wasLiveAndActive });
        } else {
            this.activeCommand = 'DETENER';
        }
        this.onLog('warn', `[SEGURIDAD] ${reason}.`);
        this._emitState();
    }

    /**
     * Procesa simultáneamente las salidas de OrientationEngine y ShakeEngine en orden estricto de prioridad:
     * 1) Seguridad / Desarmado / Hold liberado
     * 2) Fin de pulso de sacudida y bloqueo neutral obligatorio tras sacudida
     * 3) Sacudida vertical (suspende orientación)
     * 4) Neutral / Conflicto de ejes -> DETENER inmediato (sin retardo de estabilidad)
     * 5) Movimiento continuo (AVANZAR/RETROCEDER/GIRAR/CABINA) tras stabilityMs
     */
    processSensors({ orientationEval, shakeEval }, nowMs = performanceNowSafe()) {
        if (!orientationEval || !orientationEval.valid || !orientationEval.calibrated) {
            this.lastGesture = orientationEval ? orientationEval.gesture : 'SIN_DATOS';
            if (this.armed) {
                this.disarmAndStop('Lectura inválida o pérdida de calibración', nowMs);
            } else {
                this._emitState();
            }
            return;
        }

        this.lastGesture = orientationEval.gesture;

        if (!this.armed || !this.holdActive) {
            this.pendingCandidate = null;
            if (this.activeCommand !== 'DETENER') {
                this._emitCommand('DETENER', orientationEval.gesture, 'Desarmado', nowMs);
            }
            this._emitState();
            return;
        }

        // Si hubo una sacudida reciente dentro del pulso simulado (500 ms), espera que concluya
        if (this.shakePulseUntilMs > 0) {
            if (nowMs < this.shakePulseUntilMs) {
                this._emitState();
                return;
            }
            // Terminó el pulso de pala -> DETENER y exigir neutral antes de rearmar orientación
            this.shakePulseUntilMs = 0;
            this._emitCommand('DETENER', 'FIN_PULSO_PALA', 'Fin de pulso de sacudida', nowMs);
        }

        // Mientras ShakeEngine esté reconociendo pico o en bloqueo, suspende la orientación
        if (shakeEval && shakeEval.suspendedOrientation) {
            this.pendingCandidate = null;
            if (shakeEval.triggered && shakeEval.targetCommand) {
                this.lastGesture = shakeEval.gesture;
                this.needsNeutralAfterShake = true;
                this.shakePulseUntilMs = nowMs + this.shakePulseMs;
                this._emitCommand(
                    shakeEval.targetCommand,
                    shakeEval.gesture,
                    shakeEval.reason || 'Sacudida vertical validada',
                    nowMs,
                    { forceDispatch: true }
                );
                this._emitState();
                return;
            }
            // Si estaba moviendo orugas/cabina antes de iniciar sacudida, detiene por seguridad
            if (this.activeCommand !== 'DETENER') {
                this._emitCommand('DETENER', 'SUSPENSION_ORIENTACION', 'Orientación suspendida durante sacudida', nowMs);
            }
            this._emitState();
            return;
        }

        // Tras una sacudida, exige pasar por zona NEUTRAL antes de aceptar inclinación/rotación
        if (this.needsNeutralAfterShake) {
            if (orientationEval.isNeutral) {
                this.needsNeutralAfterShake = false;
                this.onLog('info', '[SEGURIDAD] Neutral verificado tras sacudida; orientación habilitada.');
            } else {
                this.pendingCandidate = null;
                if (this.activeCommand !== 'DETENER') {
                    this._emitCommand('DETENER', 'ESPERANDO_NEUTRAL', 'Exige postura neutral tras sacudida', nowMs);
                }
                this._emitState();
                return;
            }
        }

        // Conflicto de ejes o postura neutral -> DETENER inmediato (sin esperar stabilityMs)
        if (orientationEval.conflict || orientationEval.isNeutral || orientationEval.targetCommand === 'DETENER') {
            this.pendingCandidate = null;
            if (this.activeCommand !== 'DETENER') {
                this._emitCommand(
                    'DETENER',
                    orientationEval.gesture,
                    orientationEval.conflict ? 'Conflicto de ejes' : 'Retorno a neutral / transición',
                    nowMs
                );
            }
            this._emitState();
            return;
        }

        // Movimiento continuo candidato: aplica ventana de estabilidad (250 ms inicial)
        const candidate = orientationEval.targetCommand;
        if (candidate === this.activeCommand) {
            this.pendingCandidate = null;
            this._emitState();
            return;
        }

        if (this.pendingCandidate !== candidate) {
            this.pendingCandidate = candidate;
            this.pendingSinceMs = nowMs;
            this._emitState();
            return;
        }

        if (nowMs - this.pendingSinceMs >= this.stabilityMs) {
            const dispatched = this._emitCommand(candidate, orientationEval.gesture, orientationEval.reason || 'Gesto estable', nowMs);
            if (dispatched) {
                this.pendingCandidate = null;
            }
        }

        this._emitState();
    }

    /**
     * Dispara comandos auxiliares del catálogo real (LUZ, SONIDO, VELOCIDAD, DEMO_AUTO) desde botones accesibles.
     */
    triggerAuxCommand(cmdName, nowMs = performanceNowSafe()) {
        const norm = normalizeCmdName(cmdName);
        if (!this.catalog[norm]) {
            this.onLog('error', `[CATÁLOGO] El comando ${norm} no está disponible en el catálogo activo.`);
            return { ok: false, reason: 'Comando ausente en catálogo' };
        }
        if (norm === 'DETENER') {
            return this.triggerEmergencyStop('DETENER manual', nowMs);
        }
        if (!this.armed) {
            this.onLog('warn', `[SEGURIDAD] Mantenga habilitación armada para ejecutar ${norm}.`);
            return { ok: false, reason: 'Sistema desarmado' };
        }

        const dispatched = this._emitCommand(norm, `BOTON_${norm}`, 'Accionamiento manual de mecanismo', nowMs, {
            forceDispatch: true,
        });
        this._emitState();
        return { ok: Boolean(dispatched), dispatched };
    }

    _emitCommand(canonicalName, gestureLabel, reason, nowMs, { forceIfLive = false, forceDispatch = false } = {}) {
        const entry = this.catalog[canonicalName];
        if (!entry) {
            this.onLog('error', `[CATÁLOGO] Comando no resuelto: ${canonicalName}`);
            return null;
        }

        const isSameCmd = this.activeCommand === canonicalName;
        const isStopCmd = canonicalName === 'DETENER';
        const tooSoon = nowMs - this.lastDispatchTimeMs < this.minDispatchIntervalMs;

        if (!forceDispatch && !forceIfLive) {
            if (isSameCmd) {
                return null;
            }
            // DETENER nunca se retrasa por ventana mínima; otros comandos esperan sin corromper activeCommand
            if (tooSoon && !isStopCmd) {
                return null;
            }
        }
        if (forceIfLive && this.mode !== 'LIVE' && isSameCmd) {
            return null;
        }

        this.activeCommand = canonicalName;
        this.lastDispatchCmd = canonicalName;
        this.lastDispatchTimeMs = nowMs;

        const payload = {
            mode: this.mode,
            canonicalName,
            id_comando: entry.id_comando,
            codigo: entry.codigo,
            nombre: entry.nombre,
            origen: `IMU_${gestureLabel}`.slice(0, 30),
            gesture: gestureLabel,
            reason,
            nowMs,
        };

        this.onDispatch(payload);
        return payload;
    }

    getState() {
        return {
            mode: this.mode,
            armed: this.armed,
            holdActive: this.holdActive,
            sensorHealthy: this.sensorHealthy,
            calibrated: this.calibrated,
            simulatorActive: this.simulatorActive,
            apiReachable: this.apiReachable,
            wsConnected: this.wsConnected,
            activeCommand: this.activeCommand,
            lastGesture: this.lastGesture,
            needsNeutralAfterShake: this.needsNeutralAfterShake,
            catalogCount: Object.keys(this.catalog).length,
            catalog: { ...this.catalog },
        };
    }

    _emitState() {
        this.onStateChange(this.getState());
    }
}

function performanceNowSafe() {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
        return performance.now();
    }
    return Date.now();
}
