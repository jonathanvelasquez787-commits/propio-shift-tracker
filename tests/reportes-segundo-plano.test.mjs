import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { parse } from 'acorn';
import { configureReportsContext, renderReportsMonthlyChart, warmReportsMonthlyChart } from '../js/reports.js';
import { appMainSource } from './helpers/app-main-source.mjs';
import { chartSink } from './helpers/chart-sink.mjs';

// El calentamiento en segundo plano llena la caché de días pasados del gráfico de meses de Reportes justo después
// de abrir la app, para que la primera visita no los calcule en el clic. Estas pruebas CUENTAN días y trozos con un
// reloj falso: no miden milisegundos ni dependen del reloj de la máquina.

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
  const values = new Map();
  const h = vm.createContext({ Date, currentLanguage: () => 'es', STORAGE_KEY: 'state', CALLS_KEY: 'calls', SETTINGS_KEY: 'settings',
    state: { events: [], shiftStartedAt: null, shiftEndedAt: null },
    calls: [], settings: { adherenceGraceMin: 5 }, fakeNow: null,
    localStorageRevision: { isCurrent: () => true, record() {} }, settingsWithinBudget: () => true,
    reportLocalPersistenceFailure() {}, STORAGE_QUOTA_TOAST: 'write rejected', toast() {}, render() {},
    todayCallDateKey: date => dayKey(date || h.fakeNow || new Date()),
    todayRange: () => { const now = h.fakeNow || new Date(); return new Date(now.getFullYear(), now.getMonth(), now.getDate()); },
    callDateKeyFromValue: value => value,
    callDateToDate: key => new Date(Number(key.slice(6)), Number(key.slice(0, 2)) - 1, Number(key.slice(3, 5))),
    localStorage: { getItem: key => values.get(key) ?? null, setItem(key, value) { values.set(key, value); }, removeItem: key => values.delete(key) },
    getActiveDayKey: () => dayKey(), setAppState() {} });
  vm.runInContext('let storageSnapshotPending = false;\nlet pastDaysRevision = 0;\n'
    + 'let reportsPastDayCache = { signature: \'\', refs: null, days: new Map() };\n'
    + functions('../js/app-main.js', ['safeLocalStorageSet', 'canPersistLocalChanges', 'saveAll', 'persistFullSnapshot', 'saveStateOnly',
      'saveSettingsOnly', 'liveChangeIsToday', 'shiftChangeIsTodayOnly', 'reportsPastDayIsStable', 'reportsPastDayCacheNow', 'reportsPastDayFacts']), h);
  h.saveAll({ render: false });
  return h;
}

const sinCache = (dayKey, compute) => compute();
// Un trozo que lanza un error es una falla de la prueba (con mensaje claro), no un TypeError suelto.
function runChunk(warm) {
  try { return warmReportsMonthlyChart(warm); } catch (error) { return assert.fail(`un trozo no debe romper: ${error.message}`); }
}
const cachedDays = h => vm.runInContext('[...reportsPastDayCache.days.keys()]', h);

// Un reloj falso: avanza 1 ms cada vez que se CALCULA un día (callsForDay).
function chartEnvironment(t, h, { open = true } = {}) {
  const previous = globalThis.document;
  t.after(() => { if (previous === undefined) delete globalThis.document; else globalThis.document = previous; });
  const disclosure = { open };
  const svg = { innerHTML: '', attributes: {}, getBoundingClientRect() { return { width: 600 }; }, setAttribute(k, v) { this.attributes[k] = v; } };
  const elements = { ...chartSink(svg), rptMonthlyDetails: disclosure, rptMonthlyChartSvg: svg, rptMonthlyRangeLabel: {}, rptMonthlyNextBtn: {}, rptMonthlyPrevBtn: {} };
  globalThis.document = { getElementById: id => elements[id] || null };
  const env = { clock: 0, readKeys: [], disclosure, svg, payBonus: 0 };
  const startKey = dayKey(daysFromToday(-70));
  const dayNumber = key => Number(key.slice(3, 5));
  const context = {
    todayRange: date => { const base = date || new Date(); return new Date(base.getFullYear(), base.getMonth(), base.getDate()); },
    effectiveHistoryStartDate: () => h.callDateToDate(startKey),
    todayCallDateKey: date => dayKey(date || new Date()),
    callsForDay: key => {
      env.clock += 1; env.readKeys.push(key);
      return [{ pay: String(dayNumber(key) + env.payBonus), startISO: `2026-01-01T0${dayNumber(key) % 9}:00:00Z` }, { pay: '0.5', startISO: '2026-01-01T00:00:00Z' }];
    },
    parseMoney: Number, higherRateBonusForCalls: rows => rows.length * 0.2,
    dayIsEffectivelyOff: key => dayNumber(key) % 7 === 0,
    dayAdherence: key => (dayNumber(key) % 5 === 0 ? null : { scorePct: 40 + dayNumber(key) }),
    importedCallStats: () => { throw Error('El gráfico de meses no debe clasificar huecos'); },
    escapeHtml: String, money: n => '$' + n.toFixed(2), convertedAmountText: () => '',
  };
  t.after(() => configureReportsContext({ ...context, reportsPastDayFacts: sinCache }));
  env.context = context;
  env.warm = (budgetMs = 3) => ({ computed: 0, cut: false, deadline: null, budgetMs, now: () => env.clock });
  // Pasa por el gráfico como lo hace la app: UNA lectura completa por trozo hasta que ya no falta ningún día.
  env.warmUp = (budgetMs = 3) => {
    const chunks = [];
    for (let guard = 0; guard < 500; guard++) {
      const warm = env.warm(budgetMs);
      const finished = runChunk(warm);
      chunks.push(warm.computed);
      if (finished) return chunks;
    }
    assert.fail('el calentamiento nunca terminó');
  };
  return env;
}

