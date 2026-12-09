import { CONFIG } from '../config.js';
import { api } from '../api/client.js';
import { authStore } from '../api/authStore.js';
import { wsManager } from '../websocket/wsManager.js';
import { CameraManager } from '../cv/camera.js';
import { HandTracker } from '../cv/hand-tracker.js';
import { GestureEngine } from '../cv/gesture-engine.js';
import { CvCommandController } from '../cv/command-controller.js';

/**
 * Vista integrada de Laboratorio CV (MediaPipe Hand Landmarker) en pestaña "Gestos CV".
 * Usa texto seguro (textContent) para todos los datos remotos y mantiene trazabilidad
 * independiente entre Gesto, Solicitud, Aceptación HTTP REST y Evento WSS recibido.
 */
export class CvView {
  constructor({ statusPanel = null, onLog = null, onMotionPreview = null } = {}) {
    this.statusPanel = statusPanel;
    this.onAppLog = onLog;
    this.onMotionPreview = onMotionPreview;

    this.camera = new CameraManager();
    this.tracker = new HandTracker(CONFIG.CV);
    this.engine = new GestureEngine({
      mirrored: CONFIG.CV.MIRROR,
      tiltThresholdDeg: CONFIG.CV.TILT_THRESHOLD_DEG,
      deadzoneDeg: CONFIG.CV.DEADZONE_DEG,
      hysteresisDeg: CONFIG.CV.HYSTERESIS_DEG,
      verticalThreshold: CONFIG.CV.VERTICAL_THRESHOLD,
      verticalHysteresis: CONFIG.CV.VERTICAL_HYSTERESIS,
      pinchThreshold: CONFIG.CV.PINCH_THRESHOLD
    });

    this.controller = new CvCommandController({
      confirmMs: CONFIG.CV.CONFIRM_MS,
      lossStopMs: CONFIG.CV.LOSS_STOP_MS,
      onDispatch: (packet) => this.#handleDispatch(packet),
      onStateChange: (state) => this.#renderControllerState(state),
      onLog: (msg) => this.logCv(msg)
    });

    this.loopHandle = null;
    this.latestHands = [];
    this.lastGestureRenderKey = '';
    this.pendingCorrelation = null;
    this.maxFps = CONFIG.CV.MAX_FPS;
    this.isStartingCamera = false;
    this.calibCapture = { active: false, deadlineMs: 0, samples: [] };

    this.els = {};
  }

  init() {
    this.#cacheElements();
    this.#bindUiEvents();
    this.#bindBackendListeners();
    this.#bindSafetyLifecycle();
    this.#renderControllerState(this.controller.getState());
    this.logCv('Laboratorio CV iniciado en modo SIMULACIÓN LOCAL (desarmado).');
  }

