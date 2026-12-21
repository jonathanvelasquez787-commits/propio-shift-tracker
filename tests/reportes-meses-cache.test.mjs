import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { parse } from 'acorn';
import { configureReportsContext, renderReportsMonthlyChart } from '../js/reports.js';
import { effectiveHistoryStartDate } from '../js/calendar.js';
import { setAppCalls } from '../js/app-context.js';
import { chartSink } from './helpers/chart-sink.mjs';

// Cuenta cuántas veces se CALCULA un día pasado del gráfico de meses de Reportes (no mide milisegundos,
// no depende del reloj de la máquina): el segundo paso por Reportes debe reutilizar los días pasados.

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
const daysFromToday = offset => { const date = new Date(); date.setDate(date.getDate() + offset); return date; };

function harness() {
  const values = new Map(), writes = [];
  const h = vm.createContext({ Date, currentLanguage: () => 'es', STORAGE_KEY: 'state', CALLS_KEY: 'calls', SETTINGS_KEY: 'settings',
    state: { events: [], shiftStartedAt: new Date().toISOString(), shiftEndedAt: null },
    calls: Array.from({ length: 50 }, (_, index) => ({ id: `c${index}`, callDate: dayKey(), pay: '1.00' })),
    settings: { adherenceGraceMin: 5 }, computed: 0, fakeNow: null,
    localStorageRevision: { isCurrent: () => true, record() {} }, settingsWithinBudget: () => true,
    reportLocalPersistenceFailure() {}, STORAGE_QUOTA_TOAST: 'write rejected', toast() {}, render() {},
    todayCallDateKey: date => dayKey(date || h.fakeNow || new Date()),
    todayRange: () => { const now = h.fakeNow || new Date(); return new Date(now.getFullYear(), now.getMonth(), now.getDate()); },
    callDateKeyFromValue: value => value,
    callDateToDate: key => new Date(Number(key.slice(6)), Number(key.slice(0, 2)) - 1, Number(key.slice(3, 5))),
    localStorage: { getItem: key => values.get(key) ?? null, setItem(key, value) { writes.push(key); values.set(key, value); }, removeItem: key => values.delete(key) },
    getActiveDayKey: () => h.state.activeDayKey || dayKey(), setAppState() {} });
  vm.runInContext('let storageSnapshotPending = false;\nlet pastDaysRevision = 0;\n'
    + 'let reportsPastDayCache = { signature: \'\', refs: null, days: new Map() };\n'
    + functions('../js/app-main.js', ['safeLocalStorageSet', 'canPersistLocalChanges', 'saveAll', 'persistFullSnapshot', 'saveStateOnly',
      'saveSettingsOnly', 'liveChangeIsToday', 'shiftChangeIsTodayOnly', 'reportsPastDayIsStable', 'reportsPastDayCacheNow', 'reportsPastDayFacts', 'reportsPastDayMemo', 'dayAdherence']), h);
  h.saveAll({ render: false });
  writes.length = 0;
  return h;
}

// Una pasada por Reportes: pide los datos de los últimos `days` días pasados.
function visit(h, days = 40) {
  const results = [];
  for (let offset = 1; offset <= days; offset++) {
    results.push(h.reportsPastDayFacts(dayKey(daysFromToday(-offset)), () => {
      h.computed++;
      return { earnings: offset, isOff: false, hasAdherence: true, adherencePct: 50 + offset };
    }));
  }
  return results;
}

test('la segunda visita reutiliza los días pasados y da el mismo resultado', () => {
  const h = harness();
  const first = visit(h);
  assert.equal(h.computed, 40);
  const second = visit(h);
  assert.equal(h.computed, 40, 'no se recalcula ningún día pasado');
  assert.deepEqual(second, first);
  visit(h); visit(h);
  assert.equal(h.computed, 40);
});

test('hoy y los días futuros nunca se guardan: siguen el reloj', () => {
  const h = harness();
  h.state.shiftStartedAt = null; // sin turno abierto: solo la regla de «día de hoy en adelante» los protege
  h.state.shiftEndedAt = null;
  for (const offset of [0, 1, 5]) {
    const key = dayKey(daysFromToday(offset));
    let computes = 0;
    for (let i = 0; i < 3; i++) h.reportsPastDayFacts(key, () => { computes++; return { earnings: 1 }; });
    assert.equal(computes, 3, `offset ${offset}`);
  }
});

test('los días desde el que empezó un turno abierto no se guardan; los anteriores sí', () => {
  const h = harness();
  h.state.shiftStartedAt = daysFromToday(-5).toISOString();
  h.state.shiftEndedAt = null;
  visit(h, 40);
  assert.equal(h.computed, 40);
  visit(h, 40);
  assert.equal(h.computed, 45, 'solo los 5 días del turno abierto (ayer hasta hace 5 días) se recalculan');
  h.state.shiftEndedAt = new Date().toISOString();
  visit(h, 40);
  assert.equal(h.computed, 50, 'con el turno cerrado se guardan esos 5 días y ya no se recalculan');
  visit(h, 40);
  assert.equal(h.computed, 50);
});

