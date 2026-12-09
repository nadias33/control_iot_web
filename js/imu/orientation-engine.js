/**
 * @file orientation-engine.js
 * Motor puro de interpretación de orientación (alpha, beta, gamma).
 * Independiente de DOM, navegador y red (SRP / OCP / DIP).
 */

export const DEFAULT_ORIENTATION_OPTIONS = Object.freeze({
    tracksDeadzoneDeg: 18,
    tracksThresholdDeg: 32,
    tracksHysteresisDeg: 6,
    cabinDeadzoneDeg: 24,
    cabinThresholdDeg: 42,
    cabinHysteresisDeg: 8,
    emaAlpha: 0.18,
    invertBeta: false,
    invertGamma: false,
    invertAlpha: false,
});

function isFiniteNumber(value) {
    return typeof value === 'number' && Number.isFinite(value);
}

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

/**
 * Diferencia angular circular con signo más corta en (-180, 180].
 * Maneja correctamente el cruce 359° <-> 0° sin saltos discontinuos.
 * @param {number} current
 * @param {number} reference
 * @returns {number}
 */
export function circularDeltaDeg(current, reference) {
    if (!isFiniteNumber(current) || !isFiniteNumber(reference)) {
        return NaN;
    }
    let delta = ((current - reference) % 360 + 540) % 360 - 180;
    if (delta === -180) {
        delta = 180;
    }
    return delta;
}

/**
 * Reasigna los ejes locales beta (cabeceo) y gamma (alabeo) según la rotación de pantalla
 * (0°, 90°, 180°, 270°) para mantener consistente "adelante/atrás" e "izquierda/derecha".
 * @param {number} beta
 * @param {number} gamma
 * @param {number} screenAngle
 * @returns {{ pitch: number, roll: number, normalizedAngle: number }}
 */
export function remapAnglesByScreenOrientation(beta, gamma, screenAngle = 0) {
    const normalized = ((Math.round((Number(screenAngle) || 0) / 90) * 90) % 360 + 360) % 360;
    switch (normalized) {
        case 90:
            return { pitch: -gamma, roll: beta, normalizedAngle: 90 };
        case 180:
            return { pitch: -beta, roll: -gamma, normalizedAngle: 180 };
        case 270:
            return { pitch: gamma, roll: -beta, normalizedAngle: 270 };
        case 0:
        default:
            return { pitch: beta, roll: gamma, normalizedAngle: 0 };
    }
}

export class OrientationEngine {
    /**
     * @param {Partial<typeof DEFAULT_ORIENTATION_OPTIONS>} [options]
     */
    constructor(options = {}) {
        this.options = { ...DEFAULT_ORIENTATION_OPTIONS, ...options };
        this.calibration = {
            calibrated: false,
            alpha: 0,
            beta: 0,
            gamma: 0,
            screenAngle: 0,
        };
        this.filtered = {
            initialized: false,
            alpha: 0,
            beta: 0,
            gamma: 0,
        };
        this.activeAxis = null; // 'tracks_beta' | 'tracks_gamma' | 'cabin_alpha' | null
    }

    updateOptions(partial = {}) {
        const next = { ...this.options, ...partial };
        next.tracksDeadzoneDeg = clamp(Number(next.tracksDeadzoneDeg) || 18, 4, 40);
        next.tracksThresholdDeg = clamp(
            Math.max(Number(next.tracksThresholdDeg) || 32, next.tracksDeadzoneDeg + 4),
            10,
            65
        );
        next.tracksHysteresisDeg = clamp(Number(next.tracksHysteresisDeg) || 6, 0, 14);
        next.cabinDeadzoneDeg = clamp(Number(next.cabinDeadzoneDeg) || 24, 5, 50);
        next.cabinThresholdDeg = clamp(
            Math.max(Number(next.cabinThresholdDeg) || 42, next.cabinDeadzoneDeg + 5),
            12,
            80
        );
        next.cabinHysteresisDeg = clamp(Number(next.cabinHysteresisDeg) || 8, 0, 15);
        next.emaAlpha = clamp(Number(next.emaAlpha) || 0.18, 0.05, 1);
        next.invertBeta = Boolean(next.invertBeta);
        next.invertGamma = Boolean(next.invertGamma);
        next.invertAlpha = Boolean(next.invertAlpha);
        this.options = next;
    }

    getOptions() {
        return { ...this.options };
    }

    getCalibration() {
        return { ...this.calibration };
    }

    /**
     * Captura la postura neutral actual como cero lógico de referencia.
     * @param {{ alpha: number, beta: number, gamma: number, screenAngle?: number }} sample
     */
    calibrate(sample) {
        if (!sample || !isFiniteNumber(sample.alpha) || !isFiniteNumber(sample.beta) || !isFiniteNumber(sample.gamma)) {
            return false;
        }
        this.calibration = {
            calibrated: true,
            alpha: sample.alpha,
            beta: sample.beta,
            gamma: sample.gamma,
            screenAngle: Number(sample.screenAngle) || 0,
        };
        this.filtered = { initialized: true, alpha: 0, beta: 0, gamma: 0 };
        this.activeAxis = null;
        return true;
    }

