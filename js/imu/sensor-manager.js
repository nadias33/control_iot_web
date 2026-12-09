/**
 * @file sensor-manager.js
 * Adaptador de sensores inerciales del navegador (deviceorientation y devicemotion).
 * Gestiona permisos iOS/Android, contexto seguro HTTPS, tiempo monotónico,
 * estimación de gravedad por filtro paso-bajas cuando acceleration lineal es nula,
 * vigilancia de datos atrasados y limpieza completa de listeners.
 */

export class SensorManager {
    /**
     * @param {{
     *   staleTimeoutMs?: number,
     *   gravityLpfAlpha?: number,
     *   onOrientation?: (sample: object) => void,
     *   onMotion?: (sample: object) => void,
     *   onStale?: (info: object) => void,
     *   onError?: (errInfo: object) => void,
     *   onStatus?: (status: object) => void,
     * }} [options]
     */
    constructor(options = {}) {
        this.staleTimeoutMs = Math.max(400, Number(options.staleTimeoutMs) || 1200);
        this.gravityLpfAlpha = Number(options.gravityLpfAlpha) || 0.8;

        this.onOrientation = typeof options.onOrientation === 'function' ? options.onOrientation : () => {};
        this.onMotion = typeof options.onMotion === 'function' ? options.onMotion : () => {};
        this.onStale = typeof options.onStale === 'function' ? options.onStale : () => {};
        this.onError = typeof options.onError === 'function' ? options.onError : () => {};
        this.onStatus = typeof options.onStatus === 'function' ? options.onStatus : () => {};

        this.active = false;
        this.staleReported = false;
        this.hasReceivedValidOrientation = false;
        this.nullOrientationCount = 0;
        this.lastOrientationMs = 0;
        this.lastMotionMs = 0;
        this.lastOrientationSample = null;

        this.gravity = { initialized: false, x: 0, y: 0, z: 0 };
        this._staleTimer = null;

        this._boundOrientation = (ev) => this._handleOrientation(ev);
        this._boundMotion = (ev) => this._handleMotion(ev);
        this._boundScreenChange = () => this._emitStatus();
    }

    static checkSupport() {
        const hasWindow = typeof window !== 'undefined';
        const isSecureContext = hasWindow ? Boolean(window.isSecureContext) : false;
        const hasDeviceOrientation = hasWindow && 'DeviceOrientationEvent' in window;
        const hasDeviceMotion = hasWindow && 'DeviceMotionEvent' in window;
        const needsOrientationPerm =
            hasDeviceOrientation && typeof window.DeviceOrientationEvent.requestPermission === 'function';
        const needsMotionPerm =
            hasDeviceMotion && typeof window.DeviceMotionEvent.requestPermission === 'function';

        return {
            isSecureContext,
            hasDeviceOrientation,
            hasDeviceMotion,
            requiresPermission: needsOrientationPerm || needsMotionPerm,
        };
    }

    getScreenOrientationAngle() {
        if (typeof window === 'undefined') return 0;
        if (window.screen && window.screen.orientation && typeof window.screen.orientation.angle === 'number') {
            return window.screen.orientation.angle;
        }
        if (typeof window.orientation === 'number') {
            return window.orientation;
        }
        return 0;
    }

    /**
     * Solicita permisos desde un gesto explícito del usuario (iOS 13+) y activa listeners.
     */
    async requestPermissionsAndStart() {
        if (this.active) {
            return { ok: true, reason: 'Sensores ya activos' };
        }

        const support = SensorManager.checkSupport();
        if (!support.isSecureContext) {
            const msg = 'Contexto no seguro: los sensores IMU requieren HTTPS o localhost.';
            this.onError({ code: 'INSECURE_CONTEXT', message: msg });
            return { ok: false, code: 'INSECURE_CONTEXT', message: msg };
        }

        if (!support.hasDeviceOrientation || !support.hasDeviceMotion) {
            const msg = 'Este navegador/dispositivo no expone DeviceOrientationEvent y DeviceMotionEvent.';
            this.onError({ code: 'UNSUPPORTED', message: msg });
            return { ok: false, code: 'UNSUPPORTED', message: msg };
        }

        try {
            if (typeof window.DeviceOrientationEvent.requestPermission === 'function') {
                const res = await window.DeviceOrientationEvent.requestPermission();
                if (res !== 'granted') {
                    const msg = 'Permiso de orientación denegado por el usuario.';
                    this.onError({ code: 'PERMISSION_DENIED', message: msg });
                    return { ok: false, code: 'PERMISSION_DENIED', message: msg };
                }
            }

            if (typeof window.DeviceMotionEvent.requestPermission === 'function') {
                const res = await window.DeviceMotionEvent.requestPermission();
                if (res !== 'granted') {
                    const msg = 'Permiso de acelerómetro/movimiento denegado por el usuario.';
                    this.onError({ code: 'PERMISSION_DENIED', message: msg });
                    return { ok: false, code: 'PERMISSION_DENIED', message: msg };
                }
            }
        } catch (err) {
            const msg = err && err.message ? err.message : 'Error solicitando permisos de sensores.';
            this.onError({ code: 'PERMISSION_ERROR', message: msg });
            return { ok: false, code: 'PERMISSION_ERROR', message: msg };
        }

        this.active = true;
        this.staleReported = false;
        this.hasReceivedValidOrientation = false;
        this.nullOrientationCount = 0;
        this.gravity = { initialized: false, x: 0, y: 0, z: 0 };
        const now = performance.now();
        this.lastOrientationMs = now;
        this.lastMotionMs = now;

        window.addEventListener('deviceorientation', this._boundOrientation, { passive: true });
        window.addEventListener('deviceorientationabsolute', this._boundOrientation, { passive: true });
        window.addEventListener('devicemotion', this._boundMotion, { passive: true });
        if (window.screen && window.screen.orientation && window.screen.orientation.addEventListener) {
            window.screen.orientation.addEventListener('change', this._boundScreenChange);
        }

        this._staleTimer = window.setInterval(() => this._checkStale(), 250);
        this._emitStatus();

        return { ok: true };
    }