  #cacheElements() {
    const id = (name) => document.getElementById(name);
    this.els = {
      viewRoot: id('viewGestosCV'),
      video: id('cvVideoPreview'),
      canvas: id('cvOverlayCanvas'),
      placeholder: id('cvStagePlaceholder'),
      badgeFps: id('cvBadgeFps'),
      badgeHands: id('cvBadgeHands'),
      badgeMode: id('cvBadgeMode'),

      btnStart: id('btnCvStartCam'),
      btnStop: id('btnCvStopCam'),
      btnCalibrate: id('btnCvCalibrate'),
      btnResetCal: id('btnCvResetCal'),
      btnEmergencyStop: id('btnCvEmergencyStop'),

      btnModeSim: id('btnCvModeSim'),
      btnModeLive: id('btnCvModeLive'),
      chkArmed: id('chkCvArmed'),
      guardAlert: id('cvStatusGuardAlert'),
      calibInfo: id('cvCalibInfo'),

      outGesture: id('cvOutGesture'),
      outHandedness: id('cvOutHandedness'),
      outHeuristic: id('cvOutHeuristic'),
      outRequestedCmd: id('cvOutRequestedCmd'),
      outRequestedMeta: id('cvOutRequestedMeta'),
      outHttpStatus: id('cvOutHttpStatus'),
      outHttpDetail: id('cvOutHttpDetail'),
      outWsEvent: id('cvOutWsEvent'),
      outWsDetail: id('cvOutWsDetail'),

      rngConfirmMs: id('rngCvConfirmMs'),
      valConfirmMs: id('valCvConfirmMs'),
      rngLossStopMs: id('rngCvLossStopMs'),
      valLossStopMs: id('valCvLossStopMs'),
      rngTiltDeg: id('rngCvTiltDeg'),
      valTiltDeg: id('valCvTiltDeg'),
      rngDeadzoneDeg: id('rngCvDeadzoneDeg'),
      valDeadzoneDeg: id('valCvDeadzoneDeg'),
      rngPinch: id('rngCvPinch'),
      valPinch: id('valCvPinch'),
      rngMaxFps: id('rngCvMaxFps'),
      valMaxFps: id('valCvMaxFps'),

      consoleLog: id('cvConsoleLog'),
      btnClearLog: id('btnCvClearLog')
    };
  }

  #bindUiEvents() {
    this.els.btnStart?.addEventListener('click', () => this.startCamera());
    this.els.btnStop?.addEventListener('click', () => this.stopCamera('CIERRE_MANUAL_CAMARA'));

    this.els.btnCalibrate?.addEventListener('click', () => {
      this.#startCalibrationCapture();
    });

    this.els.btnResetCal?.addEventListener('click', () => {
      this.#cancelCalibrationCapture();
      this.engine.resetCalibration();
      this.#hideGuardAlert();
      if (this.els.calibInfo) {
        this.els.calibInfo.textContent = 'Centro neutro: sin calibrar (valores base)';
      }
      this.logCv('[CALIBRACIÓN] Restablecida a valores predeterminados.');
    });

    this.els.btnEmergencyStop?.addEventListener('click', () => {
      this.controller.triggerEmergencyStop('BOTON_DETENER_PRIORITARIO');
      this.logCv('[PRIORITARIO] Botón DETENER activado.');
    });

    this.els.btnModeSim?.addEventListener('click', () => {
      const res = this.controller.setMode('SIMULATION');
      if (res.ok) this.#hideGuardAlert();
    });

    this.els.btnModeLive?.addEventListener('click', async () => {
      if (!this.controller.getState().catalogReady) {
        try {
          const lista = await api.getComandos(CONFIG.VEHICLE_ID);
          if (Array.isArray(lista) && lista.length > 0) {
            this.setCatalog(lista);
          }
        } catch (err) {
          this.#showGuardAlert(`No se pudo cargar catálogo de comandos: ${err?.message || err}`, 'danger');
          return;
        }
      }
      const res = this.controller.setMode('LIVE');
      if (!res.ok) {
        this.#showGuardAlert(res.reason, 'danger');
      } else {
        this.#hideGuardAlert();
      }
    });

    this.els.chkArmed?.addEventListener('change', (e) => {
      const wantsArm = Boolean(e.target.checked);
      const res = this.controller.setArmed(wantsArm);
      if (!res.ok) {
        e.target.checked = false;
        this.#showGuardAlert(res.reason, 'danger');
      } else {
        this.#hideGuardAlert();
        if (!wantsArm) {
          this.onMotionPreview?.({ comando: 'DETENER', codigo: 9, origen: 'CV_DESARMADO', isLive: false });
        }
      }
    });

    this.els.btnClearLog?.addEventListener('click', () => {
      if (!this.els.consoleLog) return;
      this.els.consoleLog.replaceChildren();
      this.logCv('Consola CV limpiada.');
    });

    this.#bindSliders();
  }

  #bindSliders() {
    const bindRange = (inputEl, labelEl, formatter, handler) => {
      if (!inputEl) return;
      if (labelEl) labelEl.textContent = formatter(inputEl.value);
      inputEl.addEventListener('input', () => {
        if (labelEl) labelEl.textContent = formatter(inputEl.value);
        handler(Number(inputEl.value));
      });
    };

    bindRange(this.els.rngConfirmMs, this.els.valConfirmMs, v => `${v} ms`, (v) => {
      this.controller.updateTimings({ confirmMs: v });
    });
    bindRange(this.els.rngLossStopMs, this.els.valLossStopMs, v => `${v} ms`, (v) => {
      this.controller.updateTimings({ lossStopMs: v });
    });
    bindRange(this.els.rngTiltDeg, this.els.valTiltDeg, v => `${v}°`, (v) => {
      this.engine.updateOptions({ tiltThresholdDeg: v });
    });
    bindRange(this.els.rngDeadzoneDeg, this.els.valDeadzoneDeg, v => `${v}°`, (v) => {
      this.engine.updateOptions({ deadzoneDeg: v });
    });
    bindRange(this.els.rngPinch, this.els.valPinch, v => `${Number(v).toFixed(2)}`, (v) => {
      this.engine.updateOptions({ pinchThreshold: v });
    });
    bindRange(this.els.rngMaxFps, this.els.valMaxFps, v => `${v} FPS`, (v) => {
      this.maxFps = v;
      if (this.loopHandle?.setMaxFps) {
        this.loopHandle.setMaxFps(v);
      }
    });
  }

  #bindBackendListeners() {
    if (this.statusPanel?.onHealthChange) {
      this.statusPanel.onHealthChange((st) => {
        this.controller.setConnectivity({
          apiOk: Boolean(st.apiOk),
          wsConnected: st.wsStatus === 'ONLINE'
        });
      });
    } else {
      wsManager.onStatusChange((status) => {
        this.controller.setConnectivity({ wsConnected: status === 'ONLINE' });
      });
    }

    const handleWsEvent = (eventType, payload) => {
      // Filtrar estrictamente por el vehículo activo
      const eventVeh = payload?.id_vehiculo ?? payload?.datos?.id_vehiculo;
      if (eventVeh !== undefined && Number(eventVeh) !== Number(CONFIG.VEHICLE_ID)) {
        return;
      }

      const timeStr = this.#formatNow();
      if (eventType === 'ESTADO_INICIAL') {
        const cmd = payload?.datos?.comando || 'REPOSO';
        this.#renderWsCard(`${eventType}: ${cmd}`, `Vehículo #${CONFIG.VEHICLE_ID} · ${timeStr} (estado inicial en RDS, no movimiento físico)`);
        return;
      }

      if (eventType === 'MOVIMIENTO_INDIVIDUAL') {
        const cmd = payload?.comando || 'DESCONOCIDO';
        const cod = payload?.codigo ?? payload?.id_comando ?? '--';
        const origen = payload?.origen || 'EXT';
        let corrMsg = '';
        if (this.pendingCorrelation && (this.pendingCorrelation.nombreCatalogo === cmd || Number(this.pendingCorrelation.codigo) === Number(cod))) {
          const rtt = Math.max(0, Date.now() - this.pendingCorrelation.sentAtMs);
          corrMsg = ` · Correlación req #${this.pendingCorrelation.seq} (${rtt} ms)`;
          this.pendingCorrelation = null;
        }
        this.#renderWsCard(
          `${cmd} (Cód: ${cod})`,
          `Evento WSS recibido [${origen}] · ${timeStr}${corrMsg}. Solo acredita difusión en servidor (no movimiento físico).`
        );
        this.logCv(`[WSS RX] ${cmd} (Cód ${cod}) [${origen}]${corrMsg}`);
        return;
      }

      if (eventType === 'ERROR_COMANDO' || eventType === 'ERROR_RDS') {
        const detalle = payload?.detalle || 'Error reportado por servidor';
        this.#renderWsCard(`${eventType}`, `${detalle} · ${timeStr}`);
        this.logCv(`[${eventType}] ${detalle}`);
      }
    };

    wsManager.on('ESTADO_INICIAL', (p) => handleWsEvent('ESTADO_INICIAL', p));
    wsManager.on('MOVIMIENTO_INDIVIDUAL', (p) => handleWsEvent('MOVIMIENTO_INDIVIDUAL', p));
    wsManager.on('ERROR_COMANDO', (p) => handleWsEvent('ERROR_COMANDO', p));
    wsManager.on('ERROR_RDS', (p) => handleWsEvent('ERROR_RDS', p));

    wsManager.on('WSS_RECONNECTING', (info) => {
      this.logCv(`[WSS] Reconectando intento ${info.attempt}/${info.maxAttempts} en ${info.delayMs} ms (sin reproducir comandos previos)...`);
    });
    wsManager.on('WSS_RECONNECT_EXHAUSTED', (info) => {
      this.logCv(`[WSS] Límite de ${info.attempts} reintentos alcanzado. Usa el indicador o recarga tras verificar servidor.`);
    });
  }

  #bindSafetyLifecycle() {
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.stopCamera('PAGINA_OCULTA');
      }
    });

    window.addEventListener('beforeunload', () => {
      this.controller.disarmAndStop('CIERRE_PAGINA');
      this.tracker.dispose();
      this.camera.stop();
    });

    window.addEventListener('keydown', (e) => {
      if (!this.els.viewRoot || this.els.viewRoot.classList.contains('d-none')) return;
      const tag = (e.target?.tagName || '').toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'Escape' || e.code === 'Space') {
        e.preventDefault();
        this.controller.triggerEmergencyStop('ATAJO_TECLADO_STOP');
        this.logCv(`[TECLADO] Parada prioritaria (${e.code}).`);
      }
    });
  }

  setCatalog(commandsList = []) {
    const count = this.controller.setCatalog(commandsList);
    this.logCv(`[CATÁLOGO] ${count} comandos validados para unidad #${CONFIG.VEHICLE_ID}.`);
  }

  onVehicleChanged(vehicleId) {
    this.controller.disarmAndStop(`CAMBIO_VEHICULO_${vehicleId}`);
    this.pendingCorrelation = null;
    this.#renderHttpCard('Sin solicitudes enviadas', `Canal cambiado a vehículo #${vehicleId}`);
    this.#renderWsCard('Esperando eventos WSS...', `Vehículo #${vehicleId}`);
  }

  onEnterTab() {
    const support = CameraManager.checkSupport();
    if (!support.ok) {
      this.#showGuardAlert(support.reason, 'warning');
    } else {
      this.#hideGuardAlert();
    }
  }

  onLeaveTab() {
    if (this.camera.isActive() || this.controller.getState().armed) {
      this.stopCamera('CAMBIO_DE_PESTANA');
    }
  }

  async startCamera() {
    if (this.isStartingCamera) return;
    this.isStartingCamera = true;
    if (this.els.btnStart) this.els.btnStart.disabled = true;

    try {
      this.#hideGuardAlert();
      this.logCv('[CÁMARA] Solicitando permiso explícito local (sin grabación ni envío de video)...');
      const dims = await this.camera.start(this.els.video, this.els.canvas);
      this.els.placeholder?.classList.add('d-none');

      if (!this.tracker.isInitialized()) {
        this.logCv(`[CV] Cargando MediaPipe Hand Landmarker v${CONFIG.CV.MEDIAPIPE_VERSION}...`);
        const info = await this.tracker.init();
        this.logCv(`[CV OK] Modelo listo (delegate: ${info.delegate}, numHands: ${CONFIG.CV.NUM_HANDS}).`);
      }

      this.loopHandle = this.tracker.startLoop(
        this.els.video,
        this.els.canvas,
        (frameData) => this.#onTrackingFrame(frameData),
        {
          maxFps: this.maxFps,
          mirror: CONFIG.CV.MIRROR,
          onError: (err) => this.logCv(`[CV ERROR] ${err?.message || err}`)
        }
      );

      if (this.els.btnStop) this.els.btnStop.disabled = false;
      if (this.els.btnCalibrate) this.els.btnCalibrate.disabled = false;
      this.logCv(`[CÁMARA OK] Activa (${dims.width}x${dims.height} local).`);
    } catch (err) {
      const msg = err?.message || 'No se pudo iniciar la cámara.';
      this.#showGuardAlert(msg, 'danger');
      this.logCv(`[CÁMARA ERROR] ${msg}`);
      this.stopCamera('ERROR_INICIO_CAMARA');
    } finally {
      this.isStartingCamera = false;
      if (this.els.btnStart) {
        this.els.btnStart.disabled = this.camera.isActive();
      }
    }
  }

  stopCamera(reason = 'CIERRE_CAMARA') {
    this.#cancelCalibrationCapture();
    this.controller.disarmAndStop(reason);
    this.onMotionPreview?.({ comando: 'DETENER', codigo: 9, origen: 'CV_CAMARA_OFF', isLive: false });
    this.tracker.stopLoop();
    this.camera.stop();
    this.loopHandle = null;
    this.latestHands = [];
    this.lastGestureRenderKey = '';

    this.els.placeholder?.classList.remove('d-none');
    if (this.els.btnStart) this.els.btnStart.disabled = false;
    if (this.els.btnStop) this.els.btnStop.disabled = true;
    if (this.els.btnCalibrate) this.els.btnCalibrate.disabled = true;
    if (this.els.badgeFps) this.els.badgeFps.textContent = '0 FPS';
    if (this.els.badgeHands) this.els.badgeHands.textContent = '0 manos';

    this.#renderGestureCard({
      gestureLabel: 'CÁMARA_DETENIDA',
      leftSummary: null,
      rightSummary: null,
      heuristicScore: 0
    });
  }

  #startCalibrationCapture() {
    if (!this.camera.isActive()) {
      this.#showGuardAlert('Inicia la cámara antes de calibrar.', 'warning');
      return;
    }
    this.calibCapture = {
      active: true,
      deadlineMs: performance.now() + 5000,
      samples: []
    };
    this.#showGuardAlert('Mantén tu mano izquierda abierta frente a la cámara (capturando centro neutro...)', 'info');
    this.logCv('[CALIBRACIÓN] Esperando mano izquierda abierta para promediar 5 muestras...');
  }

  #cancelCalibrationCapture() {
    this.calibCapture = { active: false, deadlineMs: 0, samples: [] };
  }

  #onTrackingFrame({ hands, fps }) {
    this.latestHands = hands;
    if (this.els.badgeFps) this.els.badgeFps.textContent = `${fps} FPS`;
    if (this.els.badgeHands) this.els.badgeHands.textContent = `${hands.length} mano${hands.length === 1 ? '' : 's'}`;

    const evalResult = this.engine.evaluate(hands);

    if (this.calibCapture.active) {
      if (performance.now() > this.calibCapture.deadlineMs) {
        this.#cancelCalibrationCapture();
        const timeoutMsg = 'Tiempo agotado: coloca tu mano izquierda abierta y pulsa Calibrar de nuevo.';
        this.#showGuardAlert(timeoutMsg, 'warning');
        this.logCv(`[CALIBRACIÓN] ${timeoutMsg}`);
      } else {
        const leftHand = hands.find(h => h && h.side === 'LEFT' && Array.isArray(h.landmarks) && h.landmarks.length >= 21);
        if (leftHand && evalResult.leftSummary && !evalResult.leftSummary.isFist) {
          const centerY = (leftHand.landmarks[0].y + leftHand.landmarks[9].y) / 2;
          this.calibCapture.samples.push({
            tiltDeg: evalResult.leftSummary.metrics.tiltDeg,
            centerY
          });
          if (this.calibCapture.samples.length >= 5) {
            const samplesToApply = this.calibCapture.samples;
            this.#cancelCalibrationCapture();
            const calRes = this.engine.calibrateFromSamples(samplesToApply);
            if (calRes.ok) {
              this.#showGuardAlert('¡Calibración completada! Mantén esa postura como NEUTRO.', 'success');
              if (this.els.calibInfo) {
                this.els.calibInfo.textContent = `Calibrado (${calRes.samplesUsed} muestras): inclinación=${calRes.calibration.centerTiltDeg}°, Y=${calRes.calibration.centerY}`;
              }
              this.logCv(`[CALIBRACIÓN OK] ${calRes.samplesUsed} muestras -> inclinación=${calRes.calibration.centerTiltDeg}°, Y=${calRes.calibration.centerY}`);
            }
          }
        }
      }
    }

    this.#renderGestureCard(evalResult);
    const frameRes = this.controller.processFrame(evalResult, performance.now());
    // En Simulación Local, refleja de inmediato gestos confirmados en la excavadora 3D incluso antes de armar
    if (frameRes && frameRes.dispatchedMode === 'PREVIEW_DESARMADO' && this.controller.getState().mode === 'SIMULATION') {
      this.onMotionPreview?.({
        comando: frameRes.commandKey,
        codigo: frameRes.codigo,
        origen: 'CV_PRACTICA',
        durationMs: 12000,
        isLive: false
      });
    }
  }

  async #handleDispatch(packet) {
    this.onMotionPreview?.({
      comando: packet.nombreCatalogo || packet.commandKey,
      codigo: packet.codigo,
      origen: packet.origen || 'CV_MANOS',
      durationMs: 12000,
      isLive: packet.dispatchedMode === 'LIVE'
    });

    const cmdTxt = `${packet.nombreCatalogo}${packet.id_comando !== null ? ` (#${packet.id_comando})` : ''}`;
    if (this.els.outRequestedCmd) {
      this.els.outRequestedCmd.textContent = cmdTxt;
    }
    if (this.els.outRequestedMeta) {
      this.els.outRequestedMeta.textContent = `Req #${packet.seq} · ${packet.dispatchedMode} · ${packet.reason}`;
    }

    if (packet.dispatchedMode !== 'LIVE') {
      this.#renderHttpCard(
        'SIMULADO LOCAL (sin envío HTTP)',
        `${packet.nombreCatalogo} · Origen ${packet.origen} (${packet.reason})`
      );
      this.logCv(`[SIM] Req #${packet.seq}: ${packet.nombreCatalogo} (${packet.reason})`);
      return;
    }

    if (packet.id_comando === null || packet.id_comando === undefined) {
      this.#renderHttpCard('RECHAZADO (catálogo local)', `Comando ${packet.commandKey} sin id_comando en RDS`);
      this.controller.disarmAndStop('CMD_SIN_ID_CATALOGO');
      return;
    }

    this.#renderHttpCard('ENVIANDO HTTP POST...', `POST /movimiento id_comando=${packet.id_comando}`);
    this.pendingCorrelation = {
      seq: packet.seq,
      codigo: packet.codigo,
      nombreCatalogo: packet.nombreCatalogo,
      sentAtMs: Date.now()
    };

    try {
      const resp = (authStore.getGuestToken() && !authStore.getToken())
        ? await api.postInvitadoMovimiento(packet.id_comando, packet.origen)
        : await api.postMovimiento(packet.id_comando, packet.origen);

      const acceptedName = resp?.evento?.comando || packet.nombreCatalogo;
      const timeStr = this.#formatNow();
      this.#renderHttpCard(
        `HTTP 200 OK · ${acceptedName}`,
        `Req #${packet.seq} aceptado por API AWS · ${timeStr}`
      );
      this.logCv(`[HTTP OK] Req #${packet.seq}: ${acceptedName} aceptado por API`);
    } catch (err) {
      this.pendingCorrelation = null;
      const errMsg = err?.message || 'Error en petición REST';
      this.#renderHttpCard(`ERROR HTTP · ${packet.nombreCatalogo}`, errMsg);
      this.logCv(`[HTTP ERROR] Req #${packet.seq}: ${errMsg}`);
      this.#showGuardAlert(`Envío desarmado por error HTTP: ${errMsg}`, 'danger');
      this.controller.disarmAndStop('ERROR_HTTP_REST');
    }
  }

  #renderGestureCard(evalResult) {
    const leftLat = evalResult.leftSummary
      ? `Izq ${Math.round((evalResult.leftSummary.handednessScore || 0) * 100)}% (${evalResult.leftSummary.gestureLabel})`
      : 'Izq: --';
    const rightLat = evalResult.rightSummary
      ? `Der ${Math.round((evalResult.rightSummary.handednessScore || 0) * 100)}% (${evalResult.rightSummary.gestureLabel})`
      : 'Der: --';
    const scorePct = Math.round((evalResult.heuristicScore || 0) * 100);
    const key = `${evalResult.gestureLabel}|${leftLat}|${rightLat}|${scorePct}`;
    if (key === this.lastGestureRenderKey) return;
    this.lastGestureRenderKey = key;

    if (this.els.outGesture) {
      this.els.outGesture.textContent = evalResult.commandKey || evalResult.gestureLabel || 'SIN_MANOS';
    }
    if (this.els.outHandedness) {
      this.els.outHandedness.textContent = `${leftLat} | ${rightLat}`;
    }
    if (this.els.outHeuristic) {
      this.els.outHeuristic.textContent = `Score heurístico (geometría, ≠ lateralidad): ${scorePct}% · ${evalResult.reason || evalResult.gestureLabel}`;
    }
  }

  #renderControllerState(state) {
    const isLive = state.mode === 'LIVE';
    if (this.els.badgeMode) {
      this.els.badgeMode.textContent = isLive
        ? (state.armed ? 'ENVÍO REAL ARMADO' : 'ENVÍO REAL (DESARMADO)')
        : (state.armed ? 'SIMULACIÓN ACTIVA' : 'SIMULACIÓN (DESARMADO)');
      this.els.badgeMode.className = isLive
        ? (state.armed ? 'badge bg-danger text-white' : 'badge bg-warning text-dark')
        : (state.armed ? 'badge bg-info text-dark' : 'badge bg-secondary');
    }

    this.els.btnModeSim?.classList.toggle('active', !isLive);
    this.els.btnModeLive?.classList.toggle('active', isLive);
    if (this.els.btnModeLive) {
      this.els.btnModeLive.disabled = !state.apiOk || !state.wsConnected;
      this.els.btnModeLive.title = state.apiOk && state.wsConnected
        ? 'Cambiar a envío real hacia API REST AWS'
        : 'Requiere API y WSS disponibles para habilitar envío real';
    }

    if (this.els.chkArmed) {
      this.els.chkArmed.checked = Boolean(state.armed);
      this.els.chkArmed.disabled = isLive && (!state.apiOk || !state.wsConnected);
    }

    if (this.els.outRequestedMeta && !state.armed) {
      this.els.outRequestedMeta.textContent = `${state.mode} · Desarmado (${state.lastEventReason})`;
    }
  }

  #renderHttpCard(statusText, detailText) {
    if (this.els.outHttpStatus) this.els.outHttpStatus.textContent = statusText;
    if (this.els.outHttpDetail) this.els.outHttpDetail.textContent = detailText;
  }

  #renderWsCard(eventText, detailText) {
    if (this.els.outWsEvent) this.els.outWsEvent.textContent = eventText;
    if (this.els.outWsDetail) this.els.outWsDetail.textContent = detailText;
  }

  #showGuardAlert(message, tone = 'warning') {
    if (!this.els.guardAlert) return;
    this.els.guardAlert.className = `alert alert-${tone} py-1 px-2 mb-2 small`;
    this.els.guardAlert.textContent = message;
  }

  #hideGuardAlert() {
    if (!this.els.guardAlert) return;
    this.els.guardAlert.className = 'alert alert-warning py-1 px-2 mb-2 small d-none';
    this.els.guardAlert.textContent = '';
  }

  #formatNow() {
    const d = new Date();
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    const ss = String(d.getSeconds()).padStart(2, '0');
    const ms = String(d.getMilliseconds()).padStart(3, '0');
    return `${hh}:${mm}:${ss}.${ms}`;
  }

  logCv(message) {
    if (!this.els.consoleLog) return;
    const line = document.createElement('div');
    line.className = 'cv-console-line';

    const ts = document.createElement('span');
    ts.className = 'text-secondary';
    ts.textContent = `[${this.#formatNow()}] `;

    const msgNode = document.createTextNode(String(message));
    line.appendChild(ts);
    line.appendChild(msgNode);
    this.els.consoleLog.appendChild(line);

    const maxLines = CONFIG.CV.MAX_CONSOLE_LINES || 80;
    while (this.els.consoleLog.children.length > maxLines) {
      this.els.consoleLog.removeChild(this.els.consoleLog.firstElementChild);
    }
    this.els.consoleLog.scrollTop = this.els.consoleLog.scrollHeight;
  }
}