test('llamada, break y lunch de hoy no vacían la caché', () => {
  const h = harness();
  visit(h);
  h.state.activePause = { type: 'break', startedAt: new Date().toISOString() };
  h.saveAll({ live: true });
  h.saveStateOnly({ live: true });
  h.saveAll({ pastDays: false });
  visit(h);
  assert.equal(h.computed, 40, 'lo de hoy no toca días pasados');
});

test('la caché se vacía cuando pudo cambiar un día pasado', () => {
  const cases = {
    'guardado completo': h => h.saveAll({ render: false }),
    'solo estado (notas del día, etc.)': h => h.saveStateOnly(),
    'solo ajustes': h => h.saveSettingsOnly(),
    'ajustes reemplazados': h => { h.settings = { adherenceGraceMin: 5 }; },
    'estado reemplazado': h => { h.state = { events: [], shiftStartedAt: null, shiftEndedAt: null }; },
    'llamadas reemplazadas': h => { h.calls = [...h.calls, { id: 'nueva', callDate: dayKey(daysFromToday(-3)), pay: '2.00' }]; },
    'otra tolerancia de adherencia': h => { h.settings.adherenceGraceMin = 10; },
    'cambió el día': h => { h.fakeNow = daysFromToday(1); },
    'turno abierto desde ayer': h => { h.state.shiftStartedAt = daysFromToday(-1).toISOString(); h.saveAll({ live: true }); },
  };
  for (const [name, change] of Object.entries(cases)) {
    const h = harness();
    visit(h);
    assert.equal(h.computed, 40, name);
    change(h);
    visit(h);
    assert.ok(h.computed >= 80 - 1, `${name}: se recalculó (${h.computed})`);
    // y vuelve a guardar con lo nuevo
    const before = h.computed;
    visit(h);
    assert.ok(h.computed - before <= 5, `${name}: la tercera visita ya reutiliza (${h.computed - before} recalculados)`);
  }
});

test('el gráfico de meses da EXACTAMENTE lo mismo con y sin caché, y la segunda visita no relee los días pasados', t => {
  const previous = globalThis.document;
  t.after(() => { if (previous === undefined) delete globalThis.document; else globalThis.document = previous; });
  const disclosure = { open: true };
  const svg = { innerHTML: '', attributes: {}, getBoundingClientRect() { return { width: 600 }; }, setAttribute(k, v) { this.attributes[k] = v; } };
  const elements = { ...chartSink(svg), rptMonthlyDetails: disclosure, rptMonthlyChartSvg: svg, rptMonthlyRangeLabel: {}, rptMonthlyNextBtn: {}, rptMonthlyPrevBtn: {} };
  globalThis.document = { getElementById: id => elements[id] || null };
  const h = harness();
  let reads = 0;
  const startKey = dayKey(daysFromToday(-70));
  const dayNumber = key => Number(key.slice(3, 5));
  const context = {
    todayRange: date => { const base = date || new Date(); return new Date(base.getFullYear(), base.getMonth(), base.getDate()); },
    effectiveHistoryStartDate: () => h.callDateToDate(startKey),
    todayCallDateKey: date => dayKey(date || new Date()),
    callsForDay: key => { reads++; return [{ pay: String(dayNumber(key)), startISO: `2026-01-01T0${dayNumber(key) % 9}:00:00Z` }, { pay: '0.5', startISO: '2026-01-01T00:00:00Z' }]; },
    parseMoney: Number, higherRateBonusForCalls: rows => rows.length * 0.2,
    dayIsEffectivelyOff: key => dayNumber(key) % 7 === 0,
    dayAdherence: key => (dayNumber(key) % 5 === 0 ? null : { scorePct: 40 + dayNumber(key) }),
    importedCallStats: () => { throw Error('El gráfico de meses no debe clasificar huecos'); },
    escapeHtml: String, money: n => '$' + n.toFixed(2), convertedAmountText: () => '',
  };
  // Sin caché (como llega a pruebas o contextos viejos).
  configureReportsContext(context);
  renderReportsMonthlyChart();
  const without = svg.innerHTML;
  const readsWithout = reads;
  assert.ok(without.length > 200 && /\$/.test(without), 'el gráfico se dibujó');
  assert.ok(readsWithout >= 60, `lee todos los días (${readsWithout})`);
  // Con la caché real de app-main.
  reads = 0;
  configureReportsContext({ ...context, reportsPastDayFacts: h.reportsPastDayFacts });
  svg.innerHTML = '';
  renderReportsMonthlyChart();
  assert.equal(svg.innerHTML, without, 'primera visita idéntica');
  const readsFirst = reads;
  assert.equal(readsFirst, readsWithout);
  svg.innerHTML = '';
  renderReportsMonthlyChart();
  assert.equal(svg.innerHTML, without, 'segunda visita idéntica');
  assert.equal(reads - readsFirst, 1, 'solo se relee HOY; los días pasados salen de la caché');
  // Un guardado completo vacía la caché y vuelve a leer todo.
  h.saveAll({ render: false });
  const readsBeforeSave = reads;
  renderReportsMonthlyChart();
  assert.equal(reads - readsBeforeSave, readsFirst);
  assert.equal(svg.innerHTML, without);
  configureReportsContext({ ...context });
});