test('un trozo calcula días hasta agotar su tiempo, siempre al menos uno, y no guarda hoy ni los días que faltan', () => {
  const h = harness();
  let clock = 0, computed = 0;
  const compute = () => { clock += 1; computed++; return { earnings: 1, isOff: false, hasAdherence: true, adherencePct: 50 }; };
  const warm = budgetMs => ({ computed: 0, cut: false, deadline: null, budgetMs, now: () => clock });
  const pass = budgetMs => {
    const w = warm(budgetMs);
    for (let offset = 1; offset <= 30; offset++) h.reportsPastDayFacts(dayKey(daysFromToday(-offset)), compute, w);
    return w;
  };
  // El primer día es gratis para el reloj del trozo (paga la preparación de la lectura): con 3 ms de margen caben 1 + 3 días.
  let w = pass(3);
  assert.equal(w.computed, 4);
  assert.equal(w.cut, true);
  assert.equal(computed, 4);
  // Aunque el margen sea cero siempre avanza un día: nunca se queda dando vueltas sin progreso.
  w = pass(0);
  assert.equal(w.computed, 1);
  assert.equal(w.cut, true);
  assert.equal(computed, 5);
  // Cada trozo sigue donde quedó el anterior hasta completar los 30 días, sin recalcular ninguno.
  for (let guard = 0; w.cut && guard < 100; guard++) w = pass(3);
  assert.equal(w.cut, false, 'los 30 días terminan de calcularse');
  assert.equal(computed, 30);
  assert.equal(cachedDays(h).length, 30);
  w = pass(3);
  assert.equal(w.cut, false);
  assert.equal(w.computed, 0, 'con todo calculado un trozo ya no calcula nada');
  assert.equal(computed, 30);
  // Hoy y los días futuros no se calculan ni se guardan en el calentamiento (en una visita normal siguen el reloj).
  const before = computed;
  const todayWarm = warm(3);
  assert.equal(h.reportsPastDayFacts(dayKey(), compute, todayWarm), null);
  assert.equal(h.reportsPastDayFacts(dayKey(daysFromToday(2)), compute, todayWarm), null);
  assert.equal(computed, before);
  assert.equal(todayWarm.computed, 0);
  assert.ok(!cachedDays(h).includes(dayKey()));
  assert.equal(h.reportsPastDayFacts(dayKey(), compute).earnings, 1, 'sin calentamiento hoy se calcula como siempre');
  assert.equal(computed, before + 1);
});

test('los días desde el que empezó un turno abierto no se calientan', () => {
  const h = harness();
  h.state.shiftStartedAt = daysFromToday(-3).toISOString();
  let computed = 0;
  const compute = () => { computed++; return { earnings: 1, isOff: false, hasAdherence: false, adherencePct: null }; };
  const warm = { computed: 0, cut: false, deadline: null, budgetMs: 1000, now: () => 0 };
  for (let offset = 1; offset <= 10; offset++) h.reportsPastDayFacts(dayKey(daysFromToday(-offset)), compute, warm);
  assert.equal(computed, 7, 'solo los días anteriores al turno abierto (hace 4 a 10 días)');
  assert.equal(cachedDays(h).length, 7);
});

