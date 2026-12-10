import {
  WAKE_WORD_NAME,
  buildVoiceCatalogMap,
  detectWakeWord,
  parseVoiceCommand,
  parseVoiceConfirmation
} from '../voice/voice-parser.js?v=20261210a';

const AWAKE_WINDOW_MS = 10000;
const CONFIRM_TIMEOUT_MS = 12000;

/**
 * Bocina Inteligente con palabra clave "Mickey" (estilo Alexa) integrada en Control.
 * - Dices "Mickey" -> responde automáticamente ("¡Hola! Te escucho, ¿qué movimiento hago?")
 *   y abre una ventana activa de 10 s para recibir la orden.
 * - Dices "Mickey gira derecha" o "Mickey girar cabina" -> ejecuta directo en Control + RDS + Monitoreo.
 * - Ignora plática de fondo cuando "Solo con Mickey" está activo para evitar disparos accidentales.
 */
export class VoiceControl {
  constructor({ onExecuteCommand = null, onLog = null, onGoToMonitoreo = null, onListeningState = null } = {}) {
    this.onExecuteCommand = onExecuteCommand;
    this.onAppLog = onLog;
    this.onGoToMonitoreo = onGoToMonitoreo;
    this.onListeningState = onListeningState;

    this.catalogMap = buildVoiceCatalogMap();
    this.recognition = null;
    this.listening = false;
    this.wantContinuous = true;
    this.requireWakeWord = true;
    this.requireConfirmation = true;
    this.speakBack = true;
    this.isSpeaking = false;
    this.awakeUntilMs = 0;

    this.restartTimer = null;
    this.awakeTimer = null;
    this.durationStopTimer = null;
    this.pendingCommand = null;
    this.confirmTimer = null;
    this.lastExecutedText = '';
    this.lastExecutedAtMs = 0;

    this.els = {};
  }

  init() {
    this.#cacheElements();
    this.#bindEvents();
    this.#bindLifecycle();
    this.#renderSupportState();
  }

