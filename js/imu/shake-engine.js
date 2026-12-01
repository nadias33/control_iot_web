/**
 * @file shake-engine.js
 * Motor puro de reconocimiento de sacudida vertical (arriba / abajo) mediante
 * proyección al eje vertical del mundo y secuencia aceleración + frenado opuesto.
 * Sin dependencias de DOM o red (SRP / OCP / DIP).
 */

export const DEFAULT_SHAKE_OPTIONS = Object.freeze({
    thresholdMs2: 5.0,
    brakeRatio: 0.5,
    minWindowMs: 100,
    maxWindowMs: 300,
    lockoutMs: 800,
});

function isFiniteNumber(value) {
    return typeof value === 'number' && Number.isFinite(value);
}

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

/**
 * Proyecta el vector de aceleración lineal del dispositivo (ax, ay, az) al eje vertical del mundo
 * usando la orientación actual (beta, gamma en grados, convención W3C Z-X'-Y'').
 * @param {number} ax
 * @param {number} ay
 * @param {number} az
 * @param {number|null} betaDeg
 * @param {number|null} gammaDeg
 * @returns {number} Aceleración vertical en m/s² respecto al mundo (+ arriba, - abajo)
 */
export function projectWorldVerticalAccel(ax, ay, az, betaDeg = 0, gammaDeg = 0) {
    if (!isFiniteNumber(ax) || !isFiniteNumber(ay) || !isFiniteNumber(az)) {
        return NaN;
    }
    const b = isFiniteNumber(betaDeg) ? (betaDeg * Math.PI) / 180 : 0;
    const g = isFiniteNumber(gammaDeg) ? (gammaDeg * Math.PI) / 180 : 0;

    // 3ra fila de Rx(beta) * Ry(gamma): [-cos(b)*sin(g), sin(b), cos(b)*cos(g)]
    const wx = -Math.cos(b) * Math.sin(g);
    const wy = Math.sin(b);
    const wz = Math.cos(b) * Math.cos(g);

    return Number((wx * ax + wy * ay + wz * az).toFixed(4));
}

export class ShakeEngine {
    /**
     * @param {Partial<typeof DEFAULT_SHAKE_OPTIONS>} [options]
     */
    constructor(options = {}) {
        this.options = { ...DEFAULT_SHAKE_OPTIONS, ...options };
        this.reset();
    }

    updateOptions(partial = {}) {
        const next = { ...this.options, ...partial };
        next.thresholdMs2 = clamp(Number(next.thresholdMs2) || 5.0, 2.0, 20.0);
        next.brakeRatio = clamp(Number(next.brakeRatio) || 0.5, 0.25, 0.95);
        next.minWindowMs = clamp(Number(next.minWindowMs) || 100, 40, 250);
        next.maxWindowMs = clamp(Math.max(Number(next.maxWindowMs) || 300, next.minWindowMs + 40), 120, 600);
        next.lockoutMs = clamp(Number(next.lockoutMs) || 800, 300, 2000);
        this.options = next;
    }

    getOptions() {
        return { ...this.options };
    }

    reset() {
        this.phase = 'IDLE'; // 'IDLE' | 'ARMED_PEAK' | 'LOCKOUT'
        this.direction = null; // 'UP' | 'DOWN' | null
        this.peakMag = 0;
        this.peakStartMs = 0;
        this.lockoutUntilMs = 0;
    }

    getState() {
        return {
            phase: this.phase,
            direction: this.direction,
            peakMag: this.peakMag,
            peakStartMs: this.peakStartMs,
            lockoutUntilMs: this.lockoutUntilMs,
        };
    }

