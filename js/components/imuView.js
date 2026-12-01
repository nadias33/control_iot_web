import { CONFIG } from '../config.js';
import { api } from '../api/client.js';
import { authStore } from '../api/authStore.js';
import { wsManager } from '../websocket/wsManager.js';
import { OrientationEngine } from '../imu/orientation-engine.js';
import { ShakeEngine, projectWorldVerticalAccel } from '../imu/shake-engine.js';
import { SensorManager } from '../imu/sensor-manager.js';
import { ImuCommandController } from '../imu/command-controller.js';

/**
 * Vista integrada de Sensores Inerciales IMU (Práctica 5.2) dentro de RC CONTROLLER.
 * Reutiliza la sesión activa (JWT / Invitado), API REST, WSS y Monitoreo en tiempo real
 * sin modificar Control, Gestos CV, Monitoreo ni Administración.
 */
export class ImuView {
  constructor({ statusPanel = null, onLog = null, onCommandSent = null } = {}) {
    this.statusPanel = statusPanel;
    this.onAppLog = onLog;
    this.onCommandSent = onCommandSent;

    const imuCfg = CONFIG.IMU || {};
    this.orientationEngine = new OrientationEngine({
      tracksDeadzoneDeg: imuCfg.TRACKS_DEADZONE_DEG ?? 10,
      tracksThresholdDeg: imuCfg.TRACKS_THRESHOLD_DEG ?? 20,
      tracksHysteresisDeg: imuCfg.TRACKS_HYSTERESIS_DEG ?? 3,
      cabinDeadzoneDeg: imuCfg.CABIN_DEADZONE_DEG ?? 15,
      cabinThresholdDeg: imuCfg.CABIN_THRESHOLD_DEG ?? 28,
      cabinHysteresisDeg: imuCfg.CABIN_HYSTERESIS_DEG ?? 4,
      emaAlpha: imuCfg.EMA_ALPHA ?? 0.35
    });

    this.shakeEngine = new ShakeEngine({
      thresholdMs2: imuCfg.SHAKE_THRESHOLD_MS2 ?? 5.0,
      brakeRatio: imuCfg.SHAKE_BRAKE_RATIO ?? 0.5,
      minWindowMs: imuCfg.SHAKE_MIN_WINDOW_MS ?? 100,
      maxWindowMs: imuCfg.SHAKE_MAX_WINDOW_MS ?? 300,
      lockoutMs: imuCfg.SHAKE_LOCKOUT_MS ?? 800
    });

    this.controller = new ImuCommandController({
      stabilityMs: imuCfg.STABILITY_MS ?? 250,
      shakePulseMs: imuCfg.SHAKE_PULSE_MS ?? 500,
      fallbackCatalog: CONFIG.COMANDOS,
      onDispatch: (packet) => this.#handleDispatch(packet),
      onStateChange: (state) => this.#renderControllerState(state),
      onLog: (_level, msg) => this.logImu(msg)
    });

    this.sensors = new SensorManager({
      staleTimeoutMs: imuCfg.SENSOR_STALE_MS ?? 1200,
      gravityLpfAlpha: imuCfg.GRAVITY_LPF_ALPHA ?? 0.8,
      onOrientation: (sample) => this.#onOrientationSample(sample),
      onMotion: (sample) => this.#onMotionSample(sample),
      onStale: (info) => this.#onSensorStale(info),
      onError: (err) => this.#onSensorError(err),
      onStatus: (status) => this.#renderSensorStatus(status)
    });

    this.latestRawOrientation = null;
    this.latestOrientationEval = null;
    this.latestShakeEval = { phase: 'IDLE', triggered: false, suspendedOrientation: false, azWorld: 0 };
    this.simulatorRunning = false;
    this.simTickTimer = null;
    this.simValues = { alpha: 0, beta: 0, gamma: 0, azWorld: 0 };
    this.pendingCorrelation = null;
    this.dispatchSeq = 0;

    this.els = {};
  }

  init() {
    this.#cacheElements();
    this.#bindUiEvents();
    this.#bindBackendListeners();
    this.#bindSafetyLifecycle();
    this.#syncThresholdsToUi();
    this.#renderEnvironmentAlert();
    this.#renderControllerState(this.controller.getState());
    this.#renderCatalogTable(this.controller.getState().catalog);
    this.logImu('Laboratorio IMU iniciado en Simulación Local (desarmado).');
  }