test('después de calentar por trozos la visita a Reportes no calcula ningún día pasado y dibuja EXACTAMENTE lo mismo', t => {
  const h = harness();
  const env = chartEnvironment(t, h);
  configureReportsContext({ ...env.context, reportsPastDayFacts: sinCache });
  renderReportsMonthlyChart();
  const without = env.svg.innerHTML;
  const readsWithout = env.readKeys.length;
  assert.ok(without.length > 200 && /\$/.test(without), 'el gráfico se dibujó');
  assert.ok(readsWithout >= 60, `sin caché lee todos los días (${readsWithout})`);

  configureReportsContext({ ...env.context, reportsPastDayFacts: h.reportsPastDayFacts });
  env.readKeys.length = 0; env.svg.innerHTML = '';
  const chunks = env.warmUp(3);
  assert.ok(chunks.length > 5, `se hace en varios trozos (${chunks.length})`);
  assert.ok(chunks.slice(0, -1).every(n => n >= 1 && n <= 4), `cada trozo es chico: ${chunks}`);
  assert.equal(env.svg.innerHTML, '', 'calentar no dibuja nada');
  assert.ok(!env.readKeys.includes(dayKey()), 'calentar no lee hoy');
  assert.equal(new Set(env.readKeys).size, env.readKeys.length, 'ningún día se calcula dos veces entre trozos');
  assert.equal(env.readKeys.length, readsWithout - 1, 'calcula todos los días pasados que pedirá la visita (todos menos hoy)');
  const after = env.readKeys.length;
  renderReportsMonthlyChart();
  assert.equal(env.svg.innerHTML, without, 'primera visita idéntica');
  assert.equal(env.readKeys.length - after, 1, 'la visita solo lee HOY');
  // Otro calentamiento con todo listo no hace nada.
  const idle = env.warmUp(3);
  assert.deepEqual(idle, [0]);
  assert.equal(env.readKeys.length - after, 1);
});

test('si algo cambia entre dos trozos no quedan datos viejos: el resultado final es el de calcular todo de nuevo', t => {
  const h = harness();
  const env = chartEnvironment(t, h);
  configureReportsContext({ ...env.context, reportsPastDayFacts: sinCache });
  renderReportsMonthlyChart();
  const conDatosViejos = env.svg.innerHTML;
  configureReportsContext({ ...env.context, reportsPastDayFacts: h.reportsPastDayFacts });
  // Un trozo, luego un guardado que puede tocar días pasados y cambia lo que valen las llamadas.
  let warm = env.warm(3);
  runChunk(warm);
  assert.equal(warm.cut, true);
  env.payBonus = 100;
  h.saveAll({ render: false });
  env.warmUp(3);
  env.readKeys.length = 0;
  renderReportsMonthlyChart();
  const calentado = env.svg.innerHTML;
  assert.deepEqual(env.readKeys, [dayKey()], 'solo hoy se lee en la visita');
  assert.notEqual(calentado, conDatosViejos, 'usa lo nuevo (pagos +100), no lo guardado antes del cambio');
  configureReportsContext({ ...env.context, reportsPastDayFacts: sinCache });
  renderReportsMonthlyChart();
  assert.equal(calentado, env.svg.innerHTML, 'igual que calcular todo con los datos nuevos');
  const amounts = [...calentado.matchAll(/\$(\d+\.\d\d)/g)].map(match => Number(match[1]));
  assert.ok(amounts.length >= 3 && amounts.every(amount => amount >= 1000), `usa lo nuevo (pagos +100), no lo guardado antes del cambio: ${amounts}`);
});

test('el calentamiento no calcula nada si el desplegable de meses está cerrado o no hay gráfico', t => {
  const h = harness();
  const env = chartEnvironment(t, h, { open: false });
  configureReportsContext({ ...env.context, reportsPastDayFacts: h.reportsPastDayFacts });
  const warm = env.warm(3);
  assert.equal(warmReportsMonthlyChart(warm), true);
  assert.equal(env.readKeys.length, 0);
  assert.equal(warm.computed, 0);
  env.disclosure.open = true;
  // Sin una caché configurada (contexto viejo o pruebas) calentar sería calcular a lo tonto: no calcula nada.
  configureReportsContext({ ...env.context });
  const sinCacheWarm = env.warm(3);
  assert.equal(warmReportsMonthlyChart(sinCacheWarm), true);
  assert.equal(env.readKeys.length, 0);
  assert.equal(sinCacheWarm.computed, 0);
  configureReportsContext({ ...env.context, reportsPastDayFacts: h.reportsPastDayFacts });
  const sinGrafico = globalThis.document.getElementById;
  globalThis.document.getElementById = id => (id === 'rptMonthlyChartSvg' ? null : sinGrafico(id));
  assert.equal(warmReportsMonthlyChart(env.warm(3)), true);
  assert.equal(env.readKeys.length, 0);
});

// ---- El programador de app-main: un trozo = UNA lectura síncrona completa ----