test('la adherencia de un día pasado se calcula una vez por visita de Reportes; hoy, el turno abierto, el idioma y un guardado la recalculan', () => {
  const h = harness();
  h.dayAdherenceCompute = key => { h.computed++; return { dayKey: key, scorePct: 90 }; };
  const yesterday = dayKey(daysFromToday(-1)), today = dayKey();
  const first = h.dayAdherence(yesterday);
  for (let i = 0; i < 5; i++) assert.equal(h.dayAdherence(yesterday), first, 'mismo resultado, sin recalcular');
  assert.equal(h.computed, 1);
  h.dayAdherence(today); h.dayAdherence(today);
  assert.equal(h.computed, 3, 'hoy sigue el reloj: nunca se guarda');
  h.currentLanguage = () => 'en';
  h.dayAdherence(yesterday);
  assert.equal(h.computed, 4, 'las notas van traducidas: cambiar de idioma la vuelve a calcular');
  h.saveAll({ render: false });
  h.dayAdherence(yesterday);
  assert.equal(h.computed, 5, 'un guardado que puede tocar días pasados la vacía');
  h.state.shiftStartedAt = daysFromToday(-3).toISOString(); h.state.shiftEndedAt = null;
  h.dayAdherence(yesterday); h.dayAdherence(yesterday);
  assert.equal(h.computed, 7, 'un día alcanzado por un turno abierto sigue el reloj');
});

test('la llamada más antigua y las llamadas por hora dan lo mismo con el camino rápido que con el recorrido de siempre', () => {
  const iso = (offsetMin) => new Date(Date.now() + offsetMin * 60000).toISOString();
  const earliestSlow = (list) => { let e = null; for (const c of list) { const d = new Date(c.startISO); if (!Number.isNaN(d.getTime()) && (!e || d < e)) e = d; } return e; };
  const sets = [
    [],
    [{ startISO: iso(-500000) }, { startISO: iso(-20) }, { startISO: iso(-9000000) }, { startISO: iso(30) }],
    [{ startISO: iso(-500000) }, { startISO: '2020-03-04T05:06:07Z' }, { startISO: iso(-20) }],
    [{ startISO: iso(-500000) }, { startISO: 'no es una fecha' }, { startISO: '2019-13-45T00:00:00.000Z' }],
    [{ startISO: '2019-13-45T00:00:00.000Z' }, { startISO: iso(-1000) }],
    [{ startISO: undefined }, { startISO: iso(-1000) }],
  ];
  for (const list of sets) {
    setAppCalls(list);
    const fast = effectiveHistoryStartDate(), slow = earliestSlow(list);
    assert.equal(fast ? fast.getTime() : null, slow ? slow.getTime() : null);
  }
  setAppCalls([]);
  const byHour = vm.createContext({ Date, calls: [], todayRange: () => { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), n.getDate()); } });
  vm.runInContext(functions('../js/reports.js', ['reportsCallsByHour']), byHour);
  const reference = (calls, days = 14) => {
    const today = byHour.todayRange(), since = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (days - 1)), now = new Date();
    const buckets = new Array(24).fill(0);
    calls.forEach(c => { const d = new Date(c.startISO); if (d < since || d > now) return; buckets[d.getHours()]++; });
    return [...buckets];
  };
  const today0 = byHour.todayRange();
  const edges = [new Date(today0.getFullYear(), today0.getMonth(), today0.getDate() - 13), new Date(today0.getFullYear(), today0.getMonth(), today0.getDate() - 13, 0, 0, 0, -1)];
  byHour.calls = [...edges.map(d => ({ startISO: d.toISOString() })), ...[-1, -60, -600, -5000, -19000, -19100, -30000, 60, 3000].map(m => ({ startISO: iso(m) })),
    { startISO: '2026-01-05T10:00:00Z' }, { startISO: 'basura' }, { startISO: undefined }];
  assert.deepEqual([...byHour.reportsCallsByHour(14)], reference(byHour.calls));
  assert.deepEqual([...byHour.reportsCallsByHour(3)], reference(byHour.calls, 3));
});

