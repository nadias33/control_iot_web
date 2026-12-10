/**
 * @file voice-parser.js
 * Intérprete puro en español estilo bocina inteligente ("Alexa") para los 13 comandos reales
 * de la excavadora IoT (catálogo NO. 555-104). Sin dependencias de DOM ni red.
 */

export const DEFAULT_VOICE_CATALOG = Object.freeze({
  AVANZAR: { codigo: 1, id_comando: 1, nombre: 'AVANZAR', timed: true },
  RETROCEDER: { codigo: 2, id_comando: 2, nombre: 'RETROCEDER', timed: true },
  GIRAR_IZQUIERDA: { codigo: 3, id_comando: 3, nombre: 'GIRAR_IZQUIERDA', timed: true },
  GIRAR_DERECHA: { codigo: 4, id_comando: 4, nombre: 'GIRAR_DERECHA', timed: true },
  SUBIR_GARRA: { codigo: 5, id_comando: 5, nombre: 'SUBIR_GARRA', timed: true },
  BAJAR_GARRA: { codigo: 6, id_comando: 6, nombre: 'BAJAR_GARRA', timed: true },
  LUZ: { codigo: 7, id_comando: 7, nombre: 'LUZ', timed: false },
  SONIDO: { codigo: 8, id_comando: 8, nombre: 'SONIDO', timed: false },
  DETENER: { codigo: 9, id_comando: 9, nombre: 'DETENER', timed: false },
  CABINA_IZQUIERDA: { codigo: 10, id_comando: 21, nombre: 'CABINA_IZQUIERDA', timed: true },
  CABINA_DERECHA: { codigo: 11, id_comando: 22, nombre: 'CABINA_DERECHA', timed: true },
  VELOCIDAD: { codigo: 12, id_comando: 23, nombre: 'VELOCIDAD', timed: false },
  DEMO_AUTO: { codigo: 13, id_comando: 24, nombre: 'DEMO_AUTO', timed: false }
});

const NUMBER_WORDS = {
  un: 1,
  uno: 1,
  una: 1,
  dos: 2,
  tres: 3,
  cuatro: 4,
  cinco: 5
};

const NEGATION_PATTERNS = [
  /\bno\s+(te\s+)?(avances|avanza|retrocedas|retrocede|gires|gira|girar|subas|suba|bajes|baja|muevas|mueva|enciendas|prendas|detengas|pares|frenes|hagas|ejecutes|actives|rotes|rotar)\b/,
  /\b(mejor\s+no|nunca|jamas|cancela|cancelar|olvidalo|ni\s+se\s+te\s+ocurra|no\s+quiero\s+que|tampoco)\b/,
  /^no\b/
];

const AMBIGUITY_PATTERNS = [
  /\b(muevelo|mueve\s+algo|haz\s+algo|por\s+ahi|para\s+alla|como\s+tu\s+quieras|lo\s+que\s+sea|tal\s+vez|quizas?|no\s+se)\b/,
  /\b(avanza|retrocede|gira|sube|baja|rota|prende)\b.*\bo\b.*\b(avanza|retrocede|gira|sube|baja|rota|prende|detente|izquierda|derecha|arriba|abajo)\b/
];

const SEQUENCE_PATTERNS = [
  /\b(y\s+luego|y\s+despues|despues|luego|primero|seguido\s+de|a\s+continuacion|al\s+mismo\s+tiempo)\b/
];