    stop() {
        if (typeof window !== 'undefined') {
            window.removeEventListener('deviceorientation', this._boundOrientation);
            window.removeEventListener('deviceorientationabsolute', this._boundOrientation);
            window.removeEventListener('devicemotion', this._boundMotion);
            if (window.screen && window.screen.orientation && window.screen.orientation.removeEventListener) {
                window.screen.orientation.removeEventListener('change', this._boundScreenChange);
            }
            if (this._staleTimer !== null) {
                window.clearInterval(this._staleTimer);
                this._staleTimer = null;
            }
        }
        this.active = false;
        this.staleReported = false;
        this.lastOrientationSample = null;
        this._emitStatus();
    }

    _handleOrientation(event) {
        if (!this.active) return;
        const nowMs = performance.now();
        const beta = event.beta;
        const gamma = event.gamma;
        const hasAlpha = event.alpha !== null && Number.isFinite(event.alpha);
        const alpha = hasAlpha ? event.alpha : 0;

        // Muchos teléfonos Android emiten alpha=null si no tienen brújula o disparan 1-2 eventos iniciales vacíos
        if (beta === null || gamma === null || !Number.isFinite(beta) || !Number.isFinite(gamma)) {
            this.nullOrientationCount += 1;
            if (!this.hasReceivedValidOrientation && this.nullOrientationCount >= 5) {
                this.onError({
                    code: 'NULL_ORIENTATION',
                    message: 'El dispositivo emitió deviceorientation vacío (verifica permisos de sensores en tu navegador).',
                });
            }
            return;
        }

        this.hasReceivedValidOrientation = true;
        this.nullOrientationCount = 0;
        this.lastOrientationMs = nowMs;
        this.staleReported = false;

        const sample = {
            alpha,
            beta,
            gamma,
            hasAlpha,
            absolute: Boolean(event.absolute),
            screenAngle: this.getScreenOrientationAngle(),
            nowMs,
        };
        this.lastOrientationSample = sample;
        this.onOrientation(sample);
    }

    _handleMotion(event) {
        if (!this.active) return;
        const nowMs = performance.now();

        let ax = null;
        let ay = null;
        let az = null;
        let source = 'acceleration';

        const lin = event.acceleration;
        const withG = event.accelerationIncludingGravity;

        if (lin && Number.isFinite(lin.x) && Number.isFinite(lin.y) && Number.isFinite(lin.z)) {
            ax = lin.x;
            ay = lin.y;
            az = lin.z;
        } else if (withG && Number.isFinite(withG.x) && Number.isFinite(withG.y) && Number.isFinite(withG.z)) {
            // Estimación validada de gravedad mediante filtro paso-bajas (LPF IIR)
            source = 'gravity_lpf_estimated';
            const a = this.gravityLpfAlpha;
            if (!this.gravity.initialized) {
                this.gravity = { initialized: true, x: withG.x, y: withG.y, z: withG.z };
            } else {
                this.gravity.x = a * this.gravity.x + (1 - a) * withG.x;
                this.gravity.y = a * this.gravity.y + (1 - a) * withG.y;
                this.gravity.z = a * this.gravity.z + (1 - a) * withG.z;
            }
            ax = withG.x - this.gravity.x;
            ay = withG.y - this.gravity.y;
            az = withG.z - this.gravity.z;
        } else {
            // Ignora frames vacíos de devicemotion sin desarmar la orientación (común al iniciar Chrome en Android)
            return;
        }

        this.lastMotionMs = nowMs;
        this.staleReported = false;

        this.onMotion({
            ax,
            ay,
            az,
            source,
            intervalMs: Number.isFinite(event.interval) ? event.interval : null,
            orientation: this.lastOrientationSample,
            nowMs,
        });
    }

    _checkStale() {
        if (!this.active) return;
        const now = performance.now();
        const ageOrientation = now - this.lastOrientationMs;
        const ageMotion = now - this.lastMotionMs;

        if (ageOrientation > this.staleTimeoutMs && ageMotion > this.staleTimeoutMs) {
            if (!this.staleReported) {
                this.staleReported = true;
                this.onStale({
                    ageOrientationMs: Math.round(ageOrientation),
                    ageMotionMs: Math.round(ageMotion),
                    message: `Sin muestras nuevas de IMU durante más de ${this.staleTimeoutMs} ms.`,
                });
            }
        }
    }

    _emitStatus() {
        this.onStatus({
            active: this.active,
            screenAngle: this.getScreenOrientationAngle(),
            stale: this.staleReported,
        });
    }
}
