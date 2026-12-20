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
// Reloj fijo para las pruebas que usan «hace 1 hora» o «hace 2 minutos»: con el reloj real, entre las 00:00 y las 01:00
// (hora del CI = UTC) ese «hace un rato» cae en el día anterior y la prueba falla sin que el código esté mal.
let clockAt = null;
const nowDate = () => new Date(clockAt ?? Date.now());
const pinnedDate = () => class extends Date {
  constructor(...args) { super(...(args.length ? args : [clockAt])); }
  static now() { return clockAt; }
};
const pinClockAtNoon = () => { const at = new Date(); at.setHours(12, 0, 0, 0); clockAt = at.getTime(); };
const dayKey = (date = nowDate()) => `${pad(date.getMonth() + 1)}/${pad(date.getDate())}/${date.getFullYear()}`;

function harness() {
  const values = new Map(), writes = [];
  const h = vm.createContext({ Date, currentLanguage: () => 'es', STORAGE_KEY: 'state', CALLS_KEY: 'calls', SETTINGS_KEY: 'settings',
    state: { events: [], shiftStartedAt: nowDate().toISOString(), shiftEndedAt: null },
    calls: Array.from({ length: 50 }, (_, index) => ({ id: `c${index}`, callDate: dayKey(), pay: '1.00' })),
    settings: { adherenceGraceMin: 5 }, computed: 0,
    localStorageRevision: { isCurrent: () => true, record() {} }, settingsWithinBudget: () => true,
    reportLocalPersistenceFailure() {}, STORAGE_QUOTA_TOAST: 'write rejected', toast() {}, render() {},
    todayCallDateKey: dayKey,
    callsForDay: () => [], callDateKeyFromValue: value => value,
    callDateToDate: key => new Date(Number(key.slice(6)), Number(key.slice(0, 2)) - 1, Number(key.slice(3, 5))),
    localStorage: { getItem: key => values.get(key) ?? null, setItem(key, value) { writes.push(key); values.set(key, value); }, removeItem: key => values.delete(key) },
    getActiveDayKey: () => h.state.activeDayKey || dayKey(), setAppState() {}, fmtTime: () => '', stopShiftAlarm() {},
    translateText: text => text, ui: (strings, ...values) => String.raw({ raw: strings }, ...values), formatMinutes: value => String(value),
    sameCallDay: (iso, key) => dayKey(new Date(iso)) === key, ACCIDENTAL_TOGGLE_GRACE_MIN: 10, interruptions: [],
    registerDayInterruption: (...args) => { h.interruptions.push(args); return { id: 'i' }; },
    setEvent: (type, title) => { h.state.events.unshift({ type, title }); return h.state.events[0]; },
    orderDayInfo: key => { h.computed++; return { key, status: 'ok' }; } });
  if (clockAt !== null) h.Date = pinnedDate();
  vm.runInContext('let storageSnapshotPending = false;\nlet pastDaysRevision = 0;\nconst MI_ORDEN_HISTORY_DAYS = 90;\n'
    + 'let miOrdenHistoryCache = { signature: \'\', at: 0, days: [], refs: null };\n'
    + functions('../js/app-main.js', ['safeLocalStorageSet', 'canPersistLocalChanges', 'saveAll', 'persistFullSnapshot', 'saveStateOnly',
      'saveSettingsOnly', 'liveChangeIsToday', 'shiftChangeIsTodayOnly', 'startShift', 'orderDayKeyOffset', 'orderPastDays',
      'withReportCallReadIndex']), h);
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

const daysFromToday = offset => { const date = nowDate(); date.setDate(date.getDate() + offset); return date; };

test('iniciar un turno de hoy no recalcula los 90 días de Mi orden', () => {
  const { h } = harness();
  const today = dayKey();
  h.state.shiftStartedAt = null;
  h.orderPastDays(today);
  assert.equal(h.computed, 90);
  h.startShift({});
  assert.ok(h.state.shiftStartedAt && !h.state.shiftEndedAt, 'el turno quedó abierto');
  h.orderPastDays(today);
  assert.equal(h.computed, 90, 'iniciar turno hoy no toca días pasados');
});

test('reanudar hoy un turno cerrado por accidente tampoco recalcula Mi orden', () => {
  pinClockAtNoon();
  try {
    const { h } = harness();
    const today = dayKey();
    h.state.shiftStartedAt = new Date(clockAt - 3600000).toISOString();
    h.state.shiftEndedAt = new Date(clockAt - 120000).toISOString();
    h.orderPastDays(today);
    h.startShift({ continueConfirmed: true });
    assert.equal(h.state.shiftEndedAt, null);
    assert.equal(h.interruptions.length, 1, 'se registró la interrupción');
    h.orderPastDays(today);
    assert.equal(h.computed, 90);
  } finally { clockAt = null; }
});

test('iniciar turno sí recalcula Mi orden cuando pudo cambiar un día pasado', () => {
  pinClockAtNoon();
  try {
    const cases = {
      'turno abierto desde ayer que se reutiliza': h => { h.state.shiftStartedAt = daysFromToday(-1).toISOString(); h.startShift({}); },
      'Propio trae la hora de otro día': h => { h.state.shiftStartedAt = null; h.startShift({ at: daysFromToday(-1).toISOString(), propio: true }); },
      'turno de ayer reanudado hoy': h => {
        h.state.shiftStartedAt = daysFromToday(-1).toISOString();
        h.state.shiftEndedAt = new Date(clockAt - 120000).toISOString();
        h.startShift({ continueConfirmed: true });
      },
      'la pantalla mira un día posterior a hoy': h => { h.state.shiftStartedAt = null; h.state.activeDayKey = dayKey(daysFromToday(1)); h.startShift({}); },
    };
    for (const [name, change] of Object.entries(cases)) {
      const { h } = harness();
      const viewed = name.startsWith('la pantalla') ? dayKey(daysFromToday(1)) : dayKey();
      if (viewed !== dayKey()) h.state.activeDayKey = viewed;
      h.orderPastDays(viewed);
      change(h);
      h.orderPastDays(viewed);
      assert.equal(h.computed, 180, name);
    }
  } finally { clockAt = null; }
});

function breakAlarmHarness(slots, taken = () => null, nowHour = 9) {
  const fixed = new Date(2026, 11, 18, nowHour, 0, 0).getTime();
  class FixedDate extends Date {
    constructor(...args) { if (args.length) super(...args); else super(fixed); }
    static now() { return fixed; }
  }
  const asked = [], alarms = [], stops = [];
  const key = dayKey(new Date(fixed));
  const h = vm.createContext({ Date: FixedDate, settings: { alertBeforeBreakMin: 10 },
    state: { shiftStartedAt: null, shiftEndedAt: null, activePause: null },
    todayCallDateKey: () => key, currentShiftAccountingDayKey: () => key, dayShiftBounds: () => ({ live: true }),
    getEffectiveScheduleForDay: () => slots, callDateToDate: () => new FixedDate(fixed),
    dateAtTime: (base, hhmm) => { const date = new FixedDate(base.getTime()); const [hh, mm] = hhmm.split(':').map(Number); date.setHours(hh, mm, 0, 0); return date; },
    pauseForSlot: slot => { asked.push(slot.name); return taken(slot); },
    breakStartAlarmActiveKey: null, breakStartAlarmFiredKeys: new Set(), startBreakStartAlarm: alarmKey => alarms.push(alarmKey),
    stopBreakStartAlarm: () => stops.push(1), toast() {}, translateText: text => text, renderAlertTemplate: () => '', timeLabel: String });
  vm.runInContext(functions('../js/app-main.js', ['checkBreakStartAlarm']), h);
  return { h, asked, alarms, stops, key };
}

test('el aviso de break no consulta llamadas, eventos ni pausas de bloques que ya pasaron o aún no llegan', () => {
  const slots = [
    { type: 'Break', name: 'Break 1', start: '08:00', startMin: 480 },
    { type: 'Lunch', name: 'Lunch', start: '09:05', startMin: 545 },
    { type: 'Break', name: 'Break 2', start: '12:00', startMin: 720 },
  ];
  const { h, asked, alarms, key } = breakAlarmHarness(slots);
  h.checkBreakStartAlarm();
  assert.deepEqual(asked, ['Lunch']);
  assert.deepEqual(alarms, [`${key}|Lunch|09:05`]);
});

test('el aviso de break sigue sin avisar un bloque ya tomado y pasa al siguiente de la ventana', () => {
  const slots = [
    { type: 'Break', name: 'Break 1', start: '09:03', startMin: 543 },
    { type: 'Break', name: 'Break 2', start: '09:08', startMin: 548 },
  ];
  const first = breakAlarmHarness(slots, slot => (slot.name === 'Break 1' ? { id: 'p' } : null));
  first.h.checkBreakStartAlarm();
  assert.deepEqual(first.asked, ['Break 1', 'Break 2']);
  assert.deepEqual(first.alarms, [`${first.key}|Break 2|09:08`]);
  const free = breakAlarmHarness(slots);
  free.h.checkBreakStartAlarm();
  assert.deepEqual(free.asked, ['Break 1']);
  assert.deepEqual(free.alarms, [`${free.key}|Break 1|09:03`]);
  const both = breakAlarmHarness(slots, () => ({ id: 'p' }));
  both.h.checkBreakStartAlarm();
  assert.deepEqual(both.alarms, []);
  assert.equal(both.stops.length, 1);
  const none = breakAlarmHarness([{ type: 'Break', name: 'Break 1', start: '12:00', startMin: 720 }]);
  none.h.checkBreakStartAlarm();
  assert.deepEqual([none.asked, none.alarms, none.stops.length], [[], [], 1]);
});

function endCallHarness({ saved = true, autoSave } = {}) {
  let renders = 0;
  const h = vm.createContext({ state: { activeCall: { startedAt: '2026-12-18T15:00:00.000Z' }, events: [] },
    saveStateOnly: () => saved, setAppState() {}, render: () => { renders++; } });
  h.autoSaveLiveCall = autoSave || (() => { h.render(); return true; });
  vm.runInContext(functions('../js/app-main.js', ['endCall']), h);
  return { h, renders: () => renders };
}

test('terminar una llamada dibuja la pantalla una sola vez, no antes y después de guardarla', () => {
  const { h, renders } = endCallHarness();
  assert.equal(h.endCall({ endedAt: '2026-12-18T15:10:00.000Z' }), true);
  assert.equal(h.state.activeCall, null);
  assert.equal(renders(), 1);
});

test('si guardar la llamada falla a medias, la pantalla igual se dibuja sin la llamada abierta y el error sigue', () => {
  const boom = new Error('boom');
  const { h, renders } = endCallHarness({ autoSave: () => { throw boom; } });
  assert.throws(() => h.endCall({ endedAt: '2026-12-18T15:10:00.000Z' }), error => error === boom);
  assert.equal(h.state.activeCall, null);
  assert.equal(renders(), 1);
});

test('si el estado no se puede guardar al terminar la llamada, se restaura y se dibuja una vez', () => {
  const { h, renders } = endCallHarness({ saved: false });
  assert.equal(h.endCall({ endedAt: '2026-12-18T15:10:00.000Z' }), false);
  assert.equal(renders(), 1);
});

// Ajustes que solo cambian lo que se ve (pestaña de Reportes, pastilla Bloques/Llamadas, estilo de la franja de inicio):
// guardan con { pastDays: false }, no suben pastDaysRevision y Mi orden y el gráfico de meses de Reportes conservan su caché.
function visualSettingsHarness() {
  const { h, writes } = harness();
  h.todayRange = () => { const day = nowDate(); day.setHours(0, 0, 0, 0); return day; };
  h.REPORTS_TABS = ['hoy', 'ciclo', 'semana', 'detalle'];
  h.applyReportsTab = () => {};
  h.applyBlocksViewMode = () => {};
  h.renderTable = () => {};
  const fold = { classList: { contains: () => false }, dataset: {} };
  h.document = { getElementById: id => (id === 'homeBlocksFold' ? fold : null), querySelector: () => null };
  h.reportFacts = { computed: 0 };
  vm.runInContext('let reportsPastDayCache = { signature: \'\', refs: null, days: new Map() };\n'
    + functions('../js/app-main.js', ['reportsPastDayIsStable', 'reportsPastDayCacheNow', 'reportsPastDayFacts', 'setBlocksViewMode', 'homeBarStyles', 'cycleHomeBlocksBarStyle'])
    + '\n' + functions('../js/reports.js', ['setReportsTab']), h);
  h.settings.reportsTab = 'hoy'; h.settings.blocksViewMode = 'blocks'; h.settings.homeBlocksBarStyle = 'frame';
  return { h, writes, fold };
}
const readPastDays = (h, today, keys) => {
  h.orderPastDays(today);
  keys.forEach(key => h.reportsPastDayFacts(key, () => { h.reportFacts.computed++; return { key }; }));
};

test('cambiar la pestaña de Reportes no recalcula Mi orden ni los días pasados del gráfico de meses', () => {
  pinClockAtNoon();
  try {
    const { h, writes } = visualSettingsHarness();
    const today = dayKey(), keys = [1, 2, 3, 4, 5].map(n => dayKey(daysFromToday(-n)));
    readPastDays(h, today, keys);
    assert.equal(h.computed, 90);
    assert.equal(h.reportFacts.computed, 5);
    writes.length = 0;
    h.setReportsTab('semana');
    assert.equal(h.settings.reportsTab, 'semana');
    assert.deepEqual(writes, ['settings'], 'la pestaña elegida sí se guarda');
    readPastDays(h, today, keys);
    assert.equal(h.computed, 90, 'Mi orden no recalcula');
    assert.equal(h.reportFacts.computed, 5, 'el gráfico de meses no recalcula');
  } finally { clockAt = null; }
});

test('la pastilla Bloques/Llamadas y el estilo de la franja de inicio tampoco recalculan días pasados', () => {
  pinClockAtNoon();
  try {
    const { h, writes, fold } = visualSettingsHarness();
    const today = dayKey(), keys = [1, 2, 3].map(n => dayKey(daysFromToday(-n)));
    readPastDays(h, today, keys);
    writes.length = 0;
    h.setBlocksViewMode('calls');
    h.cycleHomeBlocksBarStyle();
    assert.equal(h.settings.blocksViewMode, 'calls');
    assert.equal(h.settings.homeBlocksBarStyle, 'top');
    assert.equal(fold.dataset.barStyle, 'top');
    assert.deepEqual(writes, ['settings', 'settings']);
    readPastDays(h, today, keys);
    assert.equal(h.computed, 90);
    assert.equal(h.reportFacts.computed, 3);
  } finally { clockAt = null; }
});

test('un ajuste que sí pudo cambiar un día pasado sigue recalculando, llegue con las opciones que llegue', () => {
  pinClockAtNoon();
  try {
    const cases = { 'sin opciones': undefined, 'objeto vacío': {}, 'live': { live: true }, 'pastDays true': { pastDays: true }, 'sin dibujar': { render: false } };
    for (const [name, options] of Object.entries(cases)) {
      const { h } = visualSettingsHarness();
      const today = dayKey(), keys = [1, 2].map(n => dayKey(daysFromToday(-n)));
      readPastDays(h, today, keys);
      h.saveSettingsOnly(options);
      readPastDays(h, today, keys);
      assert.equal(h.computed, 180, name);
      assert.equal(h.reportFacts.computed, 4, name);
    }
  } finally { clockAt = null; }
});

test('si un guardado anterior falló, un ajuste visual pasa por el guardado completo y por prudencia sí recalcula', () => {
  pinClockAtNoon();
  try {
    const { h, writes } = visualSettingsHarness();
    const today = dayKey(), keys = [1, 2].map(n => dayKey(daysFromToday(-n)));
    readPastDays(h, today, keys);
    vm.runInContext('storageSnapshotPending = true', h);
    writes.length = 0;
    h.setReportsTab('ciclo');
    assert.ok(writes.includes('settings'), 'los ajustes se guardan: ' + writes);
    assert.equal(vm.runInContext('storageSnapshotPending', h), false, 'el guardado completo limpió el pendiente');
    readPastDays(h, today, keys);
    assert.equal(h.computed, 180);
  } finally { clockAt = null; }
});

// Los ajustes de pura apariencia o aviso (volumen que guarda en cada movimiento del deslizador, acordeones, barra lateral, tema)
// guardan con { pastDays: false }: el ajuste sí se guarda, pero Mi orden y el gráfico de meses conservan su caché.
test('mover el volumen, abrir un acordeón, fijar la barra lateral y cambiar el tema no recalculan días pasados', () => {
  pinClockAtNoon();
  try {
    const { h, writes } = visualSettingsHarness();
    const classes = new Set();
    h.document = {
      getElementById: id => ({ masterVolumeInput: { value: '40' }, masterVolumeValue: { textContent: '' }, sidebarPinBtn: { setAttribute() {} } })[id] || null,
      body: { classList: { toggle: name => (classes.has(name) ? (classes.delete(name), false) : (classes.add(name), true)) } },
    };
    h.REPORTS_OPEN_FOLDS = new Set(); h.applyTheme = () => {}; h.openSidebar = () => {};
    vm.runInContext(functions('../js/app-main.js', ['updateMasterVolumeSettings', 'persistAccordion', 'toggleSidebarPin', 'setThemeFromSidebarSwitch']), h);
    const today = dayKey(), keys = [1, 2, 3].map(n => dayKey(daysFromToday(-n)));
    readPastDays(h, today, keys);
    assert.equal(h.computed, 90);
    writes.length = 0;
    h.updateMasterVolumeSettings();
    h.persistAccordion({ id: 'settingsFold', open: true });
    h.toggleSidebarPin();
    h.setThemeFromSidebarSwitch(true);
    assert.equal(h.settings.masterVolume, 40);
    assert.equal(JSON.stringify(h.settings.accordionState), '{"settingsFold":true}');
    assert.equal(h.settings.sidebarPinned, true);
    assert.equal(h.settings.theme, 'dark');
    assert.deepEqual(writes, ['settings', 'settings', 'settings', 'settings'], 'los cuatro ajustes sí se guardan');
    readPastDays(h, today, keys);
    assert.equal(h.computed, 90, 'Mi orden no recalcula');
    assert.equal(h.reportFacts.computed, 3, 'el gráfico de meses no recalcula');
  } finally { clockAt = null; }
});