const INTENT_DETECTORS = {
  avanzar: /\b(avanza|avanzar|adelante|frente|camina|sigue)\b/,
  retroceder: /\b(retrocede|retroceder|reversa|atras|regresa)\b/,
  izquierda: /\b(izquierda|izquierdo|izq)\b/,
  derecha: /\b(derecha|derecho|der)\b/,
  subir: /\b(sube|subir|levanta|levantar|eleva|elevar|arriba)\b/,
  bajar: /\b(baja|bajar|cava|cavar|excava|excavar|abajo)\b/,
  cabina: /\b(cabina|torreta)\b/,
  girar: /\b(gira|girar|rota|rotar|voltea|voltear|dobla|doblar|vuelta)\b/,
  luz: /\b(luz|luces|faro|faros|ilumina|iluminar)\b/,
  sonido: /\b(sonido|bocina|claxon|musica|pita|pitar)\b/,
  velocidad: /\b(velocidad|rapido|lento|turbo)\b/,
  demo: /\b(demo|demostracion|automatico|automatica)\b/,
  detener: /\b(deten|detente|detener|alto|para|parar|frena|frenar|stop|quieto|quieta|basta)\b/
};

export const WAKE_WORD_NAME = 'Mickey';

// Variantes fonéticas comunes de "Mickey" en reconocimiento de voz español (es-MX / es-ES)
const WAKE_WORD_REGEX = /^(?:(?:oye|hey|ok|okay|hola)\s+)?(?:mickey|miki|mikey|micky|miqui|micki|mickie)(?:\s+mouse)?(?:\s+(.*))?$/;

const SPEECH_REPLIES = {
  AVANZAR: 'Listo, avanzando excavadora',
  RETROCEDER: 'Listo, retrocediendo excavadora',
  GIRAR_IZQUIERDA: 'Listo, girando a la izquierda',
  GIRAR_DERECHA: 'Listo, girando a la derecha',
  SUBIR_GARRA: 'Listo, subiendo la garra',
  BAJAR_GARRA: 'Listo, bajando la garra',
  CABINA_IZQUIERDA: 'Listo, girando cabina a la izquierda',
  CABINA_DERECHA: 'Listo, girando cabina a la derecha',
  LUZ: 'Listo, alternando luces',
  SONIDO: 'Listo, activando sonido',
  VELOCIDAD: 'Listo, cambiando velocidad',
  DEMO_AUTO: 'Listo, activando modo demo',
  DETENER: 'Excavadora detenida'
};

/**
 * Detecta la palabra de activación "Mickey" (estilo Alexa).
 * - "Mickey" solo -> { hasWakeWord: true, isWakeOnly: true, remainder: '' }
 * - "Mickey gira derecha" -> { hasWakeWord: true, isWakeOnly: false, remainder: 'gira derecha' }
 * - "hola que tal" -> { hasWakeWord: false, isWakeOnly: false, remainder: 'hola que tal' }
 */