    /**
     * Calibración promediada con múltiples muestras usando media circular para alpha (0..360°)
     * y media aritmética para beta/gamma, eliminando vibraciones al tocar la pantalla.
     * @param {Array<{ alpha: number, beta: number, gamma: number, screenAngle?: number }>} samples
     */
    calibrateFromSamples(samples = []) {
        const valid = (Array.isArray(samples) ? samples : []).filter(
            (s) => s && isFiniteNumber(s.alpha) && isFiniteNumber(s.beta) && isFiniteNumber(s.gamma)
        );
        if (valid.length === 0) {
            return { ok: false, samplesUsed: 0, calibration: this.getCalibration() };
        }

        let sinSum = 0;
        let cosSum = 0;
        let betaSum = 0;
        let gammaSum = 0;
        for (const s of valid) {
            const rad = (s.alpha * Math.PI) / 180;
            sinSum += Math.sin(rad);
            cosSum += Math.cos(rad);
            betaSum += s.beta;
            gammaSum += s.gamma;
        }

        const avgAlphaRad = Math.atan2(sinSum / valid.length, cosSum / valid.length);
        const avgAlpha = ((avgAlphaRad * 180) / Math.PI + 360) % 360;
        const avgBeta = betaSum / valid.length;
        const avgGamma = gammaSum / valid.length;
        const lastScreenAngle = Number(valid[valid.length - 1].screenAngle) || 0;

        this.calibrate({
            alpha: Number(avgAlpha.toFixed(2)),
            beta: Number(avgBeta.toFixed(2)),
            gamma: Number(avgGamma.toFixed(2)),
            screenAngle: lastScreenAngle,
        });

        return { ok: true, samplesUsed: valid.length, calibration: this.getCalibration() };
    }

    resetCalibration() {
        this.calibration = {
            calibrated: false,
            alpha: 0,
            beta: 0,
            gamma: 0,
            screenAngle: 0,
        };
        this.filtered = { initialized: false, alpha: 0, beta: 0, gamma: 0 };
        this.activeAxis = null;
    }

