/**
 * Gestión explícita de cámara local (WebRTC getUserMedia).
 * Solo renderiza en <video>/<canvas> locales; nunca graba ni transmite fotogramas.
 */
export class CameraManager {
  constructor() {
    this.stream = null;
    this.videoEl = null;
    this.canvasEl = null;
    this.active = false;
  }

  isActive() {
    return Boolean(this.active && this.stream);
  }

  static checkSupport() {
    if (typeof window !== 'undefined' && window.isSecureContext === false) {
      return {
        ok: false,
        reason: 'La cámara requiere contexto seguro (HTTPS o localhost).'
      };
    }
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      return {
        ok: false,
        reason: 'Este navegador no soporta navigator.mediaDevices.getUserMedia.'
      };
    }
    return { ok: true, reason: null };
  }

  async start(videoEl, canvasEl = null, constraints = null) {
    const support = CameraManager.checkSupport();
    if (!support.ok) {
      throw new Error(support.reason);
    }
    if (!videoEl) {
      throw new Error('Elemento <video> no encontrado para iniciar la cámara.');
    }

    this.stop();
    this.videoEl = videoEl;
    this.canvasEl = canvasEl;

    const mediaConstraints = constraints || {
      video: {
        facingMode: 'user',
        width: { ideal: 640 },
        height: { ideal: 480 }
      },
      audio: false
    };

    try {
      const stream = await navigator.mediaDevices.getUserMedia(mediaConstraints);
      this.stream = stream;
      videoEl.srcObject = stream;
      videoEl.muted = true;
      videoEl.playsInline = true;

      await new Promise((resolve, reject) => {
        if (videoEl.readyState >= 1 && videoEl.videoWidth > 0) {
          resolve();
          return;
        }
        const onLoaded = () => {
          cleanup();
          resolve();
        };
        const onError = () => {
          cleanup();
          reject(new Error('Error al cargar metadatos de video de la cámara.'));
        };
        const cleanup = () => {
          videoEl.removeEventListener('loadedmetadata', onLoaded);
          videoEl.removeEventListener('error', onError);
        };
        videoEl.addEventListener('loadedmetadata', onLoaded);
        videoEl.addEventListener('error', onError);
      });

      await videoEl.play();
      this.syncCanvasSize();
      this.active = true;

      return {
        width: videoEl.videoWidth || 640,
        height: videoEl.videoHeight || 480
      };
    } catch (err) {
      this.stop();
      throw this.#mapCameraError(err);
    }
  }

  syncCanvasSize() {
    if (!this.videoEl || !this.canvasEl) return false;
    const vw = this.videoEl.videoWidth || 640;
    const vh = this.videoEl.videoHeight || 480;
    if (this.canvasEl.width !== vw || this.canvasEl.height !== vh) {
      this.canvasEl.width = vw;
      this.canvasEl.height = vh;
      return true;
    }
    return false;
  }

  stop() {
    if (this.stream) {
      this.stream.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch (_) {}
      });
      this.stream = null;
    }
    if (this.videoEl) {
      try {
        this.videoEl.pause();
      } catch (_) {}
      this.videoEl.srcObject = null;
    }
    if (this.canvasEl) {
      const ctx = this.canvasEl.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, this.canvasEl.width, this.canvasEl.height);
      }
    }
    this.active = false;
  }

  #mapCameraError(err) {
    const name = err?.name || '';
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      return new Error('Permiso de cámara denegado por el usuario.');
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return new Error('No se detectó ninguna cámara disponible en el dispositivo.');
    }
    if (name === 'NotReadableError' || name === 'TrackStartError') {
      return new Error('La cámara está siendo utilizada por otra aplicación.');
    }
    if (name === 'OverconstrainedError') {
      return new Error('La resolución solicitada no es compatible con la cámara.');
    }
    return err instanceof Error ? err : new Error(String(err));
  }
}
