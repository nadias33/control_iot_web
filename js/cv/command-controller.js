/**
 * Controlador determinista de comandos seguros (puro, sin dependencias de DOM ni Fetch directo).
 * Orquesta modo simulación local por defecto, armado explícito, confirmación temporal (250 ms),
 * detención por pérdida/ambigüedad (200 ms), prioridad STOP y bloqueo de envíos por fotograma.
 */

export const CANONICAL_CMD_ALIASES = {
  AVANZAR: ['AVANZAR', 'ADELANTE', 'FORWARD'],
  RETROCEDER: ['RETROCEDER', 'ATRAS', 'BACKWARD'],
  GIRAR_IZQUIERDA: ['GIRAR_IZQUIERDA', 'GIRAR_IZQ', 'TRACK_LEFT'],
  GIRAR_DERECHA: ['GIRAR_DERECHA', 'GIRAR_DER', 'TRACK_RIGHT'],
  SUBIR_GARRA: ['SUBIR_GARRA', 'UNINSTALL', 'DESCARGAR', 'SUBIR_BRAZO', 'DESENGANCHE'],
  BAJAR_GARRA: ['BAJAR_GARRA', 'DIG', 'CAVAR', 'BAJAR_BRAZO', 'EXCAVAR'],
  LUZ: ['LUZ', 'LUCES', 'LIGHT', 'LUCES_SONIDO'],
  SONIDO: ['SONIDO', 'MUSICA', 'MUSIC', 'BOCINA', 'CLAXON'],
  DETENER: ['DETENER', 'STOP', 'PARAR'],
  CABINA_IZQUIERDA: ['CABINA_IZQUIERDA', 'CABINA_IZQ', 'GIRAR_CABINA_IZQ', 'GIRAR_CABINA_IZQUIERDA', 'TURNTABLE_LEFT'],
  CABINA_DERECHA: ['CABINA_DERECHA', 'CABINA_DER', 'GIRAR_CABINA_DER', 'GIRAR_CABINA_DERECHA', 'TURNTABLE_RIGHT'],
  VELOCIDAD: ['VELOCIDAD', 'SPEED'],
  DEMO_AUTO: ['DEMO_AUTO', 'ONE_KEY_DEMO', 'DEMO', 'AUTODEMO']
};

export function normalizeCmdName(name) {
  return String(name || '').trim().toUpperCase().replace(/[\s-]+/g, '_');
}

export function buildCatalogMap(commandsList = []) {
  const map = new Map();
  const activos = (Array.isArray(commandsList) ? commandsList : []).filter(
    c => c && (c.activo === undefined || Boolean(c.activo))
  );

  Object.entries(CANONICAL_CMD_ALIASES).forEach(([key, aliases]) => {
    const match = activos.find(c => aliases.includes(normalizeCmdName(c.nombre)));
    if (match) {
      map.set(key, {
        key,
        id_comando: Number(match.id_comando),
        codigo: Number(match.codigo),
        nombre: match.nombre
      });
    }
  });
  return map;
}

export class CvCommandController {
  constructor(options = {}) {
    this.confirmMs = Number(options.confirmMs ?? 250);
    this.lossStopMs = Number(options.lossStopMs ?? 200);
    this.onDispatch = options.onDispatch || null;
    this.onStateChange = options.onStateChange || null;
    this.onLog = options.onLog || null;

    this.mode = 'SIMULATION'; // 'SIMULATION' | 'LIVE'
    this.armed = false;
    this.apiOk = false;
    this.wsConnected = false;

    this.catalogMap = new Map();
    this.activeCommandKey = null;
    this.pendingCommandKey = null;
    this.pendingSinceMs = null;
    this.lostSinceMs = null;
    this.lastEventReason = 'INICIAL_DESARMADO';
    this.dispatchSeq = 0;
  }

  getState() {
    return {
      mode: this.mode,
      armed: this.armed,
      apiOk: this.apiOk,
      wsConnected: this.wsConnected,
      catalogReady: this.catalogMap.size > 0,
      activeCommandKey: this.activeCommandKey,
      pendingCommandKey: this.pendingCommandKey,
      lastEventReason: this.lastEventReason,
      confirmMs: this.confirmMs,
      lossStopMs: this.lossStopMs
    };
  }