export function detectWakeWord(rawText) {
  const base = String(rawText || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!base) {
    return { hasWakeWord: false, isWakeOnly: false, remainder: '' };
  }

  const match = base.match(WAKE_WORD_REGEX);
  if (!match) {
    return { hasWakeWord: false, isWakeOnly: false, remainder: base };
  }

  const remainder = String(match[1] || '')
    .replace(/\bpor\s+favor\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  return {
    hasWakeWord: true,
    isWakeOnly: remainder.length === 0,
    remainder
  };
}

const CONFIRM_YES_REGEX = /^(?:si|sip|claro|ok|okay|confirmo|confirmar|confirma|ejecuta|ejecutar|dale|adelante|hazlo|afirmativo|listo|va)$/;
const CONFIRM_NO_REGEX = /^(?:no|nop|cancelar|cancela|anular|anula|olvidalo|mejor\s+no|negativo)$/;

/**
 * Interpreta una respuesta hablada o escrita de confirmación antes de ejecutar una orden.
 * Devuelve 'CONFIRM', 'CANCEL' o null si no es una respuesta de confirmación.
 */
export function parseVoiceConfirmation(rawText) {
  const cleaned = normalizeVoiceText(rawText);
  if (!cleaned) return null;
  if (CONFIRM_YES_REGEX.test(cleaned)) return 'CONFIRM';
  if (CONFIRM_NO_REGEX.test(cleaned)) return 'CANCEL';
  return null;
}

export function normalizeVoiceText(rawText) {
  let cleaned = String(rawText || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Quita palabra de activación "Mickey" y muletillas de cortesía
  const wake = detectWakeWord(cleaned);
  if (wake.hasWakeWord) {
    cleaned = wake.remainder;
  }

  cleaned = cleaned
    .replace(/^(oye|hey|ok|okay|hola)\s+/g, '')
    .replace(/^(alexa|excavadora|robot|maquina|control)\s+/g, '')
    .replace(/\bpor\s+favor\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  return cleaned;
}

export function extractDurationMs(normText) {
  const numMatch = normText.match(/\b([1-5])\s*(segundos?|seg)\b/);
  if (numMatch) {
    return Math.min(5000, Math.max(500, Number(numMatch[1]) * 1000));
  }
  const wordMatch = normText.match(/\b(un|uno|una|dos|tres|cuatro|cinco)\s*(segundos?|seg)\b/);
  if (wordMatch && NUMBER_WORDS[wordMatch[1]]) {
    return NUMBER_WORDS[wordMatch[1]] * 1000;
  }
  return 0;
}

function hasMultiInstruction(normText) {
  for (const pat of SEQUENCE_PATTERNS) {
    if (pat.test(normText)) return true;
  }
  if (` ${normText} `.includes(' y ') || ` ${normText} `.includes(' e ')) {
    const matched = new Set(
      Object.entries(INTENT_DETECTORS)
        .filter(([, rx]) => rx.test(normText))
        .map(([k]) => k)
    );
    const hasBothSides = matched.has('izquierda') && matched.has('derecha');
    const hasBothVert = matched.has('subir') && matched.has('bajar');
    const hasBothLin = matched.has('avanzar') && matched.has('retroceder');
    if (hasBothSides || hasBothVert || hasBothLin) return true;

    const coreActions = [...matched].filter((k) => !['izquierda', 'derecha', 'cabina', 'girar'].includes(k));
    if (coreActions.length >= 2) return true;
    if (coreActions.length >= 1 && (matched.has('izquierda') || matched.has('derecha') || matched.has('cabina'))) {
      return true;
    }
  }
  return false;
}

export function buildVoiceCatalogMap(commandsList = []) {
  const map = {};
  for (const [k, v] of Object.entries(DEFAULT_VOICE_CATALOG)) {
    map[k] = { ...v };
  }
  if (!Array.isArray(commandsList)) return map;

  const aliases = {
    AVANZAR: ['AVANZAR', 'ADELANTE', 'FORWARD'],
    RETROCEDER: ['RETROCEDER', 'ATRAS', 'BACKWARD'],
    GIRAR_IZQUIERDA: ['GIRAR_IZQUIERDA', 'GIRAR_IZQ', 'IZQUIERDA'],
    GIRAR_DERECHA: ['GIRAR_DERECHA', 'GIRAR_DER', 'DERECHA'],
    SUBIR_GARRA: ['SUBIR_GARRA', 'SUBIR_PALA', 'SUBIR_BRAZO'],
    BAJAR_GARRA: ['BAJAR_GARRA', 'BAJAR_PALA', 'BAJAR_BRAZO', 'CAVAR'],
    LUZ: ['LUZ', 'LUCES', 'LIGHT'],
    SONIDO: ['SONIDO', 'MUSICA', 'BOCINA', 'CLAXON'],
    DETENER: ['DETENER', 'STOP', 'PARAR'],
    CABINA_IZQUIERDA: ['CABINA_IZQUIERDA', 'CABINA_IZQ', 'GIRAR_CABINA_IZQ'],
    CABINA_DERECHA: ['CABINA_DERECHA', 'CABINA_DER', 'GIRAR_CABINA_DER'],
    VELOCIDAD: ['VELOCIDAD', 'SPEED'],
    DEMO_AUTO: ['DEMO_AUTO', 'DEMO', 'ONE_KEY_DEMO']
  };

  for (const item of commandsList) {
    if (!item || item.activo === false) continue;
    const norm = String(item.nombre || '')
      .trim()
      .toUpperCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[\s-]+/g, '_');

    let matchedKey = null;
    for (const [key, list] of Object.entries(aliases)) {
      if (list.includes(norm)) {
        matchedKey = key;
        break;
      }
    }
    if (matchedKey) {
      map[matchedKey] = {
        codigo: Number(item.codigo),
        id_comando: Number(item.id_comando),
        nombre: String(item.nombre),
        timed: DEFAULT_VOICE_CATALOG[matchedKey]?.timed ?? true
      };
    }
  }
  return map;
}

/**
 * Interpreta una frase hablada en español hacia un comando único del catálogo real.
 */
export function parseVoiceCommand(transcript, catalogMap = DEFAULT_VOICE_CATALOG) {
  const original = String(transcript || '').trim();
  const norm = normalizeVoiceText(original);

  if (!norm || norm.length < 2) {
    return { valid: false, transcript: original, reason: 'Silencio o frase vacía.' };
  }

  for (const pat of NEGATION_PATTERNS) {
    if (pat.test(norm)) {
      return { valid: false, transcript: original, reason: 'Orden rechazada por contener negación.' };
    }
  }

  for (const pat of AMBIGUITY_PATTERNS) {
    if (pat.test(norm)) {
      return { valid: false, transcript: original, reason: 'Orden ambigua. Di un movimiento concreto.' };
    }
  }

  if (hasMultiInstruction(norm)) {
    return { valid: false, transcript: original, reason: 'Di solo un movimiento por orden.' };
  }

  let commandKey = null;

  if (INTENT_DETECTORS.detener.test(norm)) {
    commandKey = 'DETENER';
  } else if (INTENT_DETECTORS.cabina.test(norm)) {
    // "girar cabina izquierda" -> CABINA_IZQUIERDA; "girar cabina derecha" o "girar cabina" -> CABINA_DERECHA
    if (INTENT_DETECTORS.izquierda.test(norm)) {
      commandKey = 'CABINA_IZQUIERDA';
    } else {
      commandKey = 'CABINA_DERECHA';
    }
  } else if (INTENT_DETECTORS.subir.test(norm)) {
    commandKey = 'SUBIR_GARRA';
  } else if (INTENT_DETECTORS.bajar.test(norm)) {
    commandKey = 'BAJAR_GARRA';
  } else if (INTENT_DETECTORS.izquierda.test(norm)) {
    commandKey = 'GIRAR_IZQUIERDA';
  } else if (INTENT_DETECTORS.derecha.test(norm)) {
    commandKey = 'GIRAR_DERECHA';
  } else if (INTENT_DETECTORS.avanzar.test(norm)) {
    commandKey = 'AVANZAR';
  } else if (INTENT_DETECTORS.retroceder.test(norm)) {
    commandKey = 'RETROCEDER';
  } else if (INTENT_DETECTORS.luz.test(norm)) {
    commandKey = 'LUZ';
  } else if (INTENT_DETECTORS.sonido.test(norm)) {
    commandKey = 'SONIDO';
  } else if (INTENT_DETECTORS.velocidad.test(norm)) {
    commandKey = 'VELOCIDAD';
  } else if (INTENT_DETECTORS.demo.test(norm)) {
    commandKey = 'DEMO_AUTO';
  }

  if (!commandKey || !catalogMap[commandKey]) {
    return {
      valid: false,
      transcript: original,
      reason: `No reconocí un movimiento válido en "${original}".`
    };
  }

  const entry = catalogMap[commandKey];
  const duracionMs = entry.timed ? extractDurationMs(norm) : 0;

  return {
    valid: true,
    transcript: original,
    commandKey,
    id_comando: entry.id_comando,
    codigo: entry.codigo,
    nombre: entry.nombre,
    duracion_ms: duracionMs,
    origen: `VOZ_${entry.nombre}`.slice(0, 30),
    speechReply: SPEECH_REPLIES[commandKey] || `Ejecutando ${entry.nombre}`,
    reason: duracionMs > 0 ? `Duración solicitada: ${duracionMs / 1000} s` : 'Comando directo'
  };
}
