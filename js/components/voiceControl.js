import { buildVoiceCatalogMap, parseVoiceCommand } from '../voice/voice-parser.js';

/**
 * Bocina Inteligente ("Modo Alexa") integrada directamente dentro de la vista Control.
 * Escucha órdenes en español ("gira derecha", "girar cabina", "avanza", "sube la pala", "detente"),
 * responde con voz sintetizada y ejecuta cada movimiento en Control + RDS + Monitoreo.
 */
export class VoiceControl {
  constructor({ onExecuteCommand = null, onLog = null, onGoToMonitoreo = null } = {}) {
    this.onExecuteCommand = onExecuteCommand;
    this.onAppLog = onLog;
    this.onGoToMonitoreo = onGoToMonitoreo;

    this.catalogMap = buildVoiceCatalogMap();
    this.recognition = null;
    this.listening = false;
    this.wantContinuous = true;
    this.speakBack = true;
    this.isSpeaking = false;
    this.restartTimer = null;
    this.durationStopTimer = null;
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
      chkContinuous: id('chkVoiceContinuous'),
      chkSpeakBack: id('chkVoiceSpeakBack'),
      textInput: id('voiceTextInput'),
      btnTextSend: id('btnVoiceTextSend'),
      btnGoMon: id('btnVoiceGoMonitoreo')
    };
  }

  #bindEvents() {
    this.els.btnToggle?.addEventListener('click', () => this.toggleListening());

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
        'Este navegador no incluye reconocimiento de voz nativo. Usa el campo de texto ("gira derecha", "girar cabina") o abre en Chrome/Edge.';
    }
  }

  toggleListening() {
    if (this.listening) {
      this.stopListening('Micrófono apagado');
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
    this.#renderListeningVisual(true);
    this.#setStatus('Escuchando...', 'bg-info text-dark');
    if (this.els.heardText) {
      this.els.heardText.textContent = 'Di una orden: "gira derecha", "girar cabina", "avanza", "sube la pala", "detente"...';
    }
    this.onAppLog?.('[VOZ ALEXA] Bocina inteligente activada (escuchando en español).');
    this.#spawnRecognition();
  }

  stopListening(reason = 'Detenido') {
    this.listening = false;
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
    this.#renderListeningVisual(false);
    this.#setStatus('En espera', 'bg-secondary');
    if (reason && this.els.heardText && reason !== 'Cierre') {
      this.els.heardText.textContent = `Bocina en pausa (${reason}). Toca el micrófono para hablar.`;
    }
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

        if (interim.trim() && this.els.heardText) {
          this.els.heardText.textContent = `Escuchando: "${interim.trim()}"...`;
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
        // no-speech o aborted se reinician suavemente si sigue en escucha continua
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
          }, 260);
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

    // Evita eco duplicado idéntico en menos de 900 ms
    const now = Date.now();
    if (fromSpeech && text.toLowerCase() === this.lastExecutedText && now - this.lastExecutedAtMs < 900) {
      return;
    }

    const parsed = parseVoiceCommand(text, this.catalogMap);
    if (!parsed.valid) {
      if (this.els.heardText) {
        this.els.heardText.textContent = `"${text}" -> ${parsed.reason}`;
      }
      this.#setStatus('No reconocido', 'bg-warning text-dark');
      this.onAppLog?.(`[VOZ] "${text}" rechazada: ${parsed.reason}`);
      this.#speak('No entendí esa orden, repite un movimiento');
      return;
    }

    this.lastExecutedText = text.toLowerCase();
    this.lastExecutedAtMs = now;
    this.cancelPendingTimers();

    if (this.els.heardText) {
      this.els.heardText.textContent = `"${text}" -> ${parsed.nombre} (registrando en Control y Monitoreo)`;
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

    // Si el operador pidió duración explícita (ej. "avanza 2 segundos"), detiene automáticamente al terminar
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
      // Pausa breve de escucha para no captar la propia respuesta de la bocina
      this.isSpeaking = true;
      if (this.recognition) {
        try {
          this.recognition.stop();
        } catch (_) {}
      }
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(phrase);
      utter.lang = 'es-MX';
      utter.rate = 1.05;
      utter.onend = () => {
        this.isSpeaking = false;
        if (this.listening && this.wantContinuous) {
          setTimeout(() => this.#spawnRecognition(), 220);
        }
      };
      utter.onerror = () => {
        this.isSpeaking = false;
        if (this.listening && this.wantContinuous) {
          setTimeout(() => this.#spawnRecognition(), 220);
        }
      };
      window.speechSynthesis.speak(utter);
    } catch (_) {
      this.isSpeaking = false;
    }
  }

  #renderListeningVisual(active) {
    this.els.bar?.classList.toggle('voice-alexa-listening', active);
    this.els.ring?.classList.toggle('active', active);
    if (this.els.btnToggle) {
      this.els.btnToggle.classList.toggle('btn-danger', active);
      this.els.btnToggle.classList.toggle('btn-info', !active);
      this.els.btnToggle.classList.toggle('text-dark', !active);
      this.els.btnToggle.textContent = active ? 'Apagar Bocina' : 'Activar Bocina';
    }
  }

  #setStatus(label, badgeClass) {
    if (!this.els.statusPill) return;
    this.els.statusPill.textContent = label;
    this.els.statusPill.className = `badge ${badgeClass}`;
  }
}