  #cacheElements() {
    const id = (name) => document.getElementById(name);
    this.els = {
      bar: id('voiceAlexaBar'),
      btnToggle: id('btnVoiceAlexaToggle'),
      ring: id('voiceAlexaRing'),
      statusPill: id('voiceStatusPill'),
      heardText: id('voiceHeardText'),
      confirmBox: id('voiceConfirmBox'),
      confirmLabel: id('voiceConfirmLabel'),
      btnConfirmYes: id('btnVoiceConfirmYes'),
      btnConfirmNo: id('btnVoiceConfirmNo'),
      chkWakeWord: id('chkVoiceWakeWord'),
      chkConfirm: id('chkVoiceConfirm'),
      chkContinuous: id('chkVoiceContinuous'),
      chkSpeakBack: id('chkVoiceSpeakBack'),
      textInput: id('voiceTextInput'),
      btnTextSend: id('btnVoiceTextSend'),
      btnGoMon: id('btnVoiceGoMonitoreo')
    };
  }

  #bindEvents() {
    this.els.btnToggle?.addEventListener('click', () => this.toggleListening());

    this.els.chkWakeWord?.addEventListener('change', (e) => {
      this.requireWakeWord = Boolean(e.target.checked);
      if (this.listening) {
        this.#renderStandbyPrompt();
      }
    });

    this.els.chkConfirm?.addEventListener('change', (e) => {
      this.requireConfirmation = Boolean(e.target.checked);
      if (!this.requireConfirmation && this.pendingCommand) {
        this.#clearPendingConfirmation();
      }
    });

    this.els.btnConfirmYes?.addEventListener('click', () => {
      this.#confirmPendingCommand();
    });

    this.els.btnConfirmNo?.addEventListener('click', () => {
      this.#cancelPendingCommand('Cancelada por botón');
    });

    this.els.chkContinuous?.addEventListener('change', (e) => {
      this.wantContinuous = Boolean(e.target.checked);
    });

    this.els.chkSpeakBack?.addEventListener('change', (e) => {
      this.speakBack = Boolean(e.target.checked);
      if (!this.speakBack && typeof window !== 'undefined' && window.speechSynthesis) {
        window.speechSynthesis.cancel();
      }
    });

    const submitText = () => {
      const phrase = this.els.textInput?.value?.trim() || '';
      if (!phrase) return;
      if (this.els.textInput) this.els.textInput.value = '';
      this.handleTranscript(phrase, { fromSpeech: false });
    };

    this.els.btnTextSend?.addEventListener('click', submitText);
    this.els.textInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitText();
      }
    });

    this.els.btnGoMon?.addEventListener('click', () => {
      this.onGoToMonitoreo?.();
    });
  }

  #bindLifecycle() {
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.listening) {
        this.stopListening('Pantalla oculta');
      }
    });
    window.addEventListener('beforeunload', () => {
      this.stopListening('Cierre');
    });
  }

  setCatalog(commandsList = []) {
    this.catalogMap = buildVoiceCatalogMap(commandsList);
  }

  cancelPendingTimers() {
    if (this.durationStopTimer !== null) {
      clearTimeout(this.durationStopTimer);
      this.durationStopTimer = null;
    }
    if (this.awakeTimer !== null) {
      clearTimeout(this.awakeTimer);
      this.awakeTimer = null;
    }
    this.#clearPendingConfirmation();
  }

  #clearPendingConfirmation() {
    if (this.confirmTimer !== null) {
      clearTimeout(this.confirmTimer);
      this.confirmTimer = null;
    }
    this.pendingCommand = null;
    this.els.confirmBox?.classList.add('d-none');
  }

  #requestConfirmation(parsed, originalText) {
    this.#clearPendingConfirmation();
    this.pendingCommand = { parsed, originalText };

    const niceName = parsed.nombre.replace(/_/g, ' ');
    if (this.els.confirmLabel) {
      this.els.confirmLabel.textContent = `¿Ejecutar ${niceName}?`;
    }
    this.els.confirmBox?.classList.remove('d-none');
    this.#setStatus('Confirmar', 'bg-warning text-dark');
    if (this.els.heardText) {
      this.els.heardText.textContent = `Entendí "${niceName}". Di "sí" o pulsa Confirmar (o "cancelar").`;
    }
    this.onAppLog?.(`[VOZ ${WAKE_WORD_NAME.toUpperCase()}] Esperando confirmación antes de ejecutar: ${parsed.nombre}.`);

    if (this.listening) {
      this.#setAwakeWindow(CONFIRM_TIMEOUT_MS);
    }
    this.confirmTimer = setTimeout(() => {
      this.#cancelPendingCommand('Tiempo de confirmación agotado');
    }, CONFIRM_TIMEOUT_MS);

    this.#speak(`Entendí ${niceName.toLowerCase()}. ¿Confirmas?`);
  }

  async #confirmPendingCommand() {
    if (!this.pendingCommand) return;
    const { parsed, originalText } = this.pendingCommand;
    this.#clearPendingConfirmation();
    await this.#executeParsedCommand(parsed, originalText);
  }

  #cancelPendingCommand(reason = 'Orden cancelada') {
    if (!this.pendingCommand) return;
    const cancelledName = this.pendingCommand.parsed?.nombre || '';
    this.#clearPendingConfirmation();
    this.#setStatus('Cancelada', 'bg-secondary');
    if (this.els.heardText) {
      this.els.heardText.textContent = `${reason}${cancelledName ? ` (${cancelledName})` : ''}. Sin envío físico.`;
    }
    this.onAppLog?.(`[VOZ ${WAKE_WORD_NAME.toUpperCase()}] ${reason}${cancelledName ? `: ${cancelledName}` : ''}.`);
    if (reason === 'Cancelada por voz') {
      this.#speak('Orden cancelada');
    }
  }

  onLeaveControl() {
    if (this.listening) {
      this.stopListening('Cambio de pestaña');
    }
  }

  #getSpeechRecognitionCtor() {
    if (typeof window === 'undefined') return null;
    return window.SpeechRecognition || window.webkitSpeechRecognition || null;
  }

  #renderSupportState() {
    const hasSpeech = Boolean(this.#getSpeechRecognitionCtor());
    if (!hasSpeech && this.els.heardText) {
      this.els.heardText.textContent =
        `Este navegador no incluye voz nativa. Escribe abajo ("${WAKE_WORD_NAME} gira derecha") o abre en Chrome/Edge.`;
    }
  }

  toggleListening() {
    if (this.listening) {
      this.stopListening('Bocina apagada');
    } else {
      this.startListening();
    }
  }

  startListening() {
    const SpeechRec = this.#getSpeechRecognitionCtor();
    if (!SpeechRec) {
      this.#setStatus('Sin voz nativa', 'bg-warning text-dark');
      if (this.els.heardText) {
        this.els.heardText.textContent = 'Usa Chrome o Edge (o escribe la orden abajo).';
      }
      return;
    }

    if (typeof window !== 'undefined' && !window.isSecureContext) {
      this.#setStatus('Requiere HTTPS', 'bg-danger');
      if (this.els.heardText) {
        this.els.heardText.textContent = 'El micrófono requiere abrir el sitio en HTTPS (GitHub Pages).';
      }
      return;
    }

    this.listening = true;
    this.wantContinuous = this.els.chkContinuous ? Boolean(this.els.chkContinuous.checked) : true;
    this.requireWakeWord = this.els.chkWakeWord ? Boolean(this.els.chkWakeWord.checked) : true;
    this.requireConfirmation = this.els.chkConfirm ? Boolean(this.els.chkConfirm.checked) : true;
    this.awakeUntilMs = 0;

    this.#renderListeningVisual(true, false);
    this.#renderStandbyPrompt();
    this.onAppLog?.(`[VOZ ${WAKE_WORD_NAME.toUpperCase()}] Bocina activada. Di "${WAKE_WORD_NAME}" para responder en automático.`);
    this.#spawnRecognition();
  }

  stopListening(reason = 'Detenido') {
    this.listening = false;
    this.awakeUntilMs = 0;
    this.cancelPendingTimers();
    if (this.restartTimer !== null) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this.recognition) {
      try {
        this.recognition.onend = null;
        this.recognition.stop();
      } catch (_) {}
      this.recognition = null;
    }
    this.#renderListeningVisual(false, false);
    this.#setStatus('En espera', 'bg-secondary');
    if (reason && this.els.heardText && reason !== 'Cierre') {
      this.els.heardText.textContent = `Bocina en pausa (${reason}). Toca Activar ${WAKE_WORD_NAME} para hablar.`;
    }
  }

  #renderStandbyPrompt() {
    if (!this.listening) return;
    if (this.requireWakeWord) {
      this.#setStatus(`Di "${WAKE_WORD_NAME}"`, 'bg-info text-dark');
      if (this.els.heardText) {
        this.els.heardText.textContent = `Di "${WAKE_WORD_NAME}" o "${WAKE_WORD_NAME} gira derecha", "${WAKE_WORD_NAME} girar cabina"...`;
      }
    } else {
      this.#setStatus('Escuchando...', 'bg-info text-dark');
      if (this.els.heardText) {
        this.els.heardText.textContent = 'Escucha directa: di "gira derecha", "girar cabina", "avanza", "detente"...';
      }
    }
  }

  #setAwakeWindow(ms = AWAKE_WINDOW_MS) {
    this.awakeUntilMs = Date.now() + ms;
    this.#renderListeningVisual(this.listening, true);
    if (this.awakeTimer !== null) clearTimeout(this.awakeTimer);
    this.awakeTimer = setTimeout(() => {
      this.awakeTimer = null;
      this.awakeUntilMs = 0;
      if (this.listening) {
        this.#renderListeningVisual(true, false);
        this.#renderStandbyPrompt();
      }
    }, ms);
  }

  #spawnRecognition() {
    if (!this.listening || this.isSpeaking) return;
    const SpeechRec = this.#getSpeechRecognitionCtor();
    if (!SpeechRec) return;

    try {
      const rec = new SpeechRec();
      rec.lang = 'es-MX';
      rec.interimResults = true;
      rec.continuous = false;
      rec.maxAlternatives = 1;

      rec.onresult = (event) => {
        let interim = '';
        let finalText = '';
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const chunk = event.results[i][0]?.transcript || '';
          if (event.results[i].isFinal) finalText += ` ${chunk}`;
          else interim += ` ${chunk}`;
        }

        if (interim.trim()) {
          const wakeInterim = detectWakeWord(interim.trim());
          if (wakeInterim.hasWakeWord || !this.requireWakeWord || Date.now() <= this.awakeUntilMs) {
            if (this.els.heardText) {
              this.els.heardText.textContent = `Escuchando: "${interim.trim()}"...`;
            }
          }
        }
        if (finalText.trim()) {
          this.handleTranscript(finalText.trim(), { fromSpeech: true });
        }
      };

      rec.onerror = (ev) => {
        const code = ev?.error || 'error';
        if (code === 'not-allowed' || code === 'service-not-allowed') {
          this.stopListening('Permiso de micrófono denegado');
          this.onAppLog?.('[VOZ ERROR] Permiso de micrófono denegado por el navegador.');
          return;
        }
        if (code === 'audio-capture') {
          this.stopListening('No se detectó micrófono');
          return;
        }
      };

      rec.onend = () => {
        this.recognition = null;
        if (!this.listening) return;
        if (this.wantContinuous) {
          if (this.restartTimer !== null) clearTimeout(this.restartTimer);
          this.restartTimer = setTimeout(() => {
            if (this.listening && !this.isSpeaking) {
              this.#spawnRecognition();
            }
          }, 240);
        } else {
          this.stopListening('Orden procesada');
        }
      };

      this.recognition = rec;
      rec.start();
    } catch (err) {
      this.onAppLog?.(`[VOZ ERROR] ${err?.message || 'No se pudo iniciar reconocimiento'}`);
      this.stopListening('Error al iniciar micrófono');
    }
  }

  async handleTranscript(transcript, { fromSpeech = true } = {}) {
    const text = String(transcript || '').trim();
    if (!text) return;

    const now = Date.now();
    const wake = detectWakeWord(text);

    // 0. Si hay una orden esperando confirmación, procesa "sí/confirmar" o "no/cancelar" primero
    if (this.pendingCommand) {
      const decision = parseVoiceConfirmation(text);
      if (decision === 'CONFIRM') {
        await this.#confirmPendingCommand();
        return;
      }
      if (decision === 'CANCEL') {
        this.#cancelPendingCommand('Cancelada por voz');
        return;
      }
    }

    // 1. Si dijo SOLO "Mickey" -> responde en automático y queda listo 10 s para la orden
    if (wake.hasWakeWord && wake.isWakeOnly) {
      this.#setAwakeWindow(AWAKE_WINDOW_MS);
      this.#setStatus(`${WAKE_WORD_NAME} te escucha`, 'bg-success');
      if (this.els.heardText) {
        this.els.heardText.textContent = `¡Hola! Soy ${WAKE_WORD_NAME}, te escucho: di "gira derecha", "girar cabina", "avanza", "detente"...`;
      }
      this.onAppLog?.(`[VOZ ${WAKE_WORD_NAME.toUpperCase()}] Activado por palabra clave -> esperando movimiento (10 s).`);
      this.#speak('Hola, te escucho. ¿Qué movimiento hago?');
      return;
    }

    // 2. Si "Solo con Mickey" está activo, ignora plática de fondo que no mencione "Mickey"
    const isAwake = now <= this.awakeUntilMs;
    if (fromSpeech && this.requireWakeWord && !wake.hasWakeWord && !isAwake) {
      return;
    }

    const commandPhrase = wake.hasWakeWord ? wake.remainder : text;

    // Evita eco duplicado idéntico en menos de 900 ms
    if (fromSpeech && commandPhrase.toLowerCase() === this.lastExecutedText && now - this.lastExecutedAtMs < 900) {
      return;
    }

    const parsed = parseVoiceCommand(commandPhrase, this.catalogMap);
    if (!parsed.valid) {
      if (this.els.heardText) {
        this.els.heardText.textContent = `"${text}" -> ${parsed.reason}`;
      }
      this.#setStatus('No reconocido', 'bg-warning text-dark');
      this.onAppLog?.(`[VOZ ${WAKE_WORD_NAME.toUpperCase()}] "${text}" rechazada: ${parsed.reason}`);
      this.#speak('No entendí ese movimiento, inténtalo de nuevo');
      return;
    }

    this.lastExecutedText = commandPhrase.toLowerCase();
    this.lastExecutedAtMs = now;

    // Seguridad prioritaria: DETENER siempre ejecuta de inmediato sin esperar confirmación
    const mustConfirm = this.els.chkConfirm ? Boolean(this.els.chkConfirm.checked) : this.requireConfirmation;
    if (mustConfirm && parsed.commandKey !== 'DETENER') {
      this.#requestConfirmation(parsed, text);
      return;
    }

    this.#clearPendingConfirmation();
    await this.#executeParsedCommand(parsed, text);
  }

  async #executeParsedCommand(parsed, originalText) {
    if (this.durationStopTimer !== null) {
      clearTimeout(this.durationStopTimer);
      this.durationStopTimer = null;
    }

    // Mantiene la ventana despierta 8 s más tras ejecutar una orden válida
    if (this.listening) {
      this.#setAwakeWindow(8000);
    }

    if (this.els.heardText) {
      this.els.heardText.textContent = `"${originalText}" -> ${parsed.nombre} (registrado en Control y Monitoreo)`;
    }
    this.#setStatus(parsed.nombre, parsed.commandKey === 'DETENER' ? 'bg-danger' : 'bg-success');

    if (this.onExecuteCommand) {
      await this.onExecuteCommand({
        id_comando: parsed.id_comando,
        codigo: parsed.codigo,
        nombre: parsed.nombre,
        origen: parsed.origen,
        sourceLabel: 'VOZ'
      });
    }

    this.#speak(parsed.speechReply);

    if (parsed.duracion_ms > 0 && parsed.commandKey !== 'DETENER') {
      const stopEntry = this.catalogMap.DETENER;
      this.durationStopTimer = setTimeout(async () => {
        this.durationStopTimer = null;
        if (stopEntry && this.onExecuteCommand) {
          await this.onExecuteCommand({
            id_comando: stopEntry.id_comando,
            codigo: stopEntry.codigo,
            nombre: stopEntry.nombre,
            origen: 'VOZ_FIN_TIEMPO',
            sourceLabel: 'VOZ'
          });
        }
      }, parsed.duracion_ms);
    }
  }

  #speak(phrase) {
    if (!this.speakBack || typeof window === 'undefined' || !window.speechSynthesis) return;
    try {
      this.isSpeaking = true;
      if (this.recognition) {
        try {
          this.recognition.stop();
        } catch (_) {}
      }
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(phrase);
      utter.lang = 'es-MX';
      utter.rate = 1.06;
      const resume = () => {
        this.isSpeaking = false;
        if (this.listening && this.wantContinuous) {
          setTimeout(() => this.#spawnRecognition(), 220);
        }
      };
      utter.onend = resume;
      utter.onerror = resume;
      window.speechSynthesis.speak(utter);
    } catch (_) {
      this.isSpeaking = false;
    }
  }

  #renderListeningVisual(active, awake) {
    this.els.bar?.classList.toggle('voice-alexa-listening', active);
    this.els.bar?.classList.toggle('voice-alexa-awake', active && awake);
    this.els.ring?.classList.toggle('active', active);
    this.els.ring?.classList.toggle('awake', active && awake);
    if (this.els.btnToggle) {
      this.els.btnToggle.classList.toggle('btn-danger', active);
      this.els.btnToggle.classList.toggle('btn-info', !active);
      this.els.btnToggle.classList.toggle('text-dark', !active);
      this.els.btnToggle.textContent = active ? `Apagar ${WAKE_WORD_NAME}` : `Activar ${WAKE_WORD_NAME}`;
    }
    this.onListeningState?.(active, awake);
  }

  #setStatus(label, badgeClass) {
    if (!this.els.statusPill) return;
    this.els.statusPill.textContent = label;
    this.els.statusPill.className = `badge ${badgeClass}`;
  }
}