    /**
     * Procesa una muestra de aceleración vertical en coordenadas del mundo.
     * Detecta primera fase >= umbral y fase de frenado opuesto dentro de [minWindowMs, maxWindowMs]
     * sin contar dos veces el rebote ni permitir disparos durante lockout.
     * @param {{ azWorld: number|null, nowMs: number }} input
     */
    processSample({ azWorld, nowMs }) {
        if (!isFiniteNumber(azWorld) || !isFiniteNumber(nowMs)) {
            return {
                valid: false,
                phase: this.phase,
                triggered: false,
                gesture: null,
                targetCommand: null,
                suspendedOrientation: this.phase !== 'IDLE',
                azWorld: 0,
                reason: 'Aceleración o marca temporal inválida',
            };
        }

        const { thresholdMs2, brakeRatio, minWindowMs, maxWindowMs, lockoutMs } = this.options;
        const brakeThreshold = thresholdMs2 * brakeRatio;

        if (this.phase === 'LOCKOUT') {
            if (nowMs >= this.lockoutUntilMs && Math.abs(azWorld) < brakeThreshold) {
                this.phase = 'IDLE';
                this.direction = null;
                this.peakMag = 0;
            } else {
                return {
                    valid: true,
                    phase: 'LOCKOUT',
                    triggered: false,
                    gesture: null,
                    targetCommand: null,
                    suspendedOrientation: true,
                    azWorld,
                    remainingLockoutMs: Math.max(0, Math.round(this.lockoutUntilMs - nowMs)),
                    reason: 'Bloqueo pos-sacudida activo para evitar doble conteo',
                };
            }
        }

        if (this.phase === 'IDLE') {
            if (Math.abs(azWorld) >= thresholdMs2) {
                this.phase = 'ARMED_PEAK';
                this.direction = azWorld > 0 ? 'UP' : 'DOWN';
                this.peakMag = Math.abs(azWorld);
                this.peakStartMs = nowMs;
                return {
                    valid: true,
                    phase: 'ARMED_PEAK',
                    triggered: false,
                    gesture: this.direction === 'UP' ? 'IMPULSO_ARRIBA' : 'IMPULSO_ABAJO',
                    targetCommand: null,
                    suspendedOrientation: true,
                    azWorld,
                    reason: 'Primera fase de sacudida detectada; esperando frenado opuesto',
                };
            }

            return {
                valid: true,
                phase: 'IDLE',
                triggered: false,
                gesture: null,
                targetCommand: null,
                suspendedOrientation: false,
                azWorld,
                reason: 'Sin sacudida activa',
            };
        }

        // this.phase === 'ARMED_PEAK'
        const elapsedMs = nowMs - this.peakStartMs;
        if (elapsedMs < 0 || elapsedMs > maxWindowMs) {
            this.phase = 'IDLE';
            this.direction = null;
            this.peakMag = 0;
            return {
                valid: true,
                phase: 'IDLE',
                triggered: false,
                gesture: null,
                targetCommand: null,
                suspendedOrientation: false,
                azWorld,
                reason: 'Ventana de frenado expirada sin completar sacudida',
            };
        }

        // Actualiza pico si continúa en la misma dirección inicial
        const sameDirection =
            (this.direction === 'UP' && azWorld > 0) ||
            (this.direction === 'DOWN' && azWorld < 0);
        if (sameDirection && Math.abs(azWorld) > this.peakMag) {
            this.peakMag = Math.abs(azWorld);
        }

        // Detecta frenado en dirección opuesta
        const oppositeBrake =
            (this.direction === 'UP' && azWorld <= -brakeThreshold) ||
            (this.direction === 'DOWN' && azWorld >= brakeThreshold);

        if (oppositeBrake && elapsedMs >= minWindowMs) {
            const dir = this.direction;
            const peak = this.peakMag;
            this.phase = 'LOCKOUT';
            this.lockoutUntilMs = nowMs + lockoutMs;

            const isUp = dir === 'UP';
            return {
                valid: true,
                phase: 'LOCKOUT',
                triggered: true,
                gesture: isUp ? 'SACUDIDA_ARRIBA' : 'SACUDIDA_ABAJO',
                targetCommand: isUp ? 'SUBIR_GARRA' : 'BAJAR_GARRA',
                suspendedOrientation: true,
                azWorld,
                peakMag: Number(peak.toFixed(2)),
                brakeMag: Number(Math.abs(azWorld).toFixed(2)),
                elapsedMs: Number(elapsedMs.toFixed(1)),
                reason: `Sacudida ${dir} validada con frenado en ${elapsedMs.toFixed(0)} ms`,
            };
        }

        return {
            valid: true,
            phase: 'ARMED_PEAK',
            triggered: false,
            gesture: this.direction === 'UP' ? 'ESPERANDO_FRENADO_ARRIBA' : 'ESPERANDO_FRENADO_ABAJO',
            targetCommand: null,
            suspendedOrientation: true,
            azWorld,
            reason: 'En ventana de reconocimiento de sacudida (orientación suspendida)',
        };
    }
}