// El tamaño del trozo es el REAL de app-main (no una copia): chico para no frenar clics, pero con margen para avanzar.
function chunkMs() {
  const found = /const REPORTS_WARM_UP_CHUNK_MS = (\d+);/.exec(appMainSource());
  assert.ok(found, 'app-main define REPORTS_WARM_UP_CHUNK_MS');
  const ms = Number(found[1]);
  assert.ok(ms >= 10 && ms <= 50, `un trozo de ${ms} ms: ni tan chico que no avance ni tan largo que frene un clic`);
  return ms;
}

function schedulerHarness({ idle = true, finishAfter = 3, failAt = 0 } = {}) {
  const queue = [], log = { chunks: 0, inside: false, overlap: 0, reads: 0, fallbackDelays: [] };
  const h = vm.createContext({
    performance: { now: () => 0 },
    setTimeout: (run, ms) => { log.fallbackDelays.push(ms); queue.push(run); },
    withReportCallReadIndex(work) { log.reads++; log.inside = true; try { return work(); } finally { log.inside = false; } },
    warmReportsMonthlyChart(warm) {
      if (log.inside !== true) log.overlap++;
      log.chunks++;
      assert.equal(warm.computed, 0);
      assert.equal(warm.deadline, null);
      assert.ok(warm.budgetMs > 0);
      assert.equal(typeof warm.now(), 'number');
      if (failAt && log.chunks === failAt) throw new Error('falla');
      return log.chunks >= finishAfter;
    },
  });
  if (idle) h.requestIdleCallback = (run, options) => { log.idleOptions = options; queue.push(run); };
  vm.runInContext(`const REPORTS_WARM_UP_CHUNK_MS = ${chunkMs()};\nlet reportsWarmUpRunning = false;\n`
    + functions('../js/app-main.js', ['scheduleReportsWarmUp']), h);
  const drain = () => { let guard = 0; while (queue.length) { assert.ok(++guard < 50, 'el programador no termina'); queue.shift()(); } };
  return { h, queue, log, drain };
}

test('el programador corre un trozo por vez, cada uno dentro de UNA lectura síncrona, y se detiene al terminar', () => {
  const { h, queue, log, drain } = schedulerHarness({ finishAfter: 4 });
  h.scheduleReportsWarmUp();
  h.scheduleReportsWarmUp();
  assert.equal(queue.length, 1, 'una segunda llamada no programa otro calentamiento');
  assert.equal(log.chunks, 0, 'no calcula nada al programar: espera un momento libre');
  assert.equal(log.idleOptions?.timeout, 2000, 'tiene plazo máximo: aunque la página nunca descanse, el calentamiento avanza');
  assert.equal(log.inside, false);
  queue.shift()();
  assert.equal(log.chunks, 1);
  assert.equal(queue.length, 1, 'el siguiente trozo queda en cola, no se ejecuta pegado');
  drain();
  assert.equal(log.chunks, 4);
  assert.equal(log.reads, 4, 'cada trozo abre su propia lectura síncrona');
  assert.equal(log.overlap, 0, 'ningún trozo corre fuera de la lectura');
  assert.equal(queue.length, 0, 'al terminar no queda nada programado');
  assert.equal(vm.runInContext('reportsWarmUpRunning', h), false);
  h.scheduleReportsWarmUp();
  assert.equal(queue.length, 1, 'se puede volver a programar');
});

test('sin requestIdleCallback usa un temporizador y si algo falla se detiene sin romper la app', () => {
  const fallback = schedulerHarness({ idle: false, finishAfter: 2 });
  fallback.h.scheduleReportsWarmUp();
  fallback.drain();
  assert.equal(fallback.log.chunks, 2);
  assert.deepEqual(fallback.log.fallbackDelays, [200, 200, 200].slice(0, fallback.log.fallbackDelays.length));
  assert.ok(fallback.log.fallbackDelays.length >= 2);

  const failing = schedulerHarness({ finishAfter: 10, failAt: 2 });
  failing.h.scheduleReportsWarmUp();
  assert.doesNotThrow(() => failing.drain());
  assert.equal(failing.log.chunks, 2, 'tras el error no sigue');
  assert.equal(failing.queue.length, 0);
  assert.equal(vm.runInContext('reportsWarmUpRunning', failing.h), false, 'queda libre para volver a intentar');
});

test('la app empieza el calentamiento al final del arranque, después de dibujar y restaurar la llamada pendiente', () => {
  const source = appMainSource();
  assert.equal(source.split('scheduleReportsWarmUp();').length - 1, 1, 'se programa en un solo lugar');
  assert.match(source, /render\(\);\n\s+restorePendingLiveCallBackup\(\);\n\s+scheduleReportsWarmUp\(\);/);
  assert.match(source, /warmReportsMonthlyChart,/);
});