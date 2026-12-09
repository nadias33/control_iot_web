import { CONFIG } from '../config.js';
import { wsManager } from '../websocket/wsManager.js';
import { DIMENSION_DEVIATION_TABLE } from '../twin/excavator-spec.js?v=20261208e';
import { ExcavatorKinematicsEngine } from '../twin/kinematics-engine.js?v=20261208e';
import { buildExcavatorModel } from '../twin/excavator-model.js?v=20261208e';

const CAMERA_PRESETS = Object.freeze({
  iso: { pos: [2.15, 1.55, 2.25], target: [0, 0.38, 0.25] },
  compact: { pos: [1.68, 1.15, 1.78], target: [0, 0.42, 0.24] },
  front: { pos: [0, 0.85, 2.85], target: [0, 0.38, 0.15] },
  back: { pos: [0, 0.95, -2.75], target: [0, 0.35, 0.1] },
  left: { pos: [2.75, 0.85, 0.25], target: [0, 0.38, 0.25] },
  right: { pos: [-2.75, 0.85, 0.25], target: [0, 0.38, 0.25] },
  top: { pos: [0.05, 3.35, 0.35], target: [0, 0.25, 0.25] }
});

/**
 * Visor 3D del Gemelo Digital de la excavadora 1/64 "870" (NO. 555-104) integrado en CONTROL.
 * Lazy-load de Three.js + OrbitControls + soporte opcional GLTFLoader, luces, sombras,
 * 6 vistas de cámara, zoom, pantalla completa, FPS y sincronización DEMO/REAL con WSS.
 */
export class TwinView {
  constructor({
    statusPanel = null,
    onLog = null,
    onExecuteCommand = null,
    onGoToMonitoreo = null,
    onActivateModality = null,
    onToggleVoice = null
  } = {}) {
    this.statusPanel = statusPanel;
    this.onAppLog = onLog;
    this.onExecuteCommand = onExecuteCommand;
    this.onGoToMonitoreo = onGoToMonitoreo;
    this.onActivateModality = onActivateModality;
    this.onToggleVoice = onToggleVoice;

    this.els = {};
    this.catalogByName = {};
    this.THREE = null;
    this.scene = null;
    this.camera = null;
    this.renderer = null;
    this.controls = null;
    this.excavator = null;
    this.resizeObserver = null;

    this.isInitialized3D = false;
    this.initPromise = null;
    this.isVisible = false;
    this.activeHostEl = null;
    this.activeTabKey = null;
    this.lastFollowPos = { x: 0, z: 0 };
    this.rafId = null;
    this.lastFrameMs = 0;
    this.fpsFrames = 0;
    this.fpsAccumMs = 0;
    this.apiOk = false;

    this.engine = new ExcavatorKinematicsEngine({
      vehicleId: CONFIG.VEHICLE_ID,
      onStateChange: (snap) => this.#renderEngineState(snap)
    });
  }

  init() {
    this.#cacheElements();
    this.#bindUiEvents();
    this.#bindBackendListeners();
    this.#bindLifecycle();
    this.#renderDeviationTable();
    this.#renderEngineState(this.engine.getSnapshot());
  }

