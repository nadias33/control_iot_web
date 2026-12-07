/**
 * @file input-arbiter.js
 * Árbitro centralizado de las 4 entradas de CONTROL (Joystick, Gestos CV, Giroscopio IMU, Voz Mickey)
 * más el visor Gemelo Digital 3D.
 * Garantiza una sola entrada activa a la vez y parada segura (STOP) al cambiar de modalidad.
 */

export const INPUT_MODALITIES = Object.freeze({
  CONTROL_JOYSTICK: 'CONTROL_JOYSTICK',
  GESTOS_CV: 'GESTOS_CV',
  SENSORES_IMU: 'SENSORES_IMU',
  VOZ_MICKEY: 'VOZ_MICKEY',
  TWIN_3D: 'TWIN_3D'
});

export class InputModalityArbiter {
  constructor({ onSwitchStop = null, onChange = null } = {}) {
    this.activeModality = INPUT_MODALITIES.CONTROL_JOYSTICK;
    this.onSwitchStop = typeof onSwitchStop === 'function' ? onSwitchStop : () => {};
    this.onChange = typeof onChange === 'function' ? onChange : () => {};
  }

  getActive() {
    return this.activeModality;
  }

  /**
   * Activa una nueva modalidad; si había otra activa diferente, solicita STOP seguro.
   */
  activate(nextModality, { emitStop = true } = {}) {
    if (!nextModality || nextModality === this.activeModality) {
      return { changed: false, prev: this.activeModality, current: this.activeModality };
    }
    const prev = this.activeModality;
    this.activeModality = nextModality;
    if (emitStop) {
      this.onSwitchStop({ prev, next: nextModality });
    }
    this.onChange({ prev, current: nextModality });
    return { changed: true, prev, current: nextModality };
  }
}