test('las estadísticas de un día pasado se calculan una vez; hoy y lo que viene siguen al reloj', () => {
  const h = harness();
  let computed = 0;
  const yesterday = dayKey(daysFromToday(-1)), today = dayKey(), tomorrow = dayKey(daysFromToday(1));
  const compute = key => () => { computed++; return { earnings: 2, key }; };
  const first = h.reportsPastDayMemo('stats|', yesterday, compute(yesterday));
  for (let i = 0; i < 4; i++) assert.equal(h.reportsPastDayMemo('stats|', yesterday, compute(yesterday)), first);
  assert.equal(computed, 1);
  h.reportsPastDayMemo('stats|', today, compute(today)); h.reportsPastDayMemo('stats|', today, compute(today));
  h.reportsPastDayMemo('stats|', tomorrow, compute(tomorrow)); h.reportsPastDayMemo('stats|', tomorrow, compute(tomorrow));
  assert.equal(computed, 5, 'hoy y los días que vienen se recalculan siempre');
  h.saveAll({ render: false });
  h.reportsPastDayMemo('stats|', yesterday, compute(yesterday));
  assert.equal(computed, 6, 'un guardado vacía la caché');
});

test('las llamadas del ciclo son las mismas y en el mismo orden, sin crear una fecha por llamada', () => {
  const keys = ['01/05/2026', '01/06/2026', '01/07/2026', '01/20/2026', '01/06/2026'];
  const list = Array.from({ length: 40 }, (_, i) => ({ id: i, callDate: keys[i % keys.length] }));
  let conversions = 0;
  const toDate = key => { conversions++; return new Date(Number(key.slice(6)), Number(key.slice(0, 2)) - 1, Number(key.slice(3, 5))); };
  const key = d => `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;
  const h = vm.createContext({ Date, calls: list, callDateToDate: toDate, todayCallDateKey: key, callsForDay: {} });
  vm.runInContext(functions('../js/app-main.js', ['callsInCycleBounds']), h);
  const start = new Date(2026, 0, 5), end = new Date(2026, 0, 11);
  const expected = list.filter(c => { const d = toDate(c.callDate); return d >= start && d <= end; });
  conversions = 0;
  assert.deepEqual([...h.callsInCycleBounds(start, end)].map(c => c.id), expected.map(c => c.id));
  assert.ok(conversions <= keys.length, 'una conversión por fecha distinta');
  const index = { source: list, days: new Map() };
  for (const c of list) { const l = index.days.get(c.callDate) || []; l.push(c); index.days.set(c.callDate, l); }
  h.callsForDay.reportReadIndex = index;
  assert.deepEqual([...h.callsInCycleBounds(start, end)].map(c => c.id), expected.map(c => c.id), 'con el índice, mismo orden del arreglo');
});

test('el ACW de las tendencias sale del resumen de la semana y las llamadas del ciclo salen en el orden del arreglo sin mapa de posiciones', () => {
  const src = fs.readFileSync(new URL('../js/reports.js', import.meta.url), 'utf8');
  assert.ok(!/acwForWeek/.test(src), 'reportsTrends ya no recalcula los 14 días del ACW');
  assert.match(src, /pctChange\(cur\.gapTotal, prev\.gapTotal\)/);
  const main = fs.readFileSync(new URL('../js/app-main.js', import.meta.url), 'utf8');
  assert.match(main, /gapTotal: rows\.reduce\(\(a, r\) => a \+ r\.gapTotal, 0\)/);
  assert.match(main, /dayPositions/);
  const list = Array.from({ length: 30 }, (_, i) => ({ id: i, callDate: ['a', 'b', 'c'][(i * 7) % 3] }));
  const index = { source: list, days: new Map(), dayPositions: new Map() };
  list.forEach((c, i) => { const l = index.days.get(c.callDate) || [], w = index.dayPositions.get(c.callDate) || []; l.push(c); w.push(i); index.days.set(c.callDate, l); index.dayPositions.set(c.callDate, w); });
  const days = { a: new Date(2026, 0, 5), b: new Date(2026, 0, 6), c: new Date(2026, 0, 7) };
  const h = vm.createContext({ Date, calls: list, callDateToDate: k => days[k], callsForDay: { reportReadIndex: index },
    todayCallDateKey: d => ({ 5: 'c', 6: 'b', 7: 'a' })[d.getDate()] || 'x' });
  vm.runInContext(functions('../js/app-main.js', ['callsInCycleBounds']), h);
  const got = [...h.callsInCycleBounds(new Date(2026, 0, 5), new Date(2026, 0, 7))].map(c => c.id);
  assert.deepEqual(got, list.map(c => c.id), 'mismo orden del arreglo');
});
