import test from 'node:test';
import assert from 'node:assert/strict';

import {
  WAKE_WORD_NAME,
  detectWakeWord,
  normalizeVoiceText,
  extractDurationMs,
  buildVoiceCatalogMap,
  parseVoiceCommand,
  parseVoiceConfirmation
} from '../js/voice/voice-parser.js';

const MOCK_CATALOG = [
  { id_comando: 1, nombre: 'AVANZAR', codigo: 1, activo: true },
  { id_comando: 2, nombre: 'RETROCEDER', codigo: 2, activo: true },
  { id_comando: 3, nombre: 'GIRAR_IZQUIERDA', codigo: 3, activo: true },
  { id_comando: 4, nombre: 'GIRAR_DERECHA', codigo: 4, activo: true },
  { id_comando: 5, nombre: 'SUBIR_GARRA', codigo: 5, activo: true },
  { id_comando: 6, nombre: 'BAJAR_GARRA', codigo: 6, activo: true },
  { id_comando: 7, nombre: 'LUZ', codigo: 7, activo: true },
  { id_comando: 8, nombre: 'SONIDO', codigo: 8, activo: true },
  { id_comando: 9, nombre: 'DETENER', codigo: 9, activo: true },
  { id_comando: 21, nombre: 'CABINA_IZQUIERDA', codigo: 10, activo: true },
  { id_comando: 22, nombre: 'CABINA_DERECHA', codigo: 11, activo: true },
  { id_comando: 23, nombre: 'VELOCIDAD', codigo: 12, activo: true },
  { id_comando: 24, nombre: 'DEMO_AUTO', codigo: 13, activo: true }
];

test('detectWakeWord reconoce Mickey (solo o con comando) e ignora plática normal', () => {
  assert.equal(WAKE_WORD_NAME, 'Mickey');
  assert.deepEqual(detectWakeWord('Mickey'), { hasWakeWord: true, isWakeOnly: true, remainder: '' });
  assert.deepEqual(detectWakeWord('Oye Miki'), { hasWakeWord: true, isWakeOnly: true, remainder: '' });
  assert.deepEqual(detectWakeWord('Mickey gira derecha'), {
    hasWakeWord: true,
    isWakeOnly: false,
    remainder: 'gira derecha'
  });
  assert.deepEqual(detectWakeWord('Mikey girar cabina izquierda'), {
    hasWakeWord: true,
    isWakeOnly: false,
    remainder: 'girar cabina izquierda'
  });
  assert.equal(detectWakeWord('mira como avanza la presentacion').hasWakeWord, false);
});

test('normalizeVoiceText quita acentos y palabra de activación estilo Alexa', () => {
  assert.equal(normalizeVoiceText('¡Mickey, gira derecha por favor!'), 'gira derecha');
  assert.equal(normalizeVoiceText('Oye Miki girar cabina'), 'girar cabina');
});

test('parseVoiceCommand reconoce los 13 movimientos naturales de excavadora', () => {
  const catalog = buildVoiceCatalogMap(MOCK_CATALOG);

  const cases = [
    ['gira derecha', 'GIRAR_DERECHA', 4],
    ['gira a la izquierda', 'GIRAR_IZQUIERDA', 3],
    ['girar cabina', 'CABINA_DERECHA', 22],
    ['girar cabina izquierda', 'CABINA_IZQUIERDA', 21],
    ['alexa avanza dos segundos', 'AVANZAR', 1],
    ['retrocede', 'RETROCEDER', 2],
    ['sube la pala', 'SUBIR_GARRA', 5],
    ['baja la garra', 'BAJAR_GARRA', 6],
    ['prende la luz', 'LUZ', 7],
    ['toca el claxon', 'SONIDO', 8],
    ['cambia la velocidad', 'VELOCIDAD', 23],
    ['activa modo demo', 'DEMO_AUTO', 24],
    ['detente', 'DETENER', 9]
  ];

  for (const [phrase, expectedName, expectedId] of cases) {
    const out = parseVoiceCommand(phrase, catalog);
    assert.equal(out.valid, true, `Debió aceptar: ${phrase}`);
    assert.equal(out.nombre, expectedName);
    assert.equal(out.id_comando, expectedId);
  }

  assert.equal(extractDurationMs('avanza dos segundos'), 2000);
  assert.equal(parseVoiceCommand('avanza 3 segundos', catalog).duracion_ms, 3000);
});

test('parseVoiceCommand rechaza negaciones, ambigüedad y órdenes múltiples', () => {
  const catalog = buildVoiceCatalogMap(MOCK_CATALOG);
  const rejected = [
    '',
    'no avances',
    'no gires la cabina',
    'mejor no bajes la pala',
    'haz algo por ahí',
    'avanza o gira derecha',
    'avanza y luego sube la pala',
    'gira derecha y prende la luz'
  ];

  for (const phrase of rejected) {
    const out = parseVoiceCommand(phrase, catalog);
    assert.equal(out.valid, false, `Debió rechazar: ${phrase}`);
  }
});

test('parseVoiceConfirmation reconoce confirmaciones y cancelaciones habladas antes de ejecutar', () => {
  for (const ok of ['sí', 'si', 'Confirmar', 'ok', 'Mickey sí', 'dale', 'ejecutar']) {
    assert.equal(parseVoiceConfirmation(ok), 'CONFIRM', `Debió confirmar: ${ok}`);
  }
  for (const cancel of ['no', 'cancelar', 'mejor no', 'anular', 'Mickey cancelar']) {
    assert.equal(parseVoiceConfirmation(cancel), 'CANCEL', `Debió cancelar: ${cancel}`);
  }
  assert.equal(parseVoiceConfirmation('gira derecha'), null);
});