    /**
     * Evalúa una lectura de orientación y devuelve gesto, comando objetivo y diagnóstico.
     * @param {{ alpha: number|null, beta: number|null, gamma: number|null, screenAngle?: number }} rawSample
     */
    evaluate(rawSample) {
        if (
            !rawSample ||
            !isFiniteNumber(rawSample.alpha) ||
            !isFiniteNumber(rawSample.beta) ||
            !isFiniteNumber(rawSample.gamma)
        ) {
            this.activeAxis = null;
            return {
                valid: false,
                calibrated: this.calibration.calibrated,
                isNeutral: false,
                conflict: false,
                gesture: 'SIN_DATOS',
                targetCommand: 'DETENER',
                dominantAxis: null,
                rel: { alpha: 0, beta: 0, gamma: 0 },
                rawRel: { alpha: 0, beta: 0, gamma: 0 },
                reason: 'Lectura nula o incompleta de deviceorientation',
            };
        }

        if (!this.calibration.calibrated) {
            return {
                valid: true,
                calibrated: false,
                isNeutral: false,
                conflict: false,
                gesture: 'SIN_CALIBRAR',
                targetCommand: 'DETENER',
                dominantAxis: null,
                rel: { alpha: 0, beta: 0, gamma: 0 },
                rawRel: { alpha: 0, beta: 0, gamma: 0 },
                reason: 'Requiere calibrar posición neutral antes de interpretar gestos',
            };
        }

        const deltaAlphaRaw = circularDeltaDeg(rawSample.alpha, this.calibration.alpha);
        const deltaBetaRaw = circularDeltaDeg(rawSample.beta, this.calibration.beta);
        const deltaGammaRaw = circularDeltaDeg(rawSample.gamma, this.calibration.gamma);

        const screenAngle = isFiniteNumber(rawSample.screenAngle)
            ? rawSample.screenAngle
            : this.calibration.screenAngle;

        const remapped = remapAnglesByScreenOrientation(deltaBetaRaw, deltaGammaRaw, screenAngle);

        const signedAlpha = (this.options.invertAlpha ? -1 : 1) * deltaAlphaRaw;
        const signedBeta = (this.options.invertBeta ? -1 : 1) * remapped.pitch;
        const signedGamma = (this.options.invertGamma ? -1 : 1) * remapped.roll;

        const a = this.options.emaAlpha;
        if (!this.filtered.initialized) {
            this.filtered = { initialized: true, alpha: signedAlpha, beta: signedBeta, gamma: signedGamma };
        } else {
            this.filtered.alpha = a * signedAlpha + (1 - a) * this.filtered.alpha;
            this.filtered.beta = a * signedBeta + (1 - a) * this.filtered.beta;
            this.filtered.gamma = a * signedGamma + (1 - a) * this.filtered.gamma;
        }

        const rel = {
            alpha: Number(this.filtered.alpha.toFixed(2)),
            beta: Number(this.filtered.beta.toFixed(2)),
            gamma: Number(this.filtered.gamma.toFixed(2)),
        };

        const {
            tracksDeadzoneDeg,
            tracksThresholdDeg,
            tracksHysteresisDeg,
            cabinDeadzoneDeg,
            cabinThresholdDeg,
            cabinHysteresisDeg,
        } = this.options;

        const betaEnter = tracksThresholdDeg;
        const betaExit = Math.max(tracksDeadzoneDeg, tracksThresholdDeg - tracksHysteresisDeg);
        const gammaEnter = tracksThresholdDeg;
        const gammaExit = Math.max(tracksDeadzoneDeg, tracksThresholdDeg - tracksHysteresisDeg);
        const alphaEnter = cabinThresholdDeg;
        const alphaExit = Math.max(cabinDeadzoneDeg, cabinThresholdDeg - cabinHysteresisDeg);

        const betaActive = Math.abs(rel.beta) >= (this.activeAxis === 'tracks_beta' ? betaExit : betaEnter);
        const gammaActive = Math.abs(rel.gamma) >= (this.activeAxis === 'tracks_gamma' ? gammaExit : gammaEnter);
        let alphaActive = Math.abs(rel.alpha) >= (this.activeAxis === 'cabin_alpha' ? alphaExit : alphaEnter);

        // Compensación anti-gimbal lock: al sostener el celular inclinado (|beta| > 55°), inclinar izq/der
        // hace saltar alpha matemáticamente aunque el usuario no rote su cuerpo; evita falsos CONFLICTO_EJES.
        if (alphaActive && (betaActive || gammaActive) && Math.abs(rawSample.beta) > 55 && this.activeAxis !== 'cabin_alpha') {
            alphaActive = false;
        }

        const isNeutral =
            Math.abs(rel.beta) <= tracksDeadzoneDeg &&
            Math.abs(rel.gamma) <= tracksDeadzoneDeg &&
            Math.abs(rel.alpha) <= cabinDeadzoneDeg;

        const activeCount = (betaActive ? 1 : 0) + (gammaActive ? 1 : 0) + (alphaActive ? 1 : 0);

        if (activeCount > 1) {
            this.activeAxis = null;
            return {
                valid: true,
                calibrated: true,
                isNeutral: false,
                conflict: true,
                gesture: 'CONFLICTO_EJES',
                targetCommand: 'DETENER',
                dominantAxis: null,
                rel,
                rawRel: { alpha: deltaAlphaRaw, beta: remapped.pitch, gamma: remapped.roll },
                reason: 'Múltiples ejes activos simultáneamente -> DETENER seguro',
            };
        }

        if (betaActive) {
            this.activeAxis = 'tracks_beta';
            const forward = rel.beta < 0;
            return {
                valid: true,
                calibrated: true,
                isNeutral: false,
                conflict: false,
                gesture: forward ? 'INCLINAR_ADELANTE' : 'INCLINAR_ATRAS',
                targetCommand: forward ? 'AVANZAR' : 'RETROCEDER',
                dominantAxis: 'beta',
                rel,
                rawRel: { alpha: deltaAlphaRaw, beta: remapped.pitch, gamma: remapped.roll },
                reason: `Cabeceo relativo ${rel.beta.toFixed(1)}°`,
            };
        }

        if (gammaActive) {
            this.activeAxis = 'tracks_gamma';
            const left = rel.gamma < 0;
            return {
                valid: true,
                calibrated: true,
                isNeutral: false,
                conflict: false,
                gesture: left ? 'INCLINAR_IZQUIERDA' : 'INCLINAR_DERECHA',
                targetCommand: left ? 'GIRAR_IZQUIERDA' : 'GIRAR_DERECHA',
                dominantAxis: 'gamma',
                rel,
                rawRel: { alpha: deltaAlphaRaw, beta: remapped.pitch, gamma: remapped.roll },
                reason: `Alabeo relativo ${rel.gamma.toFixed(1)}°`,
            };
        }

        if (alphaActive) {
            this.activeAxis = 'cabin_alpha';
            // En W3C DeviceOrientation, rotar CCW (izquierda visto desde arriba) incrementa alpha.
            const left = rel.alpha > 0;
            return {
                valid: true,
                calibrated: true,
                isNeutral: false,
                conflict: false,
                gesture: left ? 'ROTAR_CABINA_IZQ' : 'ROTAR_CABINA_DER',
                targetCommand: left ? 'CABINA_IZQUIERDA' : 'CABINA_DERECHA',
                dominantAxis: 'alpha',
                rel,
                rawRel: { alpha: deltaAlphaRaw, beta: remapped.pitch, gamma: remapped.roll },
                reason: `Guiñada relativa ${rel.alpha.toFixed(1)}°`,
            };
        }

        this.activeAxis = null;
        return {
            valid: true,
            calibrated: true,
            isNeutral,
            conflict: false,
            gesture: isNeutral ? 'NEUTRAL' : 'ZONA_TRANSICION',
            targetCommand: 'DETENER',
            dominantAxis: null,
            rel,
            rawRel: { alpha: deltaAlphaRaw, beta: remapped.pitch, gamma: remapped.roll },
            reason: isNeutral ? 'Dentro de zona muerta neutral' : 'Fuera de zona muerta sin superar umbral',
        };
    }
}
