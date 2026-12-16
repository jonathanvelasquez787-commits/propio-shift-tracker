import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { parse } from 'acorn';

function functions(file, names) {
  const source = fs.readFileSync(new URL(file, import.meta.url), 'utf8');
  const declarations = parse(source, { ecmaVersion: 'latest', sourceType: 'module' }).body
    .map(node => node.declaration || node).filter(node => node.type === 'FunctionDeclaration');
  return names.map(name => {
    const node = declarations.find(node => node.id.name === name);
    assert.ok(node, name);
    return source.slice(node.start, node.end);
  }).join('\n');
}

const pad = value => String(value).padStart(2, '0');
const dayKey = (date = new Date()) => `${pad(date.getMonth() + 1)}/${pad(date.getDate())}/${date.getFullYear()}`;

function harness() {
  const values = new Map(), writes = [];
  const h = vm.createContext({ Date, STORAGE_KEY: 'state', CALLS_KEY: 'calls', SETTINGS_KEY: 'settings',
    state: { events: [], shiftStartedAt: new Date().toISOString(), shiftEndedAt: null },
    calls: Array.from({ length: 50 }, (_, index) => ({ id: `c${index}`, callDate: dayKey(), pay: '1.00' })),
    settings: { adherenceGraceMin: 5 }, computed: 0,
    localStorageRevision: { isCurrent: () => true, record() {} }, settingsWithinBudget: () => true,
    reportLocalPersistenceFailure() {}, STORAGE_QUOTA_TOAST: 'write rejected', toast() {}, render() {},
    todayCallDateKey: dayKey,
    callsForDay: () => [], callDateKeyFromValue: value => value,
    callDateToDate: key => new Date(Number(key.slice(6)), Number(key.slice(0, 2)) - 1, Number(key.slice(3, 5))),
    localStorage: { getItem: key => values.get(key) ?? null, setItem(key, value) { writes.push(key); values.set(key, value); }, removeItem: key => values.delete(key) },
    orderDayInfo: key => { h.computed++; return { key, status: 'ok' }; } });
  vm.runInContext('let storageSnapshotPending = false;\nlet pastDaysRevision = 0;\nconst MI_ORDEN_HISTORY_DAYS = 90;\n'
    + 'let miOrdenHistoryCache = { signature: \'\', at: 0, days: [], refs: null };\n'
    + functions('../js/app-main.js', ['safeLocalStorageSet', 'canPersistLocalChanges', 'saveAll', 'persistFullSnapshot', 'saveStateOnly',
      'saveSettingsOnly', 'liveChangeIsToday', 'orderDayKeyOffset', 'orderPastDays', 'withReportCallReadIndex']), h);
  h.saveAll({ render: false });
  writes.length = 0;
  return { h, writes };
}

test('llamada, break y lunch de hoy guardan solo el estado, sin reescribir las llamadas', () => {
  const { h, writes } = harness();
  h.state.activePause = { type: 'break', startedAt: new Date().toISOString() };
  assert.equal(h.saveAll({ live: true }), true);
  assert.deepEqual(writes, ['state']);
});

test('un guardado completo solo escribe las claves que cambiaron', () => {
  const { h, writes } = harness();
  h.state.events.push({ id: 'e' });
  h.saveAll({ render: false });
  assert.deepEqual(writes, ['state']);
  writes.length = 0;
  h.calls = [...h.calls, { id: 'nueva', callDate: dayKey(), pay: '2.00' }];
  h.saveAll({ render: false });
  assert.deepEqual(writes, ['calls']);
});

test('Mi orden no recalcula 90 días al guardar llamada, break o lunch de hoy', () => {
  const { h } = harness();
  const today = dayKey();
  h.orderPastDays(today);
  assert.equal(h.computed, 90);
  h.state.activePause = { type: 'break', startedAt: new Date().toISOString() };
  h.saveAll({ live: true });
  h.saveStateOnly({ live: true });
  h.saveAll({ pastDays: false });
  h.orderPastDays(today);
  assert.equal(h.computed, 90, 'lo de hoy no toca días pasados');
});

test('Mi orden sí recalcula cuando pudo cambiar un día pasado', () => {
  const today = dayKey();
  const cases = {
    'guardado completo': h => h.saveAll({ render: false }),
    'solo estado (notas del día, etc.)': h => h.saveStateOnly(),
    'solo ajustes': h => h.saveSettingsOnly(),
    'ajustes reemplazados': h => { h.settings = { adherenceGraceMin: 5 }; },
    'estado reemplazado': h => { h.state = { events: [], shiftStartedAt: null, shiftEndedAt: null }; },
    'otra tolerancia': h => { h.settings.adherenceGraceMin = 10; },
    'turno abierto desde ayer': h => {
      const yesterday = new Date(); yesterday.setDate(yesterday.getDate() - 1);
      h.state.shiftStartedAt = yesterday.toISOString();
      h.saveAll({ live: true });
    },
  };
  for (const [name, change] of Object.entries(cases)) {
    const { h } = harness();
    h.orderPastDays(today);
    change(h);
    h.orderPastDays(today);
    assert.equal(h.computed, 180, name);
  }
});

test('con un turno abierto desde ayer, Mi orden se refresca a los 30 s y no a los 10 min', () => {
  const { h } = harness();
  const today = dayKey();
  const yesterday = new Date(); yesterday.setDate(yesterday.getDate() - 1);
  h.state.shiftStartedAt = yesterday.toISOString();
  h.orderPastDays(today);
  const realNow = Date.now;
  try {
    h.Date = class extends Date { static now() { return realNow() + 31000; } };
    vm.runInContext('Date = globalThis.Date', h);
    h.orderPastDays(today);
    assert.equal(h.computed, 180);
  } finally { vm.runInContext('Date = globalThis.Date', h); }
});
