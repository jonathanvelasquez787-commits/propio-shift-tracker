import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { setAppCalls, setAppSettings, setAppState } from '../js/app-context.js';
import { configureGameContext, createDefaultGameState, ensureGameState, normalizeGameState, onReinforcementCallsChanged } from '../js/reinforcement.js';
import { configurePositiveReinforcementContext } from '../js/positive-reinforcement.js';

// Hoy = 17 de diciembre de 2026 (mediodía local), fijo para que los días cuenten igual en cualquier computadora.
const NOW = new Date(2026, 11, 17, 12, 0, 0).getTime();
beforeEach(t => t.mock.timers.enable({ apis: ['Date'], now: NOW }));

const key = (date) => `${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')}/${date.getFullYear()}`;
const daysAgo = (days) => key(new Date(2026, 11, 17 - days));
const callReceipt = (day, id) => [`reinforce-call:${day}:${id}`, { dayKey: day, feedback: true }];

test('los recibos de hace más de 14 días se podan y los recientes se conservan', () => {
  const recent = daysAgo(14), old = daysAgo(15);
  const raw = { ledger: Object.fromEntries([
    callReceipt(old, 'a'), callReceipt(recent, 'b'), callReceipt(daysAgo(0), 'c'),
    [`money-hit:${old}:25`, true], [`money-hit:${recent}:25`, true],
    [`pause-return:${old}:123`, { type: 'pause', dayKey: old, onTime: true, endedAt: '2026-11-01T13:00:00.000Z' }],
    [`pause-return:${recent}:123`, { type: 'pause', dayKey: recent, onTime: true, endedAt: '2026-12-03T13:00:00.000Z' }],
    [`idle-support:${old}:9`, { elapsedMs: 1000 }], [`idle-support:${recent}:9`, { elapsedMs: 1000 }],
    [`dropped-support:${old}`, true], [`dropped-support:${recent}`, true],
  ]) };
  const kept = Object.keys(normalizeGameState(raw, { now: NOW }).ledger).sort();
  assert.deepEqual(kept, [
    `dropped-support:${recent}`, `idle-support:${recent}:9`, `money-hit:${recent}:25`,
    `pause-return:${recent}:123`, `reinforce-call:${recent}:b`, `reinforce-call:${daysAgo(0)}:c`,
  ].sort());
});

test('sin la hora de hoy normalizar no poda y una clave con día ilegible no se borra', () => {
  const old = daysAgo(400);
  const raw = { ledger: Object.fromEntries([callReceipt(old, 'a'), ['reinforce-call:sin-fecha:x', true]]) };
  assert.equal(Object.keys(normalizeGameState(raw).ledger).length, 2);
  assert.deepEqual(Object.keys(normalizeGameState(raw, { now: NOW }).ledger), ['reinforce-call:sin-fecha:x']);
});

test('tres años de anotaciones (24 llamadas al día) ya no llenan los 2 MiB de la nube', () => {
  const ledger = {};
  for (let day = 0; day < 1100; day += 1) {
    const dayKey = daysAgo(day);
    for (let n = 0; n < 24; n += 1) { const [k, v] = callReceipt(dayKey, `call-${day}-${n}`); ledger[k] = v; }
  }
  const before = JSON.stringify({ game: { ledger } }).length;
  assert.ok(before > 2 * 1024 * 1024, `antes pesaba ${before} bytes`);
  const pruned = normalizeGameState({ ledger }, { now: NOW });
  const after = JSON.stringify({ game: pruned }).length;
  assert.equal(Object.keys(pruned.ledger).length, 15 * 24);
  assert.ok(after < 100 * 1024, `después pesa ${after} bytes`);
});

test('ensureGameState poda el estado vivo y no toca lo de hoy', () => {
  const ledger = Object.fromEntries([callReceipt(daysAgo(60), 'viejo'), callReceipt(daysAgo(0), 'hoy')]);
  setAppState({ game: { ...createDefaultGameState(), ledger } });
  const game = ensureGameState();
  assert.deepEqual(Object.keys(game.ledger), [`reinforce-call:${daysAgo(0)}:hoy`]);
});

test('corregir una llamada de un día viejo no vuelve a crear recibos de dinero', (t) => {
  let saves = 0;
  const context = {
    callDateKeyFromValue: (value) => value || '', callsForDay: () => [], convertedAmountText: () => '',
    effectiveDailyGoal: () => ({ usd: 10 }), higherRateBonusForCall: () => null,
    importedCallStats: () => ({ earnings: 50 }), money: (value) => `$${value}`,
    saveSettingsOnly: () => true, saveStateOnly: () => { saves += 1; return true; },
    todayCallDateKey: (date = new Date()) => key(date), getReinforcementWorkIntervals: () => undefined,
  };
  // La pantalla de refuerzo busca sus tarjetas por id; aquí no existe ninguna.
  const previousDocument = globalThis.document;
  globalThis.document = { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] };
  t.after(() => { globalThis.document = previousDocument; });
  configureGameContext(context);
  configurePositiveReinforcementContext({ ...context, closeModal() {}, escapeHtml: String, openModal() {} });
  setAppSettings({ reinforcement: {}, game: {} });
  setAppCalls([]);
  setAppState({ game: createDefaultGameState(), shiftStartedAt: null, shiftEndedAt: null, pauseHistory: [] });

  const oldDay = daysAgo(40), today = daysAgo(0);
  onReinforcementCallsChanged(oldDay);
  assert.deepEqual(Object.keys(ensureGameState().ledger), []);
  assert.equal(saves, 0);

  onReinforcementCallsChanged(today);
  assert.deepEqual(Object.keys(ensureGameState().ledger).sort(), [25, 50, 75, 100].map((pct) => `money-hit:${today}:${pct}`).sort());
  assert.ok(saves >= 1);
});