  #emitState() {
    if (typeof this.onStateChange === 'function') {
      this.onStateChange(this.getState());
    }
  }

  #log(msg) {
    if (typeof this.onLog === 'function') {
      this.onLog(msg);
    }
  }

  updateTimings({ confirmMs, lossStopMs } = {}) {
    if (confirmMs !== undefined) {
      this.confirmMs = Math.max(80, Math.min(1200, Number(confirmMs) || 250));
    }
    if (lossStopMs !== undefined) {
      this.lossStopMs = Math.max(80, Math.min(1200, Number(lossStopMs) || 200));
    }
    this.#emitState();
  }

  setCatalog(commandsList = []) {
    this.catalogMap = buildCatalogMap(commandsList);
    this.#emitState();
    return this.catalogMap.size;
  }

  setConnectivity({ apiOk, wsConnected } = {}) {
    const nextApi = apiOk !== undefined ? Boolean(apiOk) : this.apiOk;
    const nextWs = wsConnected !== undefined ? Boolean(wsConnected) : this.wsConnected;
    this.apiOk = nextApi;
    this.wsConnected = nextWs;

    if (this.mode === 'LIVE' && (!this.apiOk || !this.wsConnected)) {
      this.disarmAndStop('PERDIDA_CONEXION_API_WSS');
      return;
    }
    this.#emitState();
  }

  setMode(targetMode) {
    const next = String(targetMode || '').toUpperCase() === 'LIVE' ? 'LIVE' : 'SIMULATION';
    if (next === 'LIVE') {
      if (!this.apiOk || !this.wsConnected) {
        const reason = 'No se puede activar envío real mientras API o WSS no estén disponibles.';
        this.#log(`[SEGURIDAD] ${reason}`);
        this.#emitState();
        return { ok: false, reason };
      }
      if (!this.catalogMap.has('DETENER') && this.catalogMap.size === 0) {
        const reason = 'Catálogo de comandos aún no verificado desde la API.';
        this.#log(`[SEGURIDAD] ${reason}`);
        this.#emitState();
        return { ok: false, reason };
      }
    }

    if (this.mode === 'LIVE' && next === 'SIMULATION') {
      // Si había un movimiento real activo, solicita DETENER antes de pasar a simulación
      if (this.activeCommandKey && this.activeCommandKey !== 'DETENER') {
        this.#dispatch('DETENER', 'CAMBIO_A_SIMULACION', { isStop: true, forceLiveIfAvailable: true });
      }
      this.armed = false;
    }

    this.mode = next;
    this.pendingCommandKey = null;
    this.pendingSinceMs = null;
    this.lostSinceMs = null;
    this.lastEventReason = `MODO_${this.mode}`;
    this.#log(`[MODO] Cambiado a ${this.mode === 'LIVE' ? 'ENVÍO REAL (desarmado)' : 'SIMULACIÓN LOCAL'}`);
    this.#emitState();
    return { ok: true };
  }

  setArmed(shouldArm) {
    const arm = Boolean(shouldArm);
    if (arm && this.mode === 'LIVE' && (!this.apiOk || !this.wsConnected)) {
      const reason = 'Bloqueado: API o WSS no disponibles para armar envío real.';
      this.#log(`[SEGURIDAD] ${reason}`);
      this.#emitState();
      return { ok: false, reason };
    }

    if (!arm && this.armed) {
      this.disarmAndStop('DESARMADO_MANUAL');
      return { ok: true };
    }

    this.armed = arm;
    this.pendingCommandKey = null;
    this.pendingSinceMs = null;
    this.lostSinceMs = null;
    this.lastEventReason = arm ? 'ARMADO' : 'DESARMADO';
    this.#log(`[CONTROL] ${arm ? 'ARMADO' : 'DESARMADO'} en modo ${this.mode}.`);
    this.#emitState();
    return { ok: true };
  }

  /**
   * Evalúa un frame de gestos aplicando confirmación temporal, pérdida segura y no-repetición.
   */
  processFrame(evalResult, nowMs = Date.now()) {
    if (!evalResult) return null;

    // 1. Prioridad inmediata: ambos puños, puño STOP o conflicto entre dos manos
    if (evalResult.emergencyStop || evalResult.conflict) {
      this.pendingCommandKey = null;
      this.pendingSinceMs = null;
      this.lostSinceMs = null;
      if (this.activeCommandKey !== 'DETENER') {
        return this.#dispatch('DETENER', evalResult.reason || 'STOP_PRIORITARIO', { isStop: true });
      }
      return null;
    }

    // 2. Pérdida de manos o postura ambigua durante >= lossStopMs -> DETENER
    if (evalResult.noHands || evalResult.ambiguous) {
      this.pendingCommandKey = null;
      this.pendingSinceMs = null;
      if (this.lostSinceMs === null) {
        this.lostSinceMs = nowMs;
      }
      if (nowMs - this.lostSinceMs >= this.lossStopMs) {
        if (this.activeCommandKey && this.activeCommandKey !== 'DETENER') {
          return this.#dispatch(
            'DETENER',
            evalResult.noHands ? 'PERDIDA_SEGUIMIENTO_200MS' : 'GESTO_AMBIGUO_200MS',
            { isStop: true }
          );
        }
      }
      return null;
    }

    // Hay una postura reconocible (NEUTRO o comando válido)
    this.lostSinceMs = null;

    // 3. Postura NEUTRO estable -> si había movimiento activo, detiene al cumplir confirmMs
    if (evalResult.commandKey === 'NEUTRO') {
      if (!this.activeCommandKey || this.activeCommandKey === 'DETENER') {
        this.pendingCommandKey = null;
        this.pendingSinceMs = null;
        return null;
      }
      if (this.pendingCommandKey !== 'DETENER') {
        this.pendingCommandKey = 'DETENER';
        this.pendingSinceMs = nowMs;
        this.#emitState();
        return null;
      }
      if (nowMs - this.pendingSinceMs >= this.confirmMs) {
        this.pendingCommandKey = null;
        this.pendingSinceMs = null;
        return this.#dispatch('DETENER', 'RETORNO_A_NEUTRO', { isStop: true });
      }
      return null;
    }

    const cmdKey = evalResult.commandKey;
    if (!cmdKey) return null;

    // 4. Evitar envíos por fotograma cuando el comando ya está activo
    if (cmdKey === this.activeCommandKey) {
      this.pendingCommandKey = null;
      this.pendingSinceMs = null;
      return null;
    }

    // 5. Esperar estabilidad continua confirmMs antes de confirmar cambio de comando
    if (this.pendingCommandKey !== cmdKey) {
      this.pendingCommandKey = cmdKey;
      this.pendingSinceMs = nowMs;
      this.#emitState();
      return null;
    }

    if (nowMs - this.pendingSinceMs >= this.confirmMs) {
      this.pendingCommandKey = null;
      this.pendingSinceMs = null;
      return this.#dispatch(cmdKey, evalResult.reason || cmdKey, { isStop: cmdKey === 'DETENER' });
    }

    return null;
  }

  triggerEmergencyStop(reason = 'BOTON_DETENER_PRIORITARIO') {
    this.pendingCommandKey = null;
    this.pendingSinceMs = null;
    this.lostSinceMs = null;
    return this.#dispatch('DETENER', reason, { isStop: true, forceDispatch: true });
  }

  /**
   * Desarma inmediatamente ante cierre de cámara, pestaña oculta o caída de red;
   * solicita STOP si hay canal vivo y había un comando real activo (nunca encola comandos para reconexión).
   */
  disarmAndStop(reason = 'DESARME_SEGURO') {
    const hadLiveMotion = this.mode === 'LIVE' && this.activeCommandKey && this.activeCommandKey !== 'DETENER';
    const wasArmed = this.armed;
    this.armed = false;
    this.pendingCommandKey = null;
    this.pendingSinceMs = null;
    this.lostSinceMs = null;
    this.lastEventReason = reason;

    let dispatched = null;
    if (hadLiveMotion && this.apiOk) {
      dispatched = this.#dispatch('DETENER', reason, { isStop: true, forceLiveIfAvailable: true });
    } else if (wasArmed || (this.activeCommandKey && this.activeCommandKey !== 'DETENER')) {
      this.activeCommandKey = 'DETENER';
    }

    this.#log(`[SEGURIDAD] Desarmado seguro (${reason}).`);
    this.#emitState();
    return dispatched;
  }

  #dispatch(commandKey, reason, opts = {}) {
    const isEmergency = Boolean(opts.isStop || commandKey === 'DETENER');
    const resolved = this.catalogMap.get(commandKey) || null;

    const liveRequested = this.mode === 'LIVE' && (this.armed || opts.forceLiveIfAvailable);
    const shouldSendLive = Boolean(
      liveRequested &&
      (this.apiOk || opts.forceDispatch) &&
      (resolved || commandKey === 'DETENER')
    );

    if (this.mode === 'LIVE' && this.armed && !resolved && commandKey !== 'DETENER') {
      this.#log(`[CATALOGO] Comando ${commandKey} rechazado: no habilitado en el catálogo real de la unidad.`);
      this.lastEventReason = `RECHAZADO_CATALOGO_${commandKey}`;
      this.#emitState();
      return { accepted: false, reason: 'CMD_NOT_IN_CATALOG', commandKey };
    }

    // No enviar comandos reales si está desarmado y en simulación (salvo registro simulado si está armado en simulación)
    if (!this.armed && !opts.forceDispatch && !opts.forceLiveIfAvailable) {
      this.activeCommandKey = commandKey;
      this.lastEventReason = `${reason}_DESARMADO`;
      this.#emitState();
      return {
        accepted: true,
        dispatchedMode: 'PREVIEW_DESARMADO',
        commandKey,
        id_comando: resolved?.id_comando ?? null,
        codigo: resolved?.codigo ?? null,
        reason,
        seq: ++this.dispatchSeq
      };
    }

    this.activeCommandKey = commandKey;
    this.lastEventReason = reason;
    const packet = {
      accepted: true,
      dispatchedMode: shouldSendLive ? 'LIVE' : 'SIMULATION',
      commandKey,
      id_comando: resolved?.id_comando ?? null,
      codigo: resolved?.codigo ?? null,
      nombreCatalogo: resolved?.nombre ?? commandKey,
      origen: `CV_${commandKey}`.slice(0, 30),
      reason,
      isEmergency,
      seq: ++this.dispatchSeq,
      timestamp: Date.now()
    };

    if (typeof this.onDispatch === 'function') {
      this.onDispatch(packet);
    }
    this.#emitState();
    return packet;
  }
}