  #cacheElements() {
    const id = (name) => document.getElementById(name);
    this.els = {
      viewRoot: id('viewSensoresIMU'),
      guardAlert: id('imuStatusGuardAlert'),
      badgeMode: id('imuBadgeMode'),

      phoneModel: id('imuPhone3d'),
      hudCalibState: id('imuHudCalibState'),
      hudScreenAngle: id('imuHudScreenAngle'),
      hudAccelSource: id('imuHudAccelSource'),

      valAlphaRaw: id('imuValAlphaRaw'),
      valBetaRaw: id('imuValBetaRaw'),
      valGammaRaw: id('imuValGammaRaw'),
      valAlphaRel: id('imuValAlphaRel'),
      valBetaRel: id('imuValBetaRel'),
      valGammaRel: id('imuValGammaRel'),
      valAx: id('imuValAx'),
      valAy: id('imuValAy'),
      valAz: id('imuValAz'),
      valAzWorld: id('imuValAzWorld'),

      btnToggleSensors: id('btnImuToggleSensors'),
      btnCalibrate: id('btnImuCalibrate'),
      btnResetCal: id('btnImuResetCal'),
      btnModeSim: id('btnImuModeSim'),
      btnModeLive: id('btnImuModeLive'),
      btnHoldArm: id('btnImuHoldArm'),
      btnEmergencyStop: id('btnImuEmergencyStop'),
      auxButtons: document.querySelectorAll('#viewSensoresIMU [data-imu-aux-cmd]'),

      outGesture: id('imuOutGesture'),
      outGestureMeta: id('imuOutGestureMeta'),
      outRequestedCmd: id('imuOutRequestedCmd'),
      outRequestedMeta: id('imuOutRequestedMeta'),
      outHttpStatus: id('imuOutHttpStatus'),
      outHttpDetail: id('imuOutHttpDetail'),
      outWsEvent: id('imuOutWsEvent'),
      outWsDetail: id('imuOutWsDetail'),

      chkSimulator: id('chkImuSimulator'),
      simControlsBox: id('imuSimControlsBox'),
      simBeta: id('imuSimBeta'),
      simGamma: id('imuSimGamma'),
      simAlpha: id('imuSimAlpha'),
      simBetaLabel: id('imuSimBetaLabel'),
      simGammaLabel: id('imuSimGammaLabel'),
      simAlphaLabel: id('imuSimAlphaLabel'),
      btnSimNeutral: id('btnImuSimNeutral'),
      btnSimShakeUp: id('btnImuSimShakeUp'),
      btnSimShakeDown: id('btnImuSimShakeDown'),

      rngTracksDz: id('imuRngTracksDz'),
      valTracksDz: id('imuValTracksDz'),
      rngTracksTh: id('imuRngTracksTh'),
      valTracksTh: id('imuValTracksTh'),
      rngCabinDz: id('imuRngCabinDz'),
      valCabinDz: id('imuValCabinDz'),
      rngCabinTh: id('imuRngCabinTh'),
      valCabinTh: id('imuValCabinTh'),
      rngStability: id('imuRngStability'),
      valStability: id('imuValStability'),
      rngShakeTh: id('imuRngShakeTh'),
      valShakeTh: id('imuValShakeTh'),
      rngShakeWin: id('imuRngShakeWin'),
      valShakeWin: id('imuValShakeWin'),
      rngShakeLock: id('imuRngShakeLock'),
      valShakeLock: id('imuValShakeLock'),
      rngShakePulse: id('imuRngShakePulse'),
      valShakePulse: id('imuValShakePulse'),

      chkInvertBeta: id('imuChkInvertBeta'),
      chkInvertGamma: id('imuChkInvertGamma'),
      chkInvertAlpha: id('imuChkInvertAlpha'),

      catalogBody: id('imuCatalogBody'),
      consoleLog: id('imuConsoleLog'),
      btnClearLog: id('btnImuClearLog')
    };
  }

  #bindUiEvents() {
    this.els.btnToggleSensors?.addEventListener('click', () => this.#toggleSensors());
    this.els.btnCalibrate?.addEventListener('click', () => this.#calibrateNeutral());
    this.els.btnResetCal?.addEventListener('click', () => this.#resetCalibration());

    this.els.btnModeSim?.addEventListener('click', () => {
      const res = this.controller.setMode('SIMULATION');
      if (res.ok) this.#hideGuardAlert();
    });

    this.els.btnModeLive?.addEventListener('click', async () => {
      try {
        const lista = await api.getComandos(CONFIG.VEHICLE_ID);
        if (Array.isArray(lista) && lista.length > 0) {
          this.setCatalog(lista);
        }
      } catch (err) {
        this.#showGuardAlert(`No se pudo verificar catálogo de comandos: ${err?.message || err}`, 'danger');
        return;
      }

      const res = this.controller.setMode('LIVE');
      if (!res.ok) {
        this.#showGuardAlert(res.reason || 'No se pudo activar Envío Real', 'danger');
      } else {
        this.#hideGuardAlert();
      }
    });

    // Habilitación mantenida (touch + mouse)
    const holdBtn = this.els.btnHoldArm;
    if (holdBtn) {
      const releaseHold = () => {
        if (this.controller.getState().holdActive) {
          this.controller.setHoldActive(false);
        }
      };
      holdBtn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        try {
          holdBtn.setPointerCapture(e.pointerId);
        } catch (_) {}
        const isNeutral = Boolean(this.latestOrientationEval && this.latestOrientationEval.isNeutral);
        const res = this.controller.setHoldActive(true, { isNeutral });
        if (!res.armed) {
          this.#showGuardAlert(res.reason || 'No se cumplen condiciones seguras para armar', 'warning');
        } else {
          this.#hideGuardAlert();
        }
      });
      holdBtn.addEventListener('pointerup', releaseHold);
      holdBtn.addEventListener('pointercancel', releaseHold);
      holdBtn.addEventListener('lostpointercapture', releaseHold);
      holdBtn.addEventListener('contextmenu', (e) => e.preventDefault());
    }

    this.els.btnEmergencyStop?.addEventListener('click', () => {
      this.controller.triggerEmergencyStop('BOTON_DETENER_IMU', performance.now(), { disarm: true });
      this.logImu('[PRIORITARIO] Botón DETENER accionado.');
    });

    this.els.auxButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const cmd = btn.getAttribute('data-imu-aux-cmd');
        if (cmd) {
          const res = this.controller.triggerAuxCommand(cmd);
          if (!res.ok) {
            this.#showGuardAlert(res.reason || 'Mantén presionado Armar para accionar mecanismos', 'warning');
          }
        }
      });
    });

    this.els.chkSimulator?.addEventListener('change', (e) => {
      this.#toggleSimulator(Boolean(e.target.checked));
    });

    const bindSimSlider = (sliderEl, prop) => {
      sliderEl?.addEventListener('input', () => {
        this.simValues[prop] = Number(sliderEl.value);
        this.#renderSimLabels();
        this.#emitSimulatedFrame();
      });
    };
    bindSimSlider(this.els.simBeta, 'beta');
    bindSimSlider(this.els.simGamma, 'gamma');
    bindSimSlider(this.els.simAlpha, 'alpha');

    this.els.btnSimNeutral?.addEventListener('click', () => {
      this.simValues = { alpha: 0, beta: 0, gamma: 0, azWorld: 0 };
      if (this.els.simBeta) this.els.simBeta.value = '0';
      if (this.els.simGamma) this.els.simGamma.value = '0';
      if (this.els.simAlpha) this.els.simAlpha.value = '0';
      this.#renderSimLabels();
      this.#emitSimulatedFrame();
    });

    this.els.btnSimShakeUp?.addEventListener('click', () => this.#injectSimulatedShake('UP'));
    this.els.btnSimShakeDown?.addEventListener('click', () => this.#injectSimulatedShake('DOWN'));

    const thresholdInputs = [
      this.els.rngTracksDz,
      this.els.rngTracksTh,
      this.els.rngCabinDz,
      this.els.rngCabinTh,
      this.els.rngStability,
      this.els.rngShakeTh,
      this.els.rngShakeWin,
      this.els.rngShakeLock,
      this.els.rngShakePulse,
      this.els.chkInvertBeta,
      this.els.chkInvertGamma,
      this.els.chkInvertAlpha
    ];
    thresholdInputs.forEach((el) => {
      el?.addEventListener('input', () => this.#applyThresholdControls());
      el?.addEventListener('change', () => this.#applyThresholdControls());
    });

    this.els.btnClearLog?.addEventListener('click', () => {
      if (!this.els.consoleLog) return;
      this.els.consoleLog.replaceChildren();
      this.logImu('Consola IMU limpiada.');
    });
  }

  #bindBackendListeners() {
    if (this.statusPanel?.onHealthChange) {
      this.statusPanel.onHealthChange((st) => {
        this.controller.setConnectivity({
          apiReachable: Boolean(st.apiOk),
          wsConnected: st.wsStatus === 'ONLINE'
        });
      });
    } else {
      wsManager.onStatusChange((status) => {
        this.controller.setConnectivity({ wsConnected: status === 'ONLINE' });
      });
    }

    const handleWsEvent = (eventType, payload) => {
      const eventVeh = payload?.id_vehiculo ?? payload?.datos?.id_vehiculo;
      if (eventVeh !== undefined && Number(eventVeh) !== Number(CONFIG.VEHICLE_ID)) {
        return;
      }

      const timeStr = this.#formatNow();
      if (eventType === 'ESTADO_INICIAL') {
        const cmd = payload?.datos?.comando || 'REPOSO';
        this.#renderWsCard(`${eventType}: ${cmd}`, `Vehículo #${CONFIG.VEHICLE_ID} · ${timeStr} (estado inicial RDS, no movimiento físico)`);
        return;
      }

      if (eventType === 'MOVIMIENTO_INDIVIDUAL') {
        const cmd = payload?.comando || 'DESCONOCIDO';
        const cod = payload?.codigo ?? payload?.id_comando ?? '--';
        const origen = payload?.origen || 'EXT';
        let corrMsg = '';
        if (
          this.pendingCorrelation &&
          (this.pendingCorrelation.nombre === cmd ||
            Number(this.pendingCorrelation.codigo) === Number(cod) ||
            Number(this.pendingCorrelation.id_comando) === Number(payload?.id_comando))
        ) {
          const rtt = Math.max(0, Date.now() - this.pendingCorrelation.sentAtMs);
          corrMsg = ` · Correlación req #${this.pendingCorrelation.seq} (${rtt} ms REST->WSS)`;
          this.pendingCorrelation = null;
        }
        this.#renderWsCard(
          `${cmd} (Cód: ${cod})`,
          `Evento WSS [${origen}] · ${timeStr}${corrMsg}. Confirma difusión en servidor (no movimiento físico).`
        );
        this.logImu(`[WSS RX] ${cmd} (Cód ${cod}) [${origen}]${corrMsg}`);
        return;
      }

      if (eventType === 'ERROR_COMANDO' || eventType === 'ERROR_RDS') {
        const detalle = payload?.detalle || 'Error reportado por el servidor';
        this.#renderWsCard(eventType, `${detalle} · ${timeStr}`);
        this.logImu(`[${eventType}] ${detalle}`);
      }
    };

    wsManager.on('ESTADO_INICIAL', (p) => handleWsEvent('ESTADO_INICIAL', p));
    wsManager.on('MOVIMIENTO_INDIVIDUAL', (p) => handleWsEvent('MOVIMIENTO_INDIVIDUAL', p));
    wsManager.on('ERROR_COMANDO', (p) => handleWsEvent('ERROR_COMANDO', p));
    wsManager.on('ERROR_RDS', (p) => handleWsEvent('ERROR_RDS', p));
  }

  #bindSafetyLifecycle() {
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.onLeaveTab('PAGINA_OCULTA');
      }
    });

    window.addEventListener('beforeunload', () => {
      this.controller.disarmAndStop('CIERRE_PAGINA');
      this.sensors.stop();
    });

    window.addEventListener('keydown', (e) => {
      if (!this.els.viewRoot || this.els.viewRoot.classList.contains('d-none')) return;
      const tag = (e.target?.tagName || '').toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'Escape' || e.code === 'Space') {
        e.preventDefault();
        this.controller.triggerEmergencyStop(`ATAJO_${e.code}_STOP`, performance.now(), { disarm: true });
        this.logImu(`[TECLADO] Parada prioritaria (${e.code}).`);
      }
    });
  }

  setCatalog(commandsList = []) {
    this.controller.setCatalog(commandsList);
    const catalog = this.controller.getState().catalog;
    this.#renderCatalogTable(catalog);
    this.logImu(`[CATÁLOGO] ${Object.keys(catalog).length} comandos sincronizados para unidad #${CONFIG.VEHICLE_ID}.`);
  }

  onVehicleChanged(vehicleId) {
    this.controller.disarmAndStop(`CAMBIO_VEHICULO_${vehicleId}`);
    this.pendingCorrelation = null;
    this.#renderHttpCard('Sin solicitudes enviadas', `Canal cambiado a vehículo #${vehicleId}`);
    this.#renderWsCard('Esperando eventos WSS...', `Vehículo #${vehicleId}`);
  }

  onEnterTab() {
    this.#renderEnvironmentAlert();
  }

  onLeaveTab(reason = 'CAMBIO_DE_PESTANA') {
    if (this.simulatorRunning) {
      if (this.els.chkSimulator) this.els.chkSimulator.checked = false;
      this.#toggleSimulator(false);
    }
    if (this.sensors.active || this.controller.getState().armed) {
      this.controller.disarmAndStop(reason);
      this.sensors.stop();
      this.controller.setSensorHealthy(false, reason);
      this.logImu(`[SEGURIDAD] Desarmado seguro (${reason}).`);
    }
  }

  async #toggleSensors() {
    if (this.sensors.active) {
      this.controller.disarmAndStop('SENSORES_DESACTIVADOS');
      this.sensors.stop();
      this.controller.setSensorHealthy(false, 'Sensores desactivados');
      this.logImu('[SENSOR] Listeners retirados correctamente.');
      return;
    }

    if (this.simulatorRunning) {
      if (this.els.chkSimulator) this.els.chkSimulator.checked = false;
      this.#toggleSimulator(false);
    }

    const res = await this.sensors.requestPermissionsAndStart();
    if (res.ok) {
      this.controller.setSensorHealthy(true);
      this.#hideGuardAlert();
      this.logImu('[SENSOR] Listeners activos. Sostén el teléfono cómodo y pulsa Calibrar.');
    } else {
      this.controller.setSensorHealthy(false, res.message);
      this.#showGuardAlert(res.message, 'warning');
      this.logImu(`[SENSOR ERROR] ${res.message}`);
    }
  }

  #calibrateNeutral() {
    if (!this.latestRawOrientation) {
      this.#showGuardAlert('Activa los sensores o el simulador local antes de calibrar.', 'warning');
      return;
    }
    const ok = this.orientationEngine.calibrate(this.latestRawOrientation);
    if (ok) {
      this.controller.setCalibrated(true);
      this.shakeEngine.reset();
      this.latestOrientationEval = this.orientationEngine.evaluate(this.latestRawOrientation);
      this.#renderTelemetry(this.latestRawOrientation, this.latestOrientationEval, null);
      this.#hideGuardAlert();
      this.logImu(
        `[CALIBRACIÓN] Cero neutral fijado (a=${this.latestRawOrientation.alpha.toFixed(1)}°, b=${this.latestRawOrientation.beta.toFixed(1)}°, g=${this.latestRawOrientation.gamma.toFixed(1)}°).`
      );
    }
  }

  #resetCalibration() {
    this.orientationEngine.resetCalibration();
    this.shakeEngine.reset();
    this.controller.setCalibrated(false);
    this.logImu('[CALIBRACIÓN] Reiniciada. Vuelve a calibrar antes de armar.');
  }

  #onOrientationSample(sample) {
    this.latestRawOrientation = sample;
    this.controller.setSensorHealthy(true);
    const evalOut = this.orientationEngine.evaluate(sample);
    this.latestOrientationEval = evalOut;

    this.controller.processSensors(
      { orientationEval: evalOut, shakeEval: this.latestShakeEval },
      sample.nowMs
    );
    this.#renderTelemetry(sample, evalOut, null);
  }

  #onMotionSample(motion) {
    this.controller.setSensorHealthy(true);
    const ori = motion.orientation || this.latestRawOrientation || { beta: 0, gamma: 0 };
    const azWorld = projectWorldVerticalAccel(motion.ax, motion.ay, motion.az, ori.beta, ori.gamma);
    const shakeEval = this.shakeEngine.processSample({ azWorld, nowMs: motion.nowMs });
    this.latestShakeEval = shakeEval;

    if (this.latestOrientationEval) {
      this.controller.processSensors(
        { orientationEval: this.latestOrientationEval, shakeEval },
        motion.nowMs
      );
    }
    this.#renderTelemetry(null, this.latestOrientationEval, { ...motion, azWorld, shakeEval });
  }

  #onSensorStale(info) {
    this.controller.setSensorHealthy(false, info.message);
    this.#showGuardAlert(info.message, 'danger');
    this.logImu(`[WATCHDOG] ${info.message}`);
  }

  #onSensorError(err) {
    this.controller.setSensorHealthy(false, err.message);
    this.#showGuardAlert(err.message, 'danger');
    this.logImu(`[SENSOR ERROR] ${err.message}`);
  }

  #toggleSimulator(enable) {
    this.simulatorRunning = enable;
    if (this.simTickTimer !== null) {
      clearInterval(this.simTickTimer);
      this.simTickTimer = null;
    }

    if (enable) {
      if (this.sensors.active) this.sensors.stop();
      this.controller.setSimulatorActive(true);
      this.controller.setSensorHealthy(true);
      this.els.simControlsBox?.classList.remove('d-none');
      this.#renderSimLabels();
      this.#emitSimulatedFrame();
      this.simTickTimer = window.setInterval(() => this.#emitSimulatedFrame(), 80);
      this.logImu('[SIMULADOR] Activo en escritorio (restringido a Simulación Local).');
    } else {
      this.els.simControlsBox?.classList.add('d-none');
      this.controller.setSimulatorActive(false);
      if (!this.sensors.active) {
        this.controller.setSensorHealthy(false, 'Simulador apagado');
      }
      this.logImu('[SIMULADOR] Detenido.');
    }

    this.#renderSensorStatus({
      active: this.sensors.active,
      screenAngle: this.sensors.getScreenOrientationAngle(),
      stale: false
    });
  }

  #emitSimulatedFrame() {
    if (!this.simulatorRunning) return;
    const nowMs = performance.now();
    const sample = {
      alpha: (this.simValues.alpha + 360) % 360,
      beta: this.simValues.beta,
      gamma: this.simValues.gamma,
      screenAngle: 0,
      nowMs
    };
    this.#onOrientationSample(sample);
    this.#onMotionSample({
      ax: 0,
      ay: 0,
      az: this.simValues.azWorld,
      source: 'simulador_local',
      orientation: sample,
      nowMs
    });
  }

  #injectSimulatedShake(direction) {
    if (!this.simulatorRunning) return;
    const th = this.shakeEngine.getOptions().thresholdMs2;
    const sign = direction === 'UP' ? 1 : -1;
    const peak = sign * (th + 2.4);
    const brake = -sign * (th * 0.85);
    const t0 = performance.now();

    const emitPulse = (azWorld, ts) => {
      if (!this.simulatorRunning) return;
      const sample = {
        alpha: (this.simValues.alpha + 360) % 360,
        beta: this.simValues.beta,
        gamma: this.simValues.gamma,
        screenAngle: 0,
        nowMs: ts
      };
      this.#onMotionSample({
        ax: 0,
        ay: 0,
        az: azWorld,
        source: 'simulador_sacudida',
        orientation: sample,
        nowMs: ts
      });
    };

    this.logImu(`[SIMULADOR] Inyectando sacudida ${direction === 'UP' ? 'ARRIBA' : 'ABAJO'}...`);
    emitPulse(peak, t0);
    setTimeout(() => emitPulse(brake, t0 + 160), 160);
    setTimeout(() => emitPulse(0, t0 + 260), 260);
  }

  async #handleDispatch(packet) {
    this.dispatchSeq += 1;
    const seq = this.dispatchSeq;

    if (this.els.outRequestedCmd) {
      this.els.outRequestedCmd.textContent = `${packet.nombre} (Cód: ${packet.codigo})`;
    }
    if (this.els.outRequestedMeta) {
      this.els.outRequestedMeta.textContent = `${packet.mode} · Req #${seq} (${packet.origen})`;
    }

    if (packet.mode === 'SIMULATION') {
      this.#renderHttpCard(
        'SIMULADO LOCAL (sin envío HTTP)',
        `${packet.nombre} · ${packet.reason}`
      );
      this.logImu(`[SIM] Req #${seq}: ${packet.nombre} (${packet.gesture})`);
      return;
    }

    if (packet.id_comando === null || packet.id_comando === undefined) {
      this.#renderHttpCard('RECHAZADO (catálogo)', `Comando ${packet.canonicalName} sin id_comando`);
      this.controller.disarmAndStop('CMD_SIN_ID_CATALOGO');
      return;
    }

    this.#renderHttpCard('ENVIANDO HTTP POST...', `POST /movimiento id_comando=${packet.id_comando}`);
    this.pendingCorrelation = {
      seq,
      id_comando: packet.id_comando,
      codigo: packet.codigo,
      nombre: packet.nombre,
      sentAtMs: Date.now()
    };

    try {
      const resp = (authStore.getGuestToken() && !authStore.getToken())
        ? await api.postInvitadoMovimiento(packet.id_comando, packet.origen)
        : await api.postMovimiento(packet.id_comando, packet.origen);

      const acceptedName = resp?.evento?.comando || packet.nombre;
      const timeStr = this.#formatNow();
      this.#renderHttpCard(
        `HTTP 200 OK · ${acceptedName}`,
        `Req #${seq} aceptado por API AWS · ${timeStr}`
      );
      this.logImu(`[REST OK] Req #${seq}: ${acceptedName} (${packet.origen})`);
      this.onAppLog?.(`[IMU REST OK] ${acceptedName} (${packet.origen})`);
      this.onCommandSent?.();
    } catch (err) {
      this.pendingCorrelation = null;
      const errMsg = err?.message || 'Error en petición REST';
      this.#renderHttpCard(`ERROR HTTP · ${packet.nombre}`, errMsg);
      this.logImu(`[REST ERROR] Req #${seq}: ${errMsg}`);
      this.#showGuardAlert(`Envío desarmado por error HTTP: ${errMsg}`, 'danger');
      this.controller.disarmAndStop('ERROR_HTTP_REST');
    }
  }

  #syncThresholdsToUi() {
    const o = this.orientationEngine.getOptions();
    const s = this.shakeEngine.getOptions();
    const c = this.controller;

    if (this.els.rngTracksDz) this.els.rngTracksDz.value = String(o.tracksDeadzoneDeg);
    if (this.els.rngTracksTh) this.els.rngTracksTh.value = String(o.tracksThresholdDeg);
    if (this.els.rngCabinDz) this.els.rngCabinDz.value = String(o.cabinDeadzoneDeg);
    if (this.els.rngCabinTh) this.els.rngCabinTh.value = String(o.cabinThresholdDeg);
    if (this.els.rngStability) this.els.rngStability.value = String(c.stabilityMs);
    if (this.els.rngShakeTh) this.els.rngShakeTh.value = String(s.thresholdMs2);
    if (this.els.rngShakeWin) this.els.rngShakeWin.value = String(s.maxWindowMs);
    if (this.els.rngShakeLock) this.els.rngShakeLock.value = String(s.lockoutMs);
    if (this.els.rngShakePulse) this.els.rngShakePulse.value = String(c.shakePulseMs);

    this.#updateThresholdLabels();
  }

  #applyThresholdControls() {
    const tracksDz = Number(this.els.rngTracksDz?.value || 10);
    const tracksTh = Math.max(tracksDz + 2, Number(this.els.rngTracksTh?.value || 20));
    const cabinDz = Number(this.els.rngCabinDz?.value || 15);
    const cabinTh = Math.max(cabinDz + 3, Number(this.els.rngCabinTh?.value || 28));

    this.orientationEngine.updateOptions({
      tracksDeadzoneDeg: tracksDz,
      tracksThresholdDeg: tracksTh,
      cabinDeadzoneDeg: cabinDz,
      cabinThresholdDeg: cabinTh,
      invertBeta: Boolean(this.els.chkInvertBeta?.checked),
      invertGamma: Boolean(this.els.chkInvertGamma?.checked),
      invertAlpha: Boolean(this.els.chkInvertAlpha?.checked)
    });
    this.shakeEngine.updateOptions({
      thresholdMs2: Number(this.els.rngShakeTh?.value || 5.0),
      maxWindowMs: Number(this.els.rngShakeWin?.value || 300),
      lockoutMs: Number(this.els.rngShakeLock?.value || 800)
    });
    this.controller.updateTimings({
      stabilityMs: Number(this.els.rngStability?.value || 250),
      shakePulseMs: Number(this.els.rngShakePulse?.value || 500)
    });

    this.#updateThresholdLabels();
  }

  #updateThresholdLabels() {
    const o = this.orientationEngine.getOptions();
    const s = this.shakeEngine.getOptions();
    const c = this.controller;

    if (this.els.valTracksDz) this.els.valTracksDz.textContent = `${o.tracksDeadzoneDeg}°`;
    if (this.els.valTracksTh) this.els.valTracksTh.textContent = `${o.tracksThresholdDeg}°`;
    if (this.els.valCabinDz) this.els.valCabinDz.textContent = `${o.cabinDeadzoneDeg}°`;
    if (this.els.valCabinTh) this.els.valCabinTh.textContent = `${o.cabinThresholdDeg}°`;
    if (this.els.valStability) this.els.valStability.textContent = `${c.stabilityMs} ms`;
    if (this.els.valShakeTh) this.els.valShakeTh.textContent = `${s.thresholdMs2.toFixed(1)} m/s²`;
    if (this.els.valShakeWin) this.els.valShakeWin.textContent = `${s.minWindowMs}-${s.maxWindowMs} ms`;
    if (this.els.valShakeLock) this.els.valShakeLock.textContent = `${s.lockoutMs} ms`;
    if (this.els.valShakePulse) this.els.valShakePulse.textContent = `${c.shakePulseMs} ms`;
  }

  #renderSimLabels() {
    if (this.els.simBetaLabel) this.els.simBetaLabel.textContent = `${this.simValues.beta}°`;
    if (this.els.simGammaLabel) this.els.simGammaLabel.textContent = `${this.simValues.gamma}°`;
    if (this.els.simAlphaLabel) this.els.simAlphaLabel.textContent = `${this.simValues.alpha}°`;
  }

  #renderTelemetry(oriSample, oriEval, motionInfo) {
    if (oriSample) {
      if (this.els.valAlphaRaw) this.els.valAlphaRaw.textContent = `${oriSample.alpha.toFixed(1)}°`;
      if (this.els.valBetaRaw) this.els.valBetaRaw.textContent = `${oriSample.beta.toFixed(1)}°`;
      if (this.els.valGammaRaw) this.els.valGammaRaw.textContent = `${oriSample.gamma.toFixed(1)}°`;
      if (this.els.hudScreenAngle) this.els.hudScreenAngle.textContent = `Pant: ${oriSample.screenAngle || 0}°`;
    }

    if (oriEval) {
      if (this.els.valAlphaRel) this.els.valAlphaRel.textContent = `${oriEval.rel.alpha.toFixed(1)}°`;
      if (this.els.valBetaRel) this.els.valBetaRel.textContent = `${oriEval.rel.beta.toFixed(1)}°`;
      if (this.els.valGammaRel) this.els.valGammaRel.textContent = `${oriEval.rel.gamma.toFixed(1)}°`;
      if (this.els.hudCalibState) {
        this.els.hudCalibState.textContent = oriEval.calibrated
          ? (oriEval.isNeutral ? 'Calib: NEUTRAL' : 'Calib: ACTIVO')
          : 'Sin calibrar';
      }

      if (this.els.outGesture) this.els.outGesture.textContent = oriEval.gesture;
      if (this.els.outGestureMeta) this.els.outGestureMeta.textContent = oriEval.reason || '--';

      if (this.els.phoneModel) {
        const pitchVis = oriEval.calibrated ? oriEval.rel.beta : (oriSample ? oriSample.beta : 0);
        const rollVis = oriEval.calibrated ? oriEval.rel.gamma : (oriSample ? oriSample.gamma : 0);
        const yawVis = oriEval.calibrated ? oriEval.rel.alpha : 0;
        const clampVis = (v) => Math.max(-65, Math.min(65, v));
        this.els.phoneModel.style.transform =
          `rotateX(${clampVis(-pitchVis)}deg) rotateY(${clampVis(rollVis)}deg) rotateZ(${clampVis(-yawVis)}deg)`;
      }
    }

    if (motionInfo) {
      if (this.els.valAx) this.els.valAx.textContent = `${motionInfo.ax.toFixed(2)}`;
      if (this.els.valAy) this.els.valAy.textContent = `${motionInfo.ay.toFixed(2)}`;
      if (this.els.valAz) this.els.valAz.textContent = `${motionInfo.az.toFixed(2)}`;
      if (this.els.valAzWorld) this.els.valAzWorld.textContent = `${motionInfo.azWorld.toFixed(2)} m/s²`;
      if (this.els.hudAccelSource) {
        const labels = {
          acceleration: 'Fuente: lineal pura',
          gravity_lpf_estimated: 'Fuente: LPF gravedad estimada',
          simulador_local: 'Fuente: simulador local',
          simulador_sacudida: 'Fuente: sacudida simulada'
        };
        this.els.hudAccelSource.textContent = labels[motionInfo.source] || `Fuente: ${motionInfo.source}`;
      }

      if (motionInfo.shakeEval && motionInfo.shakeEval.triggered) {
        if (this.els.outGesture) this.els.outGesture.textContent = motionInfo.shakeEval.gesture;
        if (this.els.outGestureMeta) this.els.outGestureMeta.textContent = motionInfo.shakeEval.reason;
      }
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
      this.els.btnModeLive.disabled = state.simulatorActive || !state.apiReachable || !state.wsConnected;
      this.els.btnModeLive.title = state.simulatorActive
        ? 'El simulador de escritorio solo opera en Simulación Local'
        : (state.apiReachable && state.wsConnected
          ? 'Cambiar a envío real hacia API REST AWS'
          : 'Requiere API y WSS disponibles para habilitar envío real');
    }

    this.els.btnHoldArm?.classList.toggle('holding-active', state.holdActive);

    if (this.els.outRequestedMeta && !state.armed && !this.els.outRequestedMeta.textContent) {
      this.els.outRequestedMeta.textContent = `${state.mode} · Desarmado`;
    }
  }

  #renderSensorStatus(status) {
    if (this.els.btnToggleSensors) {
      this.els.btnToggleSensors.textContent = status.active ? 'Desactivar sensores' : 'Activar sensores';
      this.els.btnToggleSensors.classList.toggle('btn-danger', status.active);
      this.els.btnToggleSensors.classList.toggle('btn-info', !status.active);
      this.els.btnToggleSensors.classList.toggle('text-dark', !status.active);
    }
  }

  #renderCatalogTable(catalog) {
    const tbody = this.els.catalogBody;
    if (!tbody) return;
    tbody.replaceChildren();

    const hints = {
      AVANZAR: 'Inclinar adelante (-beta rel.)',
      RETROCEDER: 'Inclinar atrás (+beta rel.)',
      GIRAR_IZQUIERDA: 'Inclinar izquierda (-gamma rel.)',
      GIRAR_DERECHA: 'Inclinar derecha (+gamma rel.)',
      CABINA_IZQUIERDA: 'Rotar cabina izq. (+alpha rel.)',
      CABINA_DERECHA: 'Rotar cabina der. (-alpha rel.)',
      SUBIR_GARRA: 'Sacudida vertical ARRIBA + frenado',
      BAJAR_GARRA: 'Sacudida vertical ABAJO + frenado',
      DETENER: 'Neutral / Conflicto / Soltar / STOP',
      LUZ: 'Botón auxiliar LUZ',
      SONIDO: 'Botón auxiliar SONIDO',
      VELOCIDAD: 'Botón auxiliar VELOCIDAD',
      DEMO_AUTO: 'Botón auxiliar DEMO_AUTO'
    };

    Object.entries(catalog)
      .sort((a, b) => a[1].codigo - b[1].codigo)
      .forEach(([key, item]) => {
        const tr = document.createElement('tr');
        const tdCod = document.createElement('td');
        tdCod.textContent = `${item.codigo} (ID ${item.id_comando})`;
        const tdCmd = document.createElement('td');
        const codeEl = document.createElement('code');
        codeEl.textContent = item.nombre;
        tdCmd.appendChild(codeEl);
        const tdHint = document.createElement('td');
        tdHint.textContent = hints[key] || item.descripcion || 'Catálogo';
        tr.appendChild(tdCod);
        tr.appendChild(tdCmd);
        tr.appendChild(tdHint);
        tbody.appendChild(tr);
      });
  }

  #renderEnvironmentAlert() {
    const support = SensorManager.checkSupport();
    if (!support.isSecureContext) {
      this.#showGuardAlert(
        'Contexto sin HTTPS: los sensores del celular requieren HTTPS (GitHub Pages). En PC usa el Simulador Local.',
        'warning'
      );
    } else if (!support.hasDeviceOrientation || !support.hasDeviceMotion) {
      this.#showGuardAlert(
        'Este navegador no expone sensores IMU físicos; usa el Simulador Local para pruebas en escritorio.',
        'warning'
      );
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
    const pad = (n, l = 2) => String(n).padStart(l, '0');
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
  }

  logImu(message) {
    if (!this.els.consoleLog) return;
    const line = document.createElement('div');
    line.className = 'cv-console-line';

    const ts = document.createElement('span');
    ts.className = 'text-secondary';
    ts.textContent = `[${this.#formatNow()}] `;

    line.appendChild(ts);
    line.appendChild(document.createTextNode(String(message)));
    this.els.consoleLog.appendChild(line);

    const maxLines = CONFIG.IMU?.MAX_CONSOLE_LINES || 80;
    while (this.els.consoleLog.children.length > maxLines) {
      this.els.consoleLog.removeChild(this.els.consoleLog.firstElementChild);
    }
    this.els.consoleLog.scrollTop = this.els.consoleLog.scrollHeight;
  }
}