  #cacheElements() {
    const id = (name) => document.getElementById(name);
    this.els = {
      viewRoot: id('viewTwin3D'),
      stageWrap: id('twinStageWrap'),
      canvasHost: id('twinCanvasHost'),
      loadingBox: id('twinLoadingOverlay'),
      errorBox: id('twinErrorBox'),
      guardAlert: id('twinGuardAlert'),

      badgeMode: id('twinBadgeMode'),
      badgeSource: id('twinSourceBadge'),
      badgePoseLabel: id('twinPoseLabel'),
      badgeFps: id('twinBadgeFps'),
      outLastCmd: id('twinOutLastCmd'),
      outTelemetryAngles: id('twinOutAngles'),

      btnModeDemo: id('btnTwinModeDemo'),
      btnModeReal: id('btnTwinModeReal'),
      chkRealArmed: id('chkTwinRealArmed'),
      btnStop: id('btnTwinEmergencyStop'),
      btnResetPose: id('btnTwinResetPose'),
      btnFullscreen: id('btnTwinFullscreen'),
      btnZoomIn: id('btnTwinZoomIn'),
      btnZoomOut: id('btnTwinZoomOut'),
      btnGoMonitoreo: id('btnTwinGoMonitoreo'),
      btnVoiceMickey: id('btnTwinVoiceMickey'),

      camButtons: document.querySelectorAll('#viewTwin3D [data-twin-cam]'),
      cmdButtons: document.querySelectorAll('#viewTwin3D [data-twin-cmd]'),
      deviationBody: id('twinDeviationBody'),

      miniCmdBadges: [
        id('twinMiniCmdControl'),
        id('twinMiniCmdCV'),
        id('twinMiniCmdIMU')
      ].filter(Boolean),
      miniResetButtons: [
        id('btnControlReset3D'),
        id('btnCvReset3D'),
        id('btnImuReset3D')
      ].filter(Boolean),
      syncLightButtons: [
        id('btnControlSyncLight3D'),
        id('btnTwinSyncLight3D')
      ].filter(Boolean),
      syncSoundButtons: [
        id('btnControlSyncSound3D'),
        id('btnTwinSyncSound3D')
      ].filter(Boolean),
      ctrlLightSwitch: document.querySelector('#viewControl .fn-switch[data-cmd-key="LUZ"]'),
      ctrlSoundSwitch: document.querySelector('#viewControl .fn-switch[data-cmd-key="SONIDO"]'),
      ctrlSpeedSwitch: document.querySelector('#viewControl .fn-switch[data-cmd-key="VELOCIDAD"]'),
      ctrlDemoSwitch: document.querySelector('#viewControl .fn-switch[data-cmd-key="DEMO_AUTO"]')
    };
  }

  #bindUiEvents() {
    this.els.btnModeDemo?.addEventListener('click', () => {
      this.engine.setMode('DEMO');
      this.#hideGuardAlert();
    });

    this.els.btnModeReal?.addEventListener('click', () => {
      const res = this.engine.setMode('REAL');
      if (!res.ok) {
        this.#showGuardAlert(res.reason, 'warning');
      } else {
        this.#showGuardAlert(
          'Modo REAL seleccionado (desarmado). Activa el switch "Armar REAL" solo bajo supervisión; la pose 3D es estimada a partir de eventos WSS (sin encoders físicos).',
          'info'
        );
      }
    });

    this.els.chkRealArmed?.addEventListener('change', (e) => {
      const wants = Boolean(e.target.checked);
      const res = this.engine.setRealArmed(wants);
      if (!res.ok) {
        e.target.checked = false;
        this.#showGuardAlert(res.reason, 'warning');
      } else if (wants) {
        this.onActivateModality?.();
        this.#showGuardAlert(
          'REAL armado: los comandos envían POST a AWS y la excavadora 3D se anima únicamente al recibir el evento WSS validado. Verifica watchdog/parada local antes de conectar hardware.',
          'warning'
        );
      } else {
        this.#hideGuardAlert();
      }
    });

    this.els.btnStop?.addEventListener('click', () => this.triggerPriorityStop('BOTON_STOP_3D'));
    this.els.btnResetPose?.addEventListener('click', () => this.resetPoseAndCamera('iso'));
    this.els.miniResetButtons.forEach((btn) => {
      btn.addEventListener('click', () => this.resetPoseAndCamera('compact'));
    });
    this.els.syncLightButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextOn = this.engine.toggleLightLocalOnly();
        this.excavator?.updateFromPose(this.engine.getSnapshot().pose);
        this.onAppLog?.(`[3D LUZ] Estado visual sincronizado localmente: ${nextOn ? 'ENCENDIDA' : 'APAGADA'} (sin enviar al carro físico).`);
      });
    });
    this.els.syncSoundButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextOn = this.engine.toggleSoundLocalOnly();
        this.excavator?.updateFromPose(this.engine.getSnapshot().pose);
        this.onAppLog?.(`[3D SONIDO] Estado visual sincronizado localmente: ${nextOn ? 'ENCENDIDO' : 'APAGADO'} (sin enviar al carro físico).`);
      });
    });

    this.els.btnFullscreen?.addEventListener('click', () => this.#toggleFullscreen());
    this.els.btnZoomIn?.addEventListener('click', () => this.#zoomCamera(0.82));
    this.els.btnZoomOut?.addEventListener('click', () => this.#zoomCamera(1.22));
    this.els.btnGoMonitoreo?.addEventListener('click', () => this.onGoToMonitoreo?.());
    this.els.btnVoiceMickey?.addEventListener('click', () => this.onToggleVoice?.());

    this.els.camButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const preset = btn.getAttribute('data-twin-cam');
        if (preset) this.#applyCameraPreset(preset);
      });
    });

    this.els.cmdButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const cmd = btn.getAttribute('data-twin-cmd');
        if (cmd) this.#handlePadCommand(cmd);
      });
    });
  }

  #bindBackendListeners() {
    if (this.statusPanel?.onHealthChange) {
      this.statusPanel.onHealthChange((st) => {
        this.apiOk = Boolean(st.apiOk);
        this.#onWsStatus(st.wsStatus === 'ONLINE');
      });
    } else {
      wsManager.onStatusChange((status) => {
        this.#onWsStatus(status === 'ONLINE');
      });
    }

    // Escucha SIEMPRE los eventos WSS válidos de TODAS las entradas (Joystick, Gestos CV, Giroscopio IMU, Voz Mickey y Demos)
    const forwardWss = (type, payload) => {
      const res = this.engine.applyWssEvent(type, payload, Date.now());
      if (res.applied && this.excavator) {
        this.excavator.updateFromPose(this.engine.getSnapshot().pose);
      }
    };

    wsManager.on('ESTADO_INICIAL', (p) => forwardWss('ESTADO_INICIAL', p));
    wsManager.on('MOVIMIENTO_INDIVIDUAL', (p) => forwardWss('MOVIMIENTO_INDIVIDUAL', p));
    wsManager.on('DEMO_INICIO', (p) => forwardWss('DEMO_INICIO', p));
    wsManager.on('DEMO_MOVIMIENTO', (p) => forwardWss('DEMO_MOVIMIENTO', p));
    wsManager.on('DEMO_FIN', (p) => forwardWss('DEMO_FIN', p));
    wsManager.on('DEMO_CANCELADA', (p) => forwardWss('DEMO_CANCELADA', p));
  }

  #bindLifecycle() {
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.#stopRenderLoop();
        if (this.engine.getSnapshot().realArmed) {
          this.triggerPriorityStop('PANTALLA_OCULTA_3D');
        }
      } else if (this.isVisible && this.isInitialized3D) {
        this.#startRenderLoop();
      }
    });

    window.addEventListener('keydown', (e) => {
      if (!this.isVisible || this.activeTabKey !== 'TWIN') return;
      const tag = (e.target?.tagName || '').toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'Escape' || e.code === 'Space') {
        e.preventDefault();
        this.triggerPriorityStop(`ATAJO_${e.code}_3D`);
      }
    });
  }

  setCatalog(commandsList = []) {
    const map = {};
    (Array.isArray(commandsList) ? commandsList : []).forEach((item) => {
      if (!item || item.activo === false) return;
      const norm = String(item.nombre || '').trim().toUpperCase().replace(/[\s-]+/g, '_');
      map[norm] = {
        id_comando: Number(item.id_comando),
        codigo: Number(item.codigo),
        nombre: String(item.nombre)
      };
    });
    this.catalogByName = map;
  }

  onVehicleChanged(vehicleId) {
    this.engine.setVehicleId(vehicleId);
  }

  async onEnterTab() {
    await this.mountInHost(this.els.canvasHost, 'TWIN');
  }

  onLeaveTab() {
    if (this.engine.getSnapshot().realArmed) {
      this.engine.setRealArmed(false);
    }
    this.unmountPause();
  }

  /**
   * Monta el único canvas WebGL compartido dentro del contenedor visible
   * (Control, Gestos CV, Giroscopio IMU o Vista 3D completa) para ver la excavadora
   * moverse en vivo a la par de la excavadora física sin duplicar contextos WebGL.
   */
  async mountInHost(hostEl, tabKey = 'CONTROL') {
    if (!hostEl) {
      this.unmountPause();
      return;
    }

    const prevTab = this.activeTabKey;
    this.activeHostEl = hostEl;
    this.activeTabKey = tabKey;
    this.isVisible = true;

    const ok = await this.#ensureSceneInitialized(hostEl);
    if (!ok || !this.isVisible || this.activeHostEl !== hostEl || !this.renderer) {
      return;
    }

    if (this.renderer.domElement.parentElement !== hostEl) {
      hostEl.replaceChildren(this.renderer.domElement);
    }

    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver.observe(hostEl);
    }

    // Ajusta el encuadre óptimo entre dock compacto y estudio 3D completo
    const wasFull = prevTab === 'TWIN';
    const isFull = tabKey === 'TWIN';
    if (prevTab !== tabKey && (wasFull !== isFull || prevTab === null)) {
      this.#applyCameraPreset(isFull ? 'iso' : 'compact');
    }

    this.#handleResize();
    this.#startRenderLoop();
  }

  unmountPause() {
    this.isVisible = false;
    this.#stopRenderLoop();
  }

  resetPoseAndCamera(preset = null) {
    this.engine.resetPose();
    this.lastFollowPos = { x: 0, z: 0 };
    const targetPreset = preset || (this.activeTabKey === 'TWIN' ? 'iso' : 'compact');
    this.#applyCameraPreset(targetPreset);
  }

  /**
   * Refleja de inmediato en el modelo 3D cualquier orden disparada desde Joysticks,
   * Switches, Voz Mickey, Gestos CV o Giroscopio IMU.
   */
  mirrorCommand({ comando, codigo, origen = 'CONTROL', durationMs = 3000, isLive = false } = {}) {
    const res = this.engine.applyLiveMirrorCommand(
      { comando, codigo, origen, durationMs, isLive },
      Date.now()
    );
    if (res.applied && this.excavator) {
      this.excavator.updateFromPose(this.engine.getSnapshot().pose);
    }
    return res;
  }

  /**
   * Notifica un evento de movimiento disparado desde cualquier otra entrada (Joystick, CV, IMU, Voz)
   * para mantener sincronizado el Gemelo 3D cuando está en modo REAL.
   */
  notifyExternalWssSync() {
    const snap = this.engine.getSnapshot();
    if (snap.wsConnected && snap.mode === 'DEMO') {
      // No interfiere con pruebas DEMO locales del usuario
    }
  }

  async #onWsStatus(isOnline) {
    const prevArmed = this.engine.getSnapshot().realArmed;
    this.engine.setWsConnected(isOnline);
    if (!isOnline && prevArmed) {
      this.#showGuardAlert(
        'WSS perdido: Gemelo 3D desarmado con parada visual inmediata. Intentando confirmar STOP por REST...',
        'danger'
      );
      if (this.apiOk && this.onExecuteCommand) {
        const stopId = this.catalogByName.DETENER?.id_comando ?? CONFIG.COMANDOS.DETENER;
        try {
          await this.onExecuteCommand({
            id_comando: stopId,
            codigo: 9,
            nombre: 'DETENER',
            origen: 'TWIN3D_WSS_LOSS_STOP',
            sourceLabel: '3D'
          });
        } catch (_) {
          this.#showGuardAlert(
            'ADVERTENCIA: WSS desconectado y no se pudo confirmar STOP por REST. Verifique el vehículo físicamente.',
            'danger'
          );
        }
      } else {
        this.#showGuardAlert(
          'ADVERTENCIA: Sin conectividad WSS ni REST para confirmar STOP en el servidor.',
          'danger'
        );
      }
    }
  }

  async #handlePadCommand(cmdName) {
    const snap = this.engine.getSnapshot();
    if (snap.mode === 'DEMO') {
      this.engine.applyDemoCommand(cmdName);
      this.onAppLog?.(`[3D DEMO] ${cmdName} (simulación local sin escritura RDS).`);
      return;
    }

    // Modo REAL: exige estar armado explícitamente y no anima hasta recibir el evento WSS
    if (!snap.realArmed) {
      this.#showGuardAlert('En modo REAL debes activar primero el switch "Armar REAL".', 'warning');
      return;
    }

    const entry = this.catalogByName[cmdName] || {
      id_comando: CONFIG.COMANDOS[cmdName],
      codigo: CONFIG.COMANDOS[cmdName],
      nombre: cmdName
    };
    if (!entry.id_comando) {
      this.#showGuardAlert(`Comando ${cmdName} no disponible en el catálogo activo.`, 'danger');
      return;
    }

    this.onActivateModality?.();
    try {
      await this.onExecuteCommand?.({
        id_comando: entry.id_comando,
        codigo: entry.codigo,
        nombre: entry.nombre,
        origen: `TWIN3D_${entry.nombre}`.slice(0, 30),
        sourceLabel: '3D'
      });
    } catch (err) {
      this.engine.setRealArmed(false);
      this.#showGuardAlert(`Error REST en modo REAL (desarmado): ${err?.message || err}`, 'danger');
    }
  }

  async triggerPriorityStop(reason = 'STOP_3D') {
    const wasReal = this.engine.getSnapshot().mode === 'REAL';
    this.engine.setRealArmed(false);
    this.engine.stopMotion(reason);
    this.onAppLog?.(`[3D STOP] Parada prioritaria (${reason}).`);

    if (wasReal && this.apiOk && this.onExecuteCommand) {
      const stopId = this.catalogByName.DETENER?.id_comando ?? CONFIG.COMANDOS.DETENER;
      try {
        await this.onExecuteCommand({
          id_comando: stopId,
          codigo: 9,
          nombre: 'DETENER',
          origen: 'TWIN3D_STOP_DIRECTO',
          sourceLabel: '3D'
        });
      } catch (_) {
        this.#showGuardAlert('Parada visual aplicada, pero el servidor REST no confirmó STOP.', 'danger');
      }
    }
  }

  async #ensureSceneInitialized(initialHost = null) {
    if (this.isInitialized3D) return true;
    if (this.initPromise) return this.initPromise;

    const host = initialHost || this.activeHostEl || this.els.canvasHost;
    if (!host) return false;

    this.els.loadingBox?.classList.remove('d-none');
    this.els.errorBox?.classList.add('d-none');

    this.initPromise = (async () => {
      try {
        const [THREE, orbitMod] = await Promise.all([
          import('three'),
          import('three/addons/controls/OrbitControls.js')
        ]);
        this.THREE = THREE;
        const { OrbitControls } = orbitMod;

        const targetHost = this.activeHostEl || host;
        const width = Math.max(targetHost.clientWidth || 300, 120);
        const height = Math.max(targetHost.clientHeight || 140, 96);

        this.scene = new THREE.Scene();
        this.scene.background = new THREE.Color(0x07101f);
        this.scene.fog = new THREE.Fog(0x07101f, 7, 16);

        this.camera = new THREE.PerspectiveCamera(42, width / height, 0.05, 40);
        const initPreset = this.activeTabKey === 'TWIN' ? CAMERA_PRESETS.iso : CAMERA_PRESETS.compact;
        this.camera.position.set(...initPreset.pos);

        this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
        this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        this.renderer.setSize(width, height);
        this.renderer.shadowMap.enabled = true;
        this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
        this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
        this.renderer.toneMappingExposure = 1.12;

        targetHost.replaceChildren(this.renderer.domElement);

        // Iluminación PBR balanceada + sombras reales
        const hemi = new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 1.15);
        this.scene.add(hemi);

        const dirLight = new THREE.DirectionalLight(0xffffff, 1.75);
        dirLight.position.set(3.5, 5.2, 3.2);
        dirLight.castShadow = true;
        dirLight.shadow.mapSize.width = 1024;
        dirLight.shadow.mapSize.height = 1024;
        dirLight.shadow.camera.near = 0.5;
        dirLight.shadow.camera.far = 16;
        const d = 4.2;
        dirLight.shadow.camera.left = -d;
        dirLight.shadow.camera.right = d;
        dirLight.shadow.camera.top = d;
        dirLight.shadow.camera.bottom = -d;
        dirLight.shadow.bias = -0.0005;
        this.scene.add(dirLight);

        const rimLight = new THREE.DirectionalLight(0x38bdf8, 0.55);
        rimLight.position.set(-3.2, 2.4, -2.8);
        this.scene.add(rimLight);

        // Suelo industrial con recepción de sombras y cuadrícula métrica (1 cuadro = 10 cm reales a 1/64)
        const floor = new THREE.Mesh(
          new THREE.PlaneGeometry(14, 14),
          new THREE.MeshStandardMaterial({ color: 0x0f1a2c, roughness: 0.88, metalness: 0.08 })
        );
        floor.rotation.x = -Math.PI / 2;
        floor.receiveShadow = true;
        this.scene.add(floor);

        const grid = new THREE.GridHelper(10, 20, 0x38bdf8, 0x1e3a5f);
        grid.position.y = 0.002;
        this.scene.add(grid);

        // Modelo 3D fiel de la excavadora 1/64 "970 TOP"
        this.excavator = buildExcavatorModel(THREE);
        this.scene.add(this.excavator.root);
        const snap = this.engine.getSnapshot();
        this.excavator.updateFromPose(snap.pose);
        this.lastFollowPos = { x: snap.pose.x, z: snap.pose.z };

        // OrbitControls con damping y límites cómodos para móvil/escritorio
        this.controls = new OrbitControls(this.camera, this.renderer.domElement);
        this.controls.enableDamping = true;
        this.controls.dampingFactor = 0.08;
        this.controls.minDistance = 1.05;
        this.controls.maxDistance = 7.5;
        this.controls.maxPolarAngle = Math.PI / 2 - 0.04;
        this.controls.target.set(
          snap.pose.x + initPreset.target[0],
          initPreset.target[1],
          snap.pose.z + initPreset.target[2]
        );
        this.controls.update();

        if (typeof ResizeObserver !== 'undefined') {
          this.resizeObserver = new ResizeObserver(() => this.#handleResize());
          this.resizeObserver.observe(targetHost);
        }
        window.addEventListener('resize', () => this.#handleResize());

        this.isInitialized3D = true;
        this.els.loadingBox?.classList.add('d-none');
        this.onAppLog?.('[3D OK] Excavadora 3D 1/64 "970 TOP" lista en vivo.');
        return true;
      } catch (err) {
        this.els.loadingBox?.classList.add('d-none');
        const errText = `No se pudo iniciar WebGL/Three.js: ${err?.message || 'Error de gráficos 3D'}`;
        if (this.els.errorBox) {
          this.els.errorBox.textContent = errText;
          this.els.errorBox.classList.remove('d-none');
        }
        if (this.activeHostEl && this.activeHostEl !== this.els.canvasHost) {
          const msgDiv = document.createElement('div');
          msgDiv.className = 'twin-dock-placeholder text-warning px-2 text-center';
          msgDiv.textContent = errText;
          this.activeHostEl.replaceChildren(msgDiv);
        }
        this.onAppLog?.(`[3D ERROR] ${err?.message || err}`);
        return false;
      } finally {
        this.initPromise = null;
      }
    })();

    return this.initPromise;
  }

  #startRenderLoop() {
    if (this.rafId !== null || !this.isInitialized3D) return;
    this.lastFrameMs = performance.now();
    this.fpsFrames = 0;
    this.fpsAccumMs = 0;

    const tick = (nowMs) => {
      if (!this.isVisible) {
        this.rafId = null;
        return;
      }
      const dtMs = Math.max(0, nowMs - this.lastFrameMs);
      this.lastFrameMs = nowMs;

      const snap = this.engine.step(dtMs / 1000);
      this.excavator?.updateFromPose(snap.pose);

      // Seguimiento suave del desplazamiento para que la excavadora nunca salga de cuadro
      if (this.controls && this.camera) {
        const dx = snap.pose.x - this.lastFollowPos.x;
        const dz = snap.pose.z - this.lastFollowPos.z;
        if (Math.abs(dx) > 1e-6 || Math.abs(dz) > 1e-6) {
          this.camera.position.x += dx;
          this.camera.position.z += dz;
          this.controls.target.x += dx;
          this.controls.target.z += dz;
          this.lastFollowPos.x = snap.pose.x;
          this.lastFollowPos.z = snap.pose.z;
        }
        this.controls.update();
      }
      if (this.renderer && this.scene && this.camera) {
        this.renderer.render(this.scene, this.camera);
      }

      this.fpsFrames += 1;
      this.fpsAccumMs += dtMs;
      if (this.fpsAccumMs >= 500) {
        const fps = Math.round((this.fpsFrames * 1000) / this.fpsAccumMs);
        if (this.els.badgeFps) this.els.badgeFps.textContent = `${fps} FPS`;
        this.#renderAnglesHud(snap.pose);
        this.fpsFrames = 0;
        this.fpsAccumMs = 0;
      }

      this.rafId = window.requestAnimationFrame(tick);
    };
    this.rafId = window.requestAnimationFrame(tick);
  }

  #stopRenderLoop() {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  #handleResize() {
    const host = this.activeHostEl || this.els.canvasHost;
    if (!this.renderer || !this.camera || !host) return;
    const w = Math.max(host.clientWidth || 280, 120);
    const h = Math.max(host.clientHeight || 130, 96);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  #applyCameraPreset(presetName) {
    const p = CAMERA_PRESETS[presetName] || CAMERA_PRESETS.iso;
    if (!this.camera || !this.controls) return;
    const pose = this.engine.getSnapshot().pose;
    this.lastFollowPos = { x: pose.x, z: pose.z };
    this.camera.position.set(pose.x + p.pos[0], p.pos[1], pose.z + p.pos[2]);
    this.controls.target.set(pose.x + p.target[0], p.target[1], pose.z + p.target[2]);
    this.controls.update();
  }

  #zoomCamera(factor) {
    if (!this.camera || !this.controls || !this.THREE) return;
    const offset = this.camera.position.clone().sub(this.controls.target);
    const nextLen = Math.min(7.5, Math.max(1.15, offset.length() * factor));
    offset.setLength(nextLen);
    this.camera.position.copy(this.controls.target).add(offset);
    this.controls.update();
  }

  async #toggleFullscreen() {
    const el = this.els.stageWrap;
    if (!el) return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (el.requestFullscreen) {
        await el.requestFullscreen();
      }
    } catch (_) {}
  }

  syncVoiceButtonState(listening, awake = false) {
    const btn = this.els.btnVoiceMickey;
    if (!btn) return;
    btn.classList.toggle('btn-danger', listening && !awake);
    btn.classList.toggle('btn-success', listening && awake);
    btn.classList.toggle('btn-outline-info', !listening);
    btn.textContent = listening
      ? (awake ? 'Mickey te escucha...' : 'Apagar Mickey (Voz)')
      : 'Hablar con Mickey';
  }

  #classifyOriginLabel(originStr) {
    const o = String(originStr || '').toUpperCase();
    if (o.startsWith('IMU')) return ['Entrada: Giroscopio IMU', 'bg-primary'];
    if (o.startsWith('CV')) return ['Entrada: Manos CV', 'bg-success'];
    if (o.startsWith('VOZ')) return ['Entrada: Voz Mickey', 'bg-info text-dark'];
    if (o.startsWith('JOY') || o.startsWith('CONTROL')) return ['Entrada: Joystick / Control', 'bg-warning text-dark'];
    if (o.startsWith('TWIN3D')) return ['Entrada: Panel 3D', 'bg-danger'];
    if (o.startsWith('DEMO')) return ['Entrada: DEMO Local', 'bg-secondary'];
    return ['Sincronizado WSS (Todas)', 'bg-dark border border-info text-info'];
  }

  #renderEngineState(snap) {
    if (!this.els) return;
    const isReal = snap.mode === 'REAL';
    if (this.els.badgeMode) {
      this.els.badgeMode.textContent = isReal
        ? (snap.realArmed ? 'REAL ARMADO (WSS)' : 'REAL (DESARMADO)')
        : 'DEMO LOCAL · ESPEJO WSS';
      this.els.badgeMode.className = isReal
        ? (snap.realArmed ? 'badge bg-danger text-white' : 'badge bg-warning text-dark')
        : 'badge bg-info text-dark';
    }

    if (this.els.badgeSource) {
      const [srcLabel, srcCls] = this.#classifyOriginLabel(snap.activeOrigin);
      this.els.badgeSource.textContent = srcLabel;
      this.els.badgeSource.className = `badge ${srcCls}`;
    }

    if (this.els.badgePoseLabel) {
      this.els.badgePoseLabel.textContent = snap.poseStatusLabel;
    }

    if (this.els.outLastCmd) {
      this.els.outLastCmd.textContent = `${snap.activeCommand} · ${snap.activeOrigin}`;
    }

    const moving = snap.activeCommand !== 'DETENER';
    this.els.miniCmdBadges?.forEach((badge) => {
      badge.textContent = snap.activeCommand;
      badge.className = moving
        ? 'badge bg-info text-dark font-monospace'
        : 'badge bg-dark border border-secondary text-secondary font-monospace';
    });

    const lightOn = Boolean(snap.pose?.lightOn);
    this.els.syncLightButtons?.forEach((btn) => {
      const isCompact = btn.id === 'btnControlSyncLight3D';
      btn.textContent = isCompact
        ? (lightOn ? 'Luz: ON' : 'Luz: OFF')
        : (lightOn ? 'Luz 3D: ON' : 'Luz 3D: OFF');
      btn.className = lightOn
        ? `btn btn-warning btn-sm py-0 ${isCompact ? 'px-1' : 'px-2'} text-dark fw-bold`
        : `btn btn-outline-secondary btn-sm py-0 ${isCompact ? 'px-1' : 'px-2'}`;
    });
    if (this.els.ctrlLightSwitch) {
      this.els.ctrlLightSwitch.classList.toggle('is-on', lightOn);
    }

    const soundOn = Boolean(snap.pose?.soundOn);
    this.els.syncSoundButtons?.forEach((btn) => {
      const isCompact = btn.id === 'btnControlSyncSound3D';
      btn.textContent = isCompact
        ? (soundOn ? 'Son: ON' : 'Son: OFF')
        : (soundOn ? 'Sonido 3D: ON' : 'Sonido 3D: OFF');
      btn.className = soundOn
        ? `btn btn-info btn-sm py-0 ${isCompact ? 'px-1' : 'px-2'} text-dark fw-bold`
        : `btn btn-outline-secondary btn-sm py-0 ${isCompact ? 'px-1' : 'px-2'}`;
    });
    if (this.els.ctrlSoundSwitch) {
      this.els.ctrlSoundSwitch.classList.toggle('is-on', soundOn);
    }
    if (this.els.ctrlSpeedSwitch) {
      this.els.ctrlSpeedSwitch.classList.toggle('is-on', Boolean(snap.pose?.highSpeed));
    }

    if (this.els.ctrlDemoSwitch) {
      this.els.ctrlDemoSwitch.classList.toggle('is-on', Boolean(snap.demoSequenceActive));
    }

    this.els.btnModeDemo?.classList.toggle('active', !isReal);
    this.els.btnModeReal?.classList.toggle('active', isReal);
    if (this.els.btnModeReal) {
      this.els.btnModeReal.disabled = !snap.wsConnected;
    }
    if (this.els.chkRealArmed) {
      this.els.chkRealArmed.checked = Boolean(snap.realArmed);
      this.els.chkRealArmed.disabled = !isReal || !snap.wsConnected;
    }

    this.#renderAnglesHud(snap.pose);
  }

  #renderAnglesHud(pose) {
    if (!this.els.outTelemetryAngles || !pose) return;
    const deg = (r) => `${Math.round((r * 180) / Math.PI)}°`;
    this.els.outTelemetryAngles.textContent =
      `Cabina: ${deg(pose.cabinYawRad)} · Brazo: ${deg(pose.boomPitchRad)} · Secundario: ${deg(pose.stickPitchRad)} · Cucharón: ${deg(pose.bucketPitchRad)} · Luz: ${pose.lightOn ? 'ON' : 'OFF'} · Sonido: ${pose.soundOn ? 'ON' : 'OFF'} · Vel: ${pose.highSpeed ? 'ALTA' : 'NORMAL'}`;
  }

  #renderDeviationTable() {
    const tbody = this.els.deviationBody;
    if (!tbody) return;
    tbody.replaceChildren();

    DIMENSION_DEVIATION_TABLE.forEach((row) => {
      const tr = document.createElement('tr');
      const tdParte = document.createElement('td');
      tdParte.textContent = row.parte;

      const tdEst = document.createElement('td');
      tdEst.textContent = String(row.estimadoMm);

      const tdMod = document.createElement('td');
      tdMod.textContent = String(row.modelo3dMm);

      const tdFis = document.createElement('td');
      tdFis.textContent = row.medidoFisicoMm === null ? 'Pendiente (regla)' : String(row.medidoFisicoMm);

      const tdEstado = document.createElement('td');
      tdEstado.textContent = row.estado;

      tr.appendChild(tdParte);
      tr.appendChild(tdEst);
      tr.appendChild(tdMod);
      tr.appendChild(tdFis);
      tr.appendChild(tdEstado);
      tbody.appendChild(tr);
    });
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
