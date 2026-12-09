import { CONFIG } from '../config.js?v=20261208c';
import { api } from '../api/client.js';
import { wsManager } from '../websocket/wsManager.js';
import { OrientationEngine } from '../imu/orientation-engine.js?v=20261208c';
import { ShakeEngine, projectWorldVerticalAccel } from '../imu/shake-engine.js?v=20261208c';
import { SensorManager } from '../imu/sensor-manager.js?v=20261208c';
import { ImuCommandController } from '../imu/command-controller.js?v=20261208c';

/**
 * Vista integrada de Sensores Inerciales IMU (Práctica 5.2) dentro de RC CONTROLLER.
 * Calibración promediada de 10 muestras con reposo inicial, sensibilidad suavizada
 * y envío unificado directo hacia Control y Monitoreo (RDS + WSS).
 */
export class ImuView {
  constructor({
    statusPanel = null,
    onLog = null,
    onExecuteCommand = null,
    onGoToMonitoreo = null,
    onGoToControl = null,
    onMotionPreview = null
  } = {}) {
    this.statusPanel = statusPanel;
    this.onAppLog = onLog;
    this.onExecuteCommand = onExecuteCommand;
    this.onGoToMonitoreo = onGoToMonitoreo;
    this.onGoToControl = onGoToControl;
    this.onMotionPreview = onMotionPreview;

    const imuCfg = CONFIG.IMU || {};
    this.calibTargetSamples = imuCfg.CALIB_SAMPLES ?? 5;
    this.calibSettleMs = imuCfg.CALIB_SETTLE_MS ?? 120;

    this.orientationEngine = new OrientationEngine({
      tracksDeadzoneDeg: imuCfg.TRACKS_DEADZONE_DEG ?? 12,
      tracksThresholdDeg: imuCfg.TRACKS_THRESHOLD_DEG ?? 22,
      tracksHysteresisDeg: imuCfg.TRACKS_HYSTERESIS_DEG ?? 5,
      cabinDeadzoneDeg: imuCfg.CABIN_DEADZONE_DEG ?? 22,
      cabinThresholdDeg: imuCfg.CABIN_THRESHOLD_DEG ?? 40,
      cabinHysteresisDeg: imuCfg.CABIN_HYSTERESIS_DEG ?? 7,
      emaAlpha: imuCfg.EMA_ALPHA ?? 0.35
    });

    this.shakeEngine = new ShakeEngine({
      thresholdMs2: imuCfg.SHAKE_THRESHOLD_MS2 ?? 7.5,
      brakeRatio: imuCfg.SHAKE_BRAKE_RATIO ?? 0.45,
      minWindowMs: imuCfg.SHAKE_MIN_WINDOW_MS ?? 90,
      maxWindowMs: imuCfg.SHAKE_MAX_WINDOW_MS ?? 360,
      lockoutMs: imuCfg.SHAKE_LOCKOUT_MS ?? 900
    });

    this.controller = new ImuCommandController({
      stabilityMs: imuCfg.STABILITY_MS ?? 220,
      shakePulseMs: imuCfg.SHAKE_PULSE_MS ?? 600,
      minDispatchIntervalMs: 150,
      fallbackCatalog: CONFIG.COMANDOS,
      onDispatch: (packet) => this.#handleDispatch(packet),
      onStateChange: (state) => this.#renderControllerState(state),
      onLog: (_level, msg) => this.onAppLog?.(`[IMU] ${msg}`)
    });

    this.sensors = new SensorManager({
      staleTimeoutMs: imuCfg.SENSOR_STALE_MS ?? 4000,
      gravityLpfAlpha: imuCfg.GRAVITY_LPF_ALPHA ?? 0.85,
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
    this.userChoseLocal = false;
    this.calibCapture = { active: false, settleUntilMs: 0, samples: [] };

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
      chkArmed: id('chkImuArmed'),
      btnEmergencyStop: id('btnImuEmergencyStop'),
      auxButtons: document.querySelectorAll('#viewSensoresIMU [data-imu-aux-cmd]'),

      outLiveGesture: id('imuLiveGestureBadge'),
      outLastSync: id('imuLastSyncSummary'),
      btnGoControl: id('btnImuGoControl'),
      btnGoMonitoreo: id('btnImuGoMonitoreo'),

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

      catalogBody: id('imuCatalogBody')
    };
  }

  #bindUiEvents() {
    this.els.btnToggleSensors?.addEventListener('click', () => this.#toggleSensors());
    this.els.btnCalibrate?.addEventListener('click', () => this.#startCalibrationCapture());
    this.els.btnResetCal?.addEventListener('click', () => this.#resetCalibration());

    this.els.btnGoControl?.addEventListener('click', () => this.onGoToControl?.());
    this.els.btnGoMonitoreo?.addEventListener('click', () => this.onGoToMonitoreo?.());

    this.els.btnModeSim?.addEventListener('click', () => {
      this.userChoseLocal = true;
      const res = this.controller.setMode('SIMULATION');
      if (res.ok) this.#hideGuardAlert();
    });

    this.els.btnModeLive?.addEventListener('click', async () => {
      this.userChoseLocal = false;
      try {
        const lista = await api.getComandos(CONFIG.VEHICLE_ID);
        if (Array.isArray(lista) && lista.length > 0) {
          this.setCatalog(lista);
        }
      } catch (err) {
        this.#showGuardAlert(`No se pudo cargar catálogo: ${err?.message || err}`, 'danger');
        return;
      }

      const res = this.controller.setMode('LIVE');
      if (!res.ok) {
        this.#showGuardAlert(res.reason || 'No se pudo activar Envío Real', 'danger');
      } else {
        this.#hideGuardAlert();
      }
    });

    // Switch de armado ergonómico: si el teléfono ya envía lecturas, recentra automáticamente tu postura actual
    // para que el switch nunca rebote si te moviste un poco al tocar la pantalla.
    this.els.chkArmed?.addEventListener('change', (e) => {
      const wantsArm = Boolean(e.target.checked);
      if (!wantsArm) {
        this.controller.setHoldActive(false);
        this.onMotionPreview?.({ comando: 'DETENER', codigo: 9, origen: 'IMU_DESARMADO', isLive: false });
        return;
      }
      if ((this.sensors.active || this.simulatorRunning) && this.latestRawOrientation) {
        const needsRecenter =
          !this.controller.getState().calibrated ||
          !this.latestOrientationEval ||
          !this.latestOrientationEval.isNeutral;
        if (needsRecenter) {
          const calRes = this.orientationEngine.calibrateFromSamples([this.latestRawOrientation]);
          if (calRes.ok) {
            this.calibCapture = { active: false, settleUntilMs: 0, samples: [] };
            this.controller.setCalibrated(true);
            this.shakeEngine.reset();
            this.latestOrientationEval = this.orientationEngine.evaluate(this.latestRawOrientation);
          }
        }
      }
      const isNeutral = Boolean(this.latestOrientationEval && this.latestOrientationEval.isNeutral);
      const res = this.controller.setHoldActive(true, { isNeutral });
      if (!res.armed) {
        e.target.checked = false;
        this.#showGuardAlert(
          !this.sensors.active && !this.simulatorRunning
            ? 'Primero pulsa "Activar sensores" arriba y espera medio segundo.'
            : (res.reason || 'Aún no llegan lecturas del giroscopio. Abre en Chrome/Safari HTTPS o usa el Simulador.'),
          'warning'
        );
      } else {
        this.#showGuardAlert(
          '¡Giroscopio armado! Inclina adelante/atrás o izquierda/derecha para mover el carrito y el 3D.',
          'success'
        );
      }
    });

    this.els.btnEmergencyStop?.addEventListener('click', () => {
      this.controller.triggerEmergencyStop('BOTON_DETENER_IMU', performance.now(), { disarm: true });
    });

    this.els.auxButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const cmd = btn.getAttribute('data-imu-aux-cmd');
        if (cmd) {
          const res = this.controller.triggerAuxCommand(cmd);
          if (!res.ok) {
            this.#showGuardAlert(res.reason || 'Activa "Armar envío IMU" para usar mecanismos.', 'warning');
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
  }

  #bindBackendListeners() {
    const syncConnectivity = (apiOk, wsOnline) => {
      this.controller.setConnectivity({ apiReachable: apiOk, wsConnected: wsOnline });
      // Cuando WSS o API están listos y el simulador está apagado, preselecciona Envío Real (sigue DESARMADO por seguridad)
      if ((apiOk || wsOnline) && !this.simulatorRunning && !this.userChoseLocal && this.controller.getState().mode === 'SIMULATION') {
        this.controller.setMode('LIVE');
      }
    };

    if (this.statusPanel?.onHealthChange) {
      this.statusPanel.onHealthChange((st) => {
        syncConnectivity(Boolean(st.apiOk), st.wsStatus === 'ONLINE');
      });
    } else {
      wsManager.onStatusChange((status) => {
        syncConnectivity(this.controller.getState().apiReachable, status === 'ONLINE');
      });
    }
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
      }
    });
  }

  setCatalog(commandsList = []) {
    this.controller.setCatalog(commandsList);
    this.#renderCatalogTable(this.controller.getState().catalog);
  }

  onVehicleChanged(vehicleId) {
    this.controller.disarmAndStop(`CAMBIO_VEHICULO_${vehicleId}`);
    if (this.els.outLastSync) {
      this.els.outLastSync.textContent = `Unidad cambiada a #${vehicleId}. Revisa los movimientos en Control y Monitoreo.`;
    }
  }

  onEnterTab() {
    this.#renderEnvironmentAlert();
  }

  onLeaveTab(reason = 'CAMBIO_DE_PESTANA') {
    this.calibCapture = { active: false, settleUntilMs: 0, samples: [] };
    if (this.simulatorRunning) {
      if (this.els.chkSimulator) this.els.chkSimulator.checked = false;
      this.#toggleSimulator(false);
    }
    if (this.sensors.active || this.controller.getState().armed) {
      this.controller.disarmAndStop(reason);
      this.onMotionPreview?.({ comando: 'DETENER', codigo: 9, origen: 'IMU_STOP', isLive: false });
      this.sensors.stop();
      this.controller.setSensorHealthy(false, reason);
    }
  }

  async #toggleSensors() {
    if (this.sensors.active) {
      this.calibCapture = { active: false, settleUntilMs: 0, samples: [] };
      this.controller.disarmAndStop('SENSORES_DESACTIVADOS');
      this.onMotionPreview?.({ comando: 'DETENER', codigo: 9, origen: 'IMU_OFF', isLive: false });
      this.sensors.stop();
      this.controller.setSensorHealthy(false, 'Sensores desactivados');
      return;
    }

    if (this.simulatorRunning) {
      if (this.els.chkSimulator) this.els.chkSimulator.checked = false;
      this.#toggleSimulator(false);
    }

    const res = await this.sensors.requestPermissionsAndStart();
    if (res.ok) {
      this.controller.setSensorHealthy(true);
      // Auto-calibra automáticamente con las primeras 5 muestras para facilitar el uso en celular
      this.calibCapture = {
        active: true,
        settleUntilMs: performance.now() + this.calibSettleMs,
        samples: []
      };
      this.#showGuardAlert('Sensores activos. Sostén el teléfono quieto un instante (auto-calibrando)...', 'info');
    } else {
      this.controller.setSensorHealthy(false, res.message);
      this.#showGuardAlert(res.message, 'warning');
    }
  }

  #startCalibrationCapture() {
    if (!this.latestRawOrientation) {
      this.#showGuardAlert('Primero activa los sensores (o el simulador local) antes de calibrar.', 'warning');
      return;
    }
    // Desarma brevemente mientras promedia 10 muestras estables tras el toque en pantalla
    if (this.controller.getState().armed) {
      this.controller.setHoldActive(false);
    }

    if (this.simulatorRunning) {
      const calRes = this.orientationEngine.calibrateFromSamples([this.latestRawOrientation]);
      if (calRes.ok) this.#finishCalibration(calRes);
      return;
    }

    this.calibCapture = {
      active: true,
      settleUntilMs: performance.now() + this.calibSettleMs,
      samples: []
    };
    this.#showGuardAlert('Calibrando... mantén quieto el teléfono medio segundo.', 'info');
  }

  #finishCalibration(calRes) {
    this.calibCapture = { active: false, settleUntilMs: 0, samples: [] };
    this.controller.setCalibrated(true);
    this.shakeEngine.reset();
    this.latestOrientationEval = this.orientationEngine.evaluate(this.latestRawOrientation);
    this.#renderTelemetry(this.latestRawOrientation, this.latestOrientationEval, null);
    this.#showGuardAlert(
      `Calibración precisa lista (${calRes.samplesUsed} muestras). Ya puedes activar "Armar envío IMU".`,
      'success'
    );
    this.onAppLog?.(
      `[IMU CALIBRADO] ${calRes.samplesUsed} muestras (a=${calRes.calibration.alpha.toFixed(1)}°, b=${calRes.calibration.beta.toFixed(1)}°, g=${calRes.calibration.gamma.toFixed(1)}°).`
    );
  }

  #resetCalibration() {
    this.calibCapture = { active: false, settleUntilMs: 0, samples: [] };
    this.orientationEngine.resetCalibration();
    this.shakeEngine.reset();
    this.controller.setCalibrated(false);
    this.#showGuardAlert('Calibración reiniciada. Pulsa "Calibrar" nuevamente.', 'warning');
  }

  #onOrientationSample(sample) {
    this.latestRawOrientation = sample;
    this.controller.setSensorHealthy(true);

    if (this.calibCapture.active) {
      if (sample.nowMs >= this.calibCapture.settleUntilMs) {
        this.calibCapture.samples.push(sample);
        if (this.calibCapture.samples.length >= this.calibTargetSamples) {
          const calRes = this.orientationEngine.calibrateFromSamples(this.calibCapture.samples);
          if (calRes.ok) this.#finishCalibration(calRes);
        }
      }
      this.#renderTelemetry(sample, this.latestOrientationEval, null);
      return;
    }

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

    if (!this.calibCapture.active && this.latestOrientationEval) {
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
  }

  #onSensorError(err) {
    this.controller.setSensorHealthy(false, err.message);
    this.#showGuardAlert(err.message, 'danger');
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
      if (!this.controller.getState().calibrated && this.latestRawOrientation) {
        const calRes = this.orientationEngine.calibrateFromSamples([this.latestRawOrientation]);
        if (calRes.ok) this.#finishCalibration(calRes);
      }
      this.simTickTimer = window.setInterval(() => this.#emitSimulatedFrame(), 80);
    } else {
      this.els.simControlsBox?.classList.add('d-none');
      this.controller.setSimulatorActive(false);
      if (!this.sensors.active) {
        this.controller.setSensorHealthy(false, 'Simulador apagado');
      }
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
    const peak = sign * (th + 2.5);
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

    emitPulse(peak, t0);
    setTimeout(() => emitPulse(brake, t0 + 160), 160);
    setTimeout(() => emitPulse(0, t0 + 260), 260);
  }

  async #handleDispatch(packet) {
    this.onMotionPreview?.({
      comando: packet.nombre,
      codigo: packet.codigo,
      origen: packet.origen || 'IMU_GIROSCOPIO',
      durationMs: 3000,
      isLive: packet.mode === 'LIVE'
    });

    if (packet.mode === 'SIMULATION') {
      if (this.els.outLastSync) {
        this.els.outLastSync.textContent = `Simulación local: ${packet.nombre} (cambia a Envío Real AWS para registrar en Monitoreo).`;
      }
      return;
    }

    if (packet.id_comando === null || packet.id_comando === undefined) {
      this.controller.disarmAndStop('CMD_SIN_ID_CATALOGO');
      return;
    }

    try {
      if (this.onExecuteCommand) {
        await this.onExecuteCommand({
          id_comando: packet.id_comando,
          codigo: packet.codigo,
          nombre: packet.nombre,
          origen: packet.origen,
          sourceLabel: 'IMU'
        });
      }
      if (this.els.outLastSync) {
        this.els.outLastSync.textContent = `Registrado en Control y Monitoreo: ${packet.nombre} (Cód: ${packet.codigo}).`;
      }
    } catch (err) {
      this.#showGuardAlert(`Error al registrar movimiento: ${err?.message || err}`, 'danger');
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
    const tracksDz = Number(this.els.rngTracksDz?.value || 12);
    const tracksTh = Math.max(tracksDz + 4, Number(this.els.rngTracksTh?.value || 22));
    const cabinDz = Number(this.els.rngCabinDz?.value || 22);
    const cabinTh = Math.max(cabinDz + 5, Number(this.els.rngCabinTh?.value || 40));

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
      thresholdMs2: Number(this.els.rngShakeTh?.value || 7.5),
      maxWindowMs: Number(this.els.rngShakeWin?.value || 360),
      lockoutMs: Number(this.els.rngShakeLock?.value || 900)
    });
    this.controller.updateTimings({
      stabilityMs: Number(this.els.rngStability?.value || 220),
      shakePulseMs: Number(this.els.rngShakePulse?.value || 600)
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
      if (this.els.outLiveGesture) {
        this.els.outLiveGesture.textContent = oriEval.gesture;
      }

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
      if (motionInfo.shakeEval && motionInfo.shakeEval.triggered && this.els.outLiveGesture) {
        this.els.outLiveGesture.textContent = motionInfo.shakeEval.gesture;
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

    const hasChannel = Boolean(state.apiReachable || state.wsConnected);
    this.els.btnModeSim?.classList.toggle('active', !isLive);
    this.els.btnModeLive?.classList.toggle('active', isLive);
    if (this.els.btnModeLive) {
      this.els.btnModeLive.disabled = state.simulatorActive || !hasChannel;
    }

    if (this.els.chkArmed) {
      this.els.chkArmed.checked = Boolean(state.armed);
      this.els.chkArmed.disabled = isLive && !hasChannel;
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
      SUBIR_GARRA: 'Sacudida vertical ARRIBA',
      BAJAR_GARRA: 'Sacudida vertical ABAJO',
      DETENER: 'Neutral / Conflicto / STOP',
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
        'Los sensores del celular requieren HTTPS (GitHub Pages). En PC usa el Simulador Local.',
        'warning'
      );
    } else if (!support.hasDeviceOrientation || !support.hasDeviceMotion) {
      this.#showGuardAlert(
        'Este navegador no expone sensores IMU físicos; usa el Simulador Local en escritorio.',
        'warning'
      );
    }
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
}
