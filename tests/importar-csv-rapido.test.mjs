import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { parse } from 'acorn';
import { ui, translateText, setLanguage } from '../js/i18n.js';
const realUi = ui, realTranslate = translateText;
import { calls, settings, state, setAppCalls, setAppSettings, setAppState } from '../js/app-context.js';
import { configureCallsContext, saveManualCall, updateManualCallPreview, openCallEditor, saveCallEditor, deleteCallRecord, clearActiveDayCalls, autoSaveLiveCall, restorePendingLiveCallBackup } from '../js/calls.js';
import { configureFinanceContext, financeRunAutoFillCascade, financeApplySignedAmount, financeResetRow } from '../js/finance.js';
import { addFinancePayment, deleteFinancePayment, saveFinanceSavingsMonths } from '../js/finance-planning.js';
import { financeMonthTotals } from '../js/finance-plan-model.js';
import { configureHigherRateContext, higherRateBonusForCall, higherRateBonusForCalls, higherRateBonusBreakdownForCalls } from '../js/higher-rate.js';
import { configureGameContext, createDefaultGameState, onReinforcementCallsChanged } from '../js/reinforcement.js';
import { configurePositiveReinforcementContext } from '../js/positive-reinforcement.js';
import { withSilentCallFeedback, callFeedbackSilenced } from '../js/call-feedback.js';
import { PAY_ESTIMATE_RULE, roundedPayMinutes, callPayMinutes } from '../js/pay-estimate.js';
import { preserveCallRecords } from '../js/call-records.js';
import { appMainSource } from './helpers/app-main-source.mjs';
import { parseMochiCsv, decodeCsvBytes } from '../js/mochi-csv.js';
import { accountingCsvContent } from '../js/accounting-export.js';
import { initMochiImport, mochiProgressPercent, mochiSaveProgress } from '../js/mochi-import.js';
import { toDateFromInputs as planToDate } from '../js/bridge-plan.js';

const source = appMainSource();
const declarations = new Map(parse(source, { ecmaVersion: 'latest', sourceType: 'module' }).body.map(node => node.declaration || node).filter(node => node.type === 'FunctionDeclaration').map(node => [node.id.name, source.slice(node.start, node.end)]));
const functions = ['pad', 'dateKey', 'todayRange', 'todayCallDateKey', 'callDateKeyFromValue', 'callDateToDate', 'dayKeyFromIsoDate', 'isoDateFromDayKey', 'sameCallDay', 'toDateFromInputs', 'toMinutes', 'formatHHMM', 'timeLabel', 'timeLabelFromDate', 'parseMoney', 'callsOverlap', 'callDedupeKey', 'parseCalls', 'isReplaceableLiveCall', 'sameImportedCallIdentity', 'importCalls', 'runImportSteps', 'importedCallStats', 'accountingExportDays', 'getDailyGoalOverride', 'effectiveDailyGoal', 'setDailyGoalOverride', 'dayEvents', 'readDayBuckets', 'readMemoStamp', 'copyRead', 'memoRead', 'computeDayShiftBounds', 'computeDayWorkSessions', 'dayShiftBounds', 'dayShiftSessions', 'previousCalendarDay', 'mergeIntervals', 'connectedMinutesForDay'];
const at = (day, clock = '12:00') => new Date(`2025-09-${String(day).padStart(2, '0')}T${clock}:00`);
const tiers = { bronze: { bonusPerMin: .01 }, silver: { bonusPerMin: .02 }, gold: { bonusPerMin: .03 } };
function harness(t) {
  setLanguage('en');
  const previousDocument = globalThis.document;
  const originalNow = Date.now;
  const inputs = new Map();
  const element = id => { if (!inputs.has(id)) inputs.set(id, { value: '', dataset: {}, style: {}, classList: { contains: () => false, add() {}, remove() {} }, setAttribute() {} }); return inputs.get(id); };
  const document = { getElementById: element, querySelectorAll: () => [] };
  globalThis.document = document;
  let clock = at(1, '19:00').getTime(), sequence = 0, persisted, saves = 0;
  const gameSaved = [], soundEvents = [];
  Date.now = () => clock;
  t.after(() => { Date.now = originalNow; if (previousDocument === undefined) delete globalThis.document; else globalThis.document = previousDocument; });
  class ClockDate extends Date { constructor(...args) { super(...(args.length ? args : [clock])); } static now() { return clock; } }
  setAppState({ shiftStartedAt: null, shiftEndedAt: null, events: [], pauseHistory: [], activeDayKey: '09/01/2025', pendingLiveCallBackup: null });
  setAppCalls([]);
  setAppSettings({ rate: .12, productiveGoalMin: 40, earningsGoal: 4.8, higherRateWindows: [], financeAutoFill: true, financeCategories: { otro: { rows: [] } }, customFinanceCategories: [] });
  let rejectSave=false;
  const messages=[];
  const save = () => { if(rejectSave)return false; persisted = JSON.stringify({ calls, settings, state }); saves++; return true; };
  const h = { Date: ClockDate, ui, translateText, document, escapeHtml: String, MAX_CALL_DURATION_MIN: 1440, CONNECTED_LIVE_GRACE_MIN: 90,
    makeLocalId: () => `id-${++sequence}`, setAppCalls, setAppState, setAppSettings, render() {}, higherRateBonusForCall, higherRateBonusForCalls, higherRateBonusBreakdownForCalls, preserveCallRecords,
    callsForDay: key => calls.filter(c => c.callDate === key),
    getActiveDayKey: () => state.activeDayKey, defaultActiveDayKey: () => h.todayCallDateKey(),
    toast:message=>messages.push(message), saveAll: save, financeRunAutoFillCascade, autoStartShiftFromCalls() {}, playCallSavedSound:kind=>soundEvents.push(kind),
    migratePositiveCallIdReferences() {}, migrateGameCallReferences() {}, onReinforcementCallSaved: call => gameSaved.push(call.id), onReinforcementCallsChanged() {},
    setEvent: (...args) => state.events.push(args), renderImportSkippedSummary() {}, callImportFlag: () => null,
    canPersistLocalChanges: () => true,
    dayIsEffectivelyOff: key => new Date(h.callDateToDate(key)).getDay() === 0, dayAdherence: () => null,
    productiveMinutesForDay: key => h.importedCallStats(h.callsForDay(key), key).productive,
    dayGapTotals: () => ({ acwTotal: 0, rawGapTotal: 0, possiblePauseTotal: 0, breakTotal: 0, lunchTotal: 0, otherTotal: 0, gapCount: 0, gapLongest: 0 }),
  };
  Object.defineProperties(h, { calls: { get: () => calls }, settings: { get: () => settings }, state: { get: () => state } });
  vm.createContext(h);
  vm.runInContext(functions.map(name => { assert.ok(declarations.has(name), name); return declarations.get(name); }).join('\n'), h);
  configureHigherRateContext({ ...h, HIGHER_RATE_TIERS: tiers, HIGHER_RATE_EARLY_GRACE_MIN: 5 });
  configureFinanceContext({ parseMoney: h.parseMoney, higherRateBonusForCalls, saveSettingsOnly: save, render() {}, money: x => x.toFixed(2), convertedAmountText: () => '', toast:h.toast, makeLocalId:h.makeLocalId, appConfirm:(_message, run)=>run() });
  configureCallsContext({ ...h, HIGHER_RATE_TIERS: tiers, MAX_CALL_DURATION_MIN: 1440, canPersistLocalChanges: () => true, stateWithinBudget: () => true, render() {}, money: x => x.toFixed(2), convertedAmountText: () => '', financeConvertedInline: () => '', formatDuration: x => String(x), rateTilePerMin: () => settings.rate, renderRateTiles() {}, formatCallDayLabel: x => x,
    closeModal() {}, openModal() {}, appConfirm: (_message, fn) => fn() });
  const legacy = fs.readFileSync(new URL('./helpers/import-calls-4.1.6.txt', import.meta.url), 'utf8').replace('function importCalls(', 'function importCallsLegacy(');
  vm.runInContext(legacy, h);
  return { h, inputs, element, gameSaved, messages, soundEvents, rejectSave:(value=true)=>{rejectSave=value;},
    advance: date => { clock = date.getTime(); }, saves: () => saves,
    reload() { const snap = JSON.parse(persisted); setAppCalls(snap.calls); setAppState(snap.state); setAppSettings(snap.settings); },
    import(rows) { element('callInput').value = rows.map(row => row.join('\t')).join('\n'); h.importCalls(); },
    manual(day, time, duration, pay = '', customer = 'manual') {
      for (const [id, value] of Object.entries({ manualCallDateInput: h.isoDateFromDayKey(day), manualCallStartInput: time, manualCallDurationInput: String(duration), manualCallPayInput: String(pay), manualCallCustomerIdInput: customer, manualCallBillableInput: 'Yes', manualCallDroppedInput: 'No' })) element(id).value = value;
      saveManualCall();
    },
  };
}



const HEADER = 'Project ID;Service Date;Start Time;Quantity;Earnings;Adjustment;Service Line;Surge;Billable;Dropped';
const clock12 = m => `${(Math.floor(m / 60) % 12) || 12}:${String(m % 60).padStart(2, '0')} ${m >= 720 ? 'PM' : 'AM'}`;
const mochiLine = (day, minute, dur, pay) => `;08/${String(day).padStart(2, '0')}/2025;${clock12(minute)};${dur};$${(pay ?? dur * .12).toFixed(2)};$0.00;;No;Yes;No`;
const rowsFrom = (x, lines) => parseMochiCsv([HEADER, ...lines].join('\r\n'), { toDateFromInputs: planToDate, makeLocalId: x.h.makeLocalId, maxDurationMin: 1440, callDedupeKey: x.h.callDedupeKey }).rows;
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const liveCall = (x, id, day, minute, dur) => { const start = new Date(2025, 7, day, Math.floor(minute / 60), minute % 60);
  return { id, customerId: '', callDate: `08/${String(day).padStart(2, '0')}/2025`, callStart: clock12(minute), startISO: start.toISOString(), endISO: new Date(start.getTime() + dur * 60000).toISOString(),
    durationMin: dur, pay: `$${(dur * .12).toFixed(2)}`, billable: 'Yes', dropped: 'No', countsAsProductive: true, source: 'live' }; };
function snapshot(x, ret) { return JSON.stringify({ ret, calls: JSON.parse(JSON.stringify(calls)), state: JSON.parse(JSON.stringify(state)), settings: JSON.parse(JSON.stringify(settings)), messages: x.messages.slice(), sounds: x.soundEvents.slice(), game: x.gameSaved.slice(), saves: x.saves() - (x.base || 0) }); }
function scenario(x, seed) {
  const r = rng(seed), pick = n => Math.floor(r() * n);
  const existing = [], lines = [];
  const nExisting = pick(40);
  for (let i = 0; i < nExisting; i++) existing.push(liveCall(x, `L${i}`, 1 + pick(6), 480 + pick(300), pick(4) === 0 ? 0 : 1 + pick(14)));
  const nRows = 1 + pick(80);
  for (let i = 0; i < nRows; i++) {
    if (lines.length && pick(7) === 0) { lines.push(lines[pick(lines.length)]); continue; }
    if (existing.length && pick(5) === 0) { const e = existing[pick(existing.length)]; const s = new Date(e.startISO); lines.push(mochiLine(s.getDate(), s.getHours() * 60 + s.getMinutes() + pick(3) - 1, Math.max(1, e.durationMin + pick(3) - 1))); continue; }
    lines.push(mochiLine(1 + pick(6), 480 + pick(300), 1 + pick(14)));
  }
  return { existing, lines };
}
function resetTo(x, existing) {
  setAppCalls(existing.map(c => ({ ...c }))); setAppState({ shiftStartedAt: null, shiftEndedAt: null, events: [], pauseHistory: [], activeDayKey: '09/01/2025', pendingLiveCallBackup: null });
  let n = 0; x.h.makeLocalId = () => `id-${++n}`; x.messages.length = 0; x.soundEvents.length = 0; x.gameSaved.length = 0; x.base = x.saves();
}
function drain(steps) { let step = steps.next(), n = 0; while (!step.done) { n++; step = steps.next(); } return { value: step.value, n }; }

test('importar CSV rápido: da lo mismo que importCalls de 4.1.6 en 300 casos al azar (simulacro y guardado)', t => {
  const x = harness(t);
  for (let seed = 1; seed <= 300; seed++) {
    const { existing, lines } = scenario(x, seed);
    for (const dryRun of [true, false]) {
      resetTo(x, existing);
      const a = x.h.importCalls('', { prepared: rowsFrom(x, lines), dryRun });
      const mine = snapshot(x, a && dryRun ? { accepted: a.accepted.map(i => [i.call.id, i.call.startISO, i.replacementKind]), s: [a.skippedDuplicates.length, a.skippedOverlaps.length, a.futureRows.length] } : a);
      resetTo(x, existing);
      const b = x.h.importCallsLegacy('', { prepared: rowsFrom(x, lines), dryRun });
      const old = snapshot(x, b && dryRun ? { accepted: b.accepted.map(i => [i.call.id, i.call.startISO, i.replacementKind]), s: [b.skippedDuplicates.length, b.skippedOverlaps.length, b.futureRows.length] } : b);
      assert.equal(mine, old, `caso ${seed} dryRun=${dryRun}`);
    }
  }
});

test('importar CSV rápido: casos de borde (duración 0, filas live reemplazables, repetidas) dan lo mismo que 4.1.6', t => {
  const x = harness(t);
  const existing = [liveCall(x, 'L0', 2, 600, 0), liveCall(x, 'L1', 2, 610, 5), liveCall(x, 'L2', 3, 540, 5)];
  const lines = [mochiLine(2, 600, 3), mochiLine(2, 610, 5), mochiLine(2, 610, 5), mochiLine(3, 540, 5), mochiLine(3, 541, 4), mochiLine(4, 700, 1)];
  const out = [];
  for (const fn of ['importCalls', 'importCallsLegacy']) { resetTo(x, existing); const r = x.h[fn]('', { prepared: rowsFrom(x, lines) }); out.push(snapshot(x, r)); }
  assert.equal(out[0], out[1]);
});

test('importar CSV rápido: por pasos cede el hilo, el avance sube y termina igual que de corrido', t => {
  const x = harness(t);
  const { existing, lines } = scenario(x, 77);
  const all = Array.from({ length: 400 }, (_, i) => mochiLine(1 + (i % 6), 480 + (i * 3) % 300, 1 + (i % 5)));
  resetTo(x, existing);
  const whole = snapshot(x, x.h.importCalls('', { prepared: rowsFrom(x, all) }));
  resetTo(x, existing);
  const steps = x.h.importCalls('', { prepared: rowsFrom(x, all), stepper: true, sliceMs: 0 });
  assert.equal(typeof steps.next, 'function');
  assert.equal(calls.length, existing.length, 'no arranca solo');
  const order = ['plan', 'save', 'days'];
  let last = -1, lastPhase = 'plan', n = 0, step = steps.next();
  while (!step.done) {
    assert.ok(order.indexOf(step.value.phase) >= order.indexOf(lastPhase), 'las fases van en orden: leer, guardar, días');
    if (step.value.phase !== lastPhase) { lastPhase = step.value.phase; last = -1; }
    assert.ok(step.value.done >= last, 'avance monótono dentro de cada fase'); last = step.value.done; n++; step = steps.next();
  }
  assert.ok(n >= 20, `cedió ${n} veces`);
  assert.equal(snapshot(x, step.value), whole);
  void lines;
});

test('importar CSV rápido: si cambia algo entre pasos no guarda nada y devuelve stale', t => {
  const x = harness(t);
  resetTo(x, []);
  const rows = rowsFrom(x, Array.from({ length: 200 }, (_, i) => mochiLine(1 + (i % 6), 480 + i, 1 + (i % 5))));
  const steps = x.h.importCalls('', { prepared: rows, stepper: true, sliceMs: 0 });
  steps.next(); steps.next();
  state.shiftStartedAt = new Date(2025, 7, 2, 9).toISOString();
  const { value } = drain(steps);
  assert.equal(value?.stale, true);
  assert.equal(calls.length, 0);
  assert.equal(x.saves(), 0);
});

test('importar CSV rápido: ya no es cuadrático (pocas comparaciones de traslape por fila)', t => {
  const x = harness(t);
  const N = 3000;
  resetTo(x, []);
  const incoming = rowsFrom(x, Array.from({ length: N }, (_, i) => mochiLine(1 + (i % 6), 400 + Math.floor(i / 6), 1)));
  const base = Array.from({ length: N }, (_, i) => { const c = liveCall(x, `S${i}`, 1 + (i % 6), 400 + Math.floor(i / 6) + (i < 60 ? 0 : 700), 1); c.source = 'import'; c.customerId = 'z'; return c; });
  let reads = 0;
  const inner = x.h.callsOverlap;
  x.h.callsOverlap = (...args) => { reads++; return inner(...args); };
  setAppCalls(base);
  const res = x.h.importCalls('', { prepared: incoming, dryRun: true });
  assert.ok(res && res.accepted.length > 0);
  assert.ok(res.skippedOverlaps.length > 0, 'hay traslapes que detectar');
  x.h.callsOverlap = inner;
  assert.ok(reads < 60 * N, `${reads} comparaciones de traslape para ${N} filas`);
});

test('importar CSV rápido: 20,000 sobre 20,000 en segundos y con los traslapes omitidos', t => {
  const x = harness(t);
  resetTo(x, []);
  const day = i => 1 + (i % 6), min = i => 360 + Math.floor(i / 6) * 2;
  const base = Array.from({ length: 20000 }, (_, i) => { const c = liveCall(x, `B${i}`, day(i), min(i) % 1440, 1); c.source = 'import'; c.customerId = 'q'; return c; });
  const incoming = rowsFrom(x, Array.from({ length: 20000 }, (_, i) => mochiLine(day(i), min(i) % 1440 + (i < 100 ? 0 : 1), 1)));
  setAppCalls(base);
  const started = Date.now();
  const res = x.h.importCalls('', { prepared: incoming, dryRun: true });
  assert.ok(res);
  assert.ok(Date.now() - started < 15000, `tardó ${Date.now() - started} ms`);
});

test('importar CSV rápido: la pantalla muestra avance al revisar y guardar, cancela al revisar y funciona sin la barra', async () => {
  assert.equal(mochiProgressPercent(0, 100), 0);
  assert.equal(mochiProgressPercent(38, 100), 38);
  assert.equal(mochiProgressPercent(100, 100), 99);
  assert.equal(mochiProgressPercent(5, 0), 0);
  const html = fs.readFileSync(new URL('../app.html', import.meta.url), 'utf8');
  const ui = fs.readFileSync(new URL('../js/mochi-import.js', import.meta.url), 'utf8');
  for (const id of ['mochiChecking', 'mochiCheckingName', 'mochiCheckingBar', 'mochiCheckingPct', 'mochiCheckingFill', 'mochiCheckingCount', 'mochiCheckingCancel', 'mochiSaving', 'mochiSavingBar', 'mochiSavingPct', 'mochiSavingFill', 'mochiSavingCount']) {
    assert.equal(html.split(`id="${id}"`).length - 1, 1, id);
    assert.ok(ui.includes(`'${id}'`), id);
  }
  assert.match(html, /id="mochiCheckingBar" role="progressbar"[^>]*aria-valuenow="0"/);
  assert.match(html, /id="mochiSavingBar" role="progressbar"[^>]*aria-valuenow="0"/);
  const css = fs.readFileSync(new URL('../css/app-shell.css', import.meta.url), 'utf8');
  assert.match(css, /prefers-reduced-motion[\s\S]*mochi-progress-fill/);
});

// ---- Aviso de avance al guardar (4.2.5): «Guardando… un momento» y «Guardando: N de M días» ----
function daysScenario(x) {
  const lines = Array.from({ length: 120 }, (_, i) => mochiLine(1 + (i % 6), 480 + (i * 3) % 300, 1 + (i % 5)));
  return rowsFrom(x, lines);
}
function recordDays(x) { const seen = []; x.h.onReinforcementCallsChanged = day => seen.push(day); return seen; }

test('guardar por pasos: el aviso de guardar va una vez, ya con lo guardado después vienen los días, uno por trozo con sliceMs 0', t => {
  const x = harness(t);
  resetTo(x, []);
  const seen = recordDays(x);
  const steps = x.h.importCalls('', { prepared: daysScenario(x), stepper: true, sliceMs: 0 });
  const phases = [];
  let savesAtFirstDay = null, step = steps.next();
  while (!step.done) {
    phases.push(step.value.phase);
    if (step.value.phase === 'days' && savesAtFirstDay === null) savesAtFirstDay = x.saves();
    if (step.value.phase === 'save') assert.equal(x.saves(), 0, 'antes del aviso de guardar no se ha guardado nada');
    step = steps.next();
  }
  const saveAt = phases.indexOf('save');
  assert.ok(saveAt > 0, 'hay un aviso de guardar');
  assert.equal(phases.filter(phase => phase === 'save').length, 1);
  assert.ok(phases.slice(saveAt + 1).every(phase => phase === 'days'), 'después del aviso solo hay días');
  assert.equal(phases.filter(phase => phase === 'days').length, 6, 'un trozo por cada uno de los 6 días');
  assert.ok(savesAtFirstDay >= 1, 'cuando empiezan los días las llamadas ya están guardadas');
  assert.deepEqual(seen, ['08/01/2025', '08/02/2025', '08/03/2025', '08/04/2025', '08/05/2025', '08/06/2025'].filter(day => seen.includes(day)));
  assert.equal(new Set(seen).size, seen.length, 'cada día se recalcula una sola vez');
  assert.equal(seen.length, 6);
});

test('guardar por pasos: el avance de días sube sin repetirse y termina antes del total', t => {
  const x = harness(t);
  resetTo(x, []);
  recordDays(x);
  const steps = x.h.importCalls('', { prepared: daysScenario(x), stepper: true, sliceMs: 0 });
  const days = [];
  let step = steps.next();
  while (!step.done) { if (step.value.phase === 'days') days.push(step.value); step = steps.next(); }
  assert.deepEqual(days.map(item => item.done), [0, 1, 2, 3, 4, 5]);
  assert.ok(days.every(item => item.total === 6));
});

test('guardar por pasos: el recálculo de días da lo mismo que de corrido (mismo orden, mismo estado guardado)', t => {
  const x = harness(t);
  resetTo(x, []);
  const wholeSeen = recordDays(x);
  const whole = snapshot(x, x.h.importCalls('', { prepared: daysScenario(x) }));
  resetTo(x, []);
  const steppedSeen = recordDays(x);
  const { value } = drain(x.h.importCalls('', { prepared: daysScenario(x), stepper: true, sliceMs: 0 }));
  assert.equal(snapshot(x, value), whole);
  assert.deepEqual(steppedSeen, wholeSeen);
  assert.ok(wholeSeen.length > 0);
});

test('guardar por pasos: el trozo de días dura sliceMs de reloj y con 500 por defecto junta varios días (reloj falso)', t => {
  const x = harness(t);
  resetTo(x, []);
  const start = at(2, '12:00').getTime();
  x.advance(new Date(start));
  let now = start;
  const seen = [];
  x.h.onReinforcementCallsChanged = day => { seen.push(day); now += 300; x.advance(new Date(now)); };
  const steps = x.h.importCalls('', { prepared: daysScenario(x), stepper: true });
  const days = [];
  let step = steps.next();
  while (!step.done) { if (step.value.phase === 'days') days.push(step.value.done); step = steps.next(); }
  assert.equal(seen.length, 6);
  assert.deepEqual(days, [0, 2, 4], '300 ms por día: dos días por trozo de 500 ms');
});

test('guardar por pasos: si el guardado falla se restaura todo y no se recalcula ningún día', t => {
  const x = harness(t);
  const existing = [liveCall(x, 'L0', 2, 600, 5)];
  resetTo(x, existing);
  const seen = recordDays(x);
  x.rejectSave(true);
  const { value } = drain(x.h.importCalls('', { prepared: daysScenario(x), stepper: true, sliceMs: 0 }));
  assert.equal(value, false);
  assert.deepEqual(seen, []);
  assert.deepEqual(calls.map(call => call.id), ['L0']);
});

test('guardar por pasos: sin stepper (otros llamadores) el recálculo sigue siendo de una pieza y sin cederle el hilo a nadie', t => {
  const x = harness(t);
  resetTo(x, []);
  const seen = recordDays(x);
  const result = x.h.importCalls('', { prepared: daysScenario(x) });
  assert.notEqual(result, false);
  assert.equal(typeof result?.next, 'undefined');
  assert.equal(seen.length, 6);
});

test('runImportSteps: deja pintar un cuadro solo tras el aviso de guardar y no se queda parado si la pestaña no pinta', { timeout: 20000 }, async t => {
  const x = harness(t);
  x.h.setTimeout = setTimeout;
  recordDays(x);
  for (const frames of ['pinta', 'oculta']) {
    resetTo(x, []);
    const order = [];
    x.h.requestAnimationFrame = fn => { order.push('cuadro'); if (frames === 'pinta') setTimeout(fn, 0); };
    const result = await x.h.runImportSteps({ prepared: daysScenario(x), sliceMs: 0 }, step => { order.push(step.phase); });
    assert.notEqual(result, false);
    assert.equal(order.filter(item => item === 'cuadro').length, 1, `${frames}: un solo cuadro, el del aviso de guardar`);
    assert.equal(order[order.indexOf('save') + 1], 'cuadro', `${frames}: el cuadro se pide justo tras el aviso`);
    assert.equal(calls.length, 120);
  }
});

test('vista previa del CSV: el simulacro cede el hilo cada 100 ms (no cada 30), solo hace el plan y da el mismo resultado', { timeout: 20000 }, async t => {
  const x = harness(t);
  x.h.setTimeout = setTimeout;
  const planSource = source.match(/plan: (\(rows, onProgress\) => runImportSteps\([^\n]*\)),\n/);
  assert.ok(planSource, 'la pantalla de Mochi llama a runImportSteps desde plan:');
  assert.match(planSource[1], /dryRun: true, sliceMs: 100/);
  const plan = vm.runInContext(`(${planSource[1]})`, x.h);
  const all = Array.from({ length: 1500 }, (_, i) => mochiLine(1 + (i % 6), 400 + Math.floor(i / 6), 1));
  const rows = rowsFrom(x, all);
  assert.equal(rows.length, 1500);
  const innerKey = x.h.callDedupeKey;
  const run = async slice => {
    resetTo(x, []);
    let now = at(1, '19:00').getTime();
    x.advance(new Date(now));
    x.h.callDedupeKey = row => { now += 1; x.advance(new Date(now)); return innerKey(row); };
    const phases = [];
    const onProgress = step => { phases.push(step.phase); };
    const result = slice ? await x.h.runImportSteps({ prepared: rows, dryRun: true, sliceMs: slice }, onProgress) : await plan(rows, onProgress);
    x.h.callDedupeKey = innerKey;
    return { phases, result, saves: x.saves() - x.base };
  };
  const old30 = await run(30), real = await run(0), same100 = await run(100);
  const cuts = r => r.phases.length;
  assert.ok(cuts(old30) >= 40, `a 30 ms cede ${cuts(old30)} veces`);
  assert.ok(cuts(real) <= cuts(old30) / 2, `el simulacro real cede ${cuts(real)} veces contra ${cuts(old30)} a 30 ms`);
  assert.equal(cuts(real), cuts(same100), 'el simulacro de la pantalla es el de sliceMs 100');
  assert.deepEqual([...new Set(real.phases)], ['plan'], 'el simulacro solo hace el plan: ni guardar ni recalcular días');
  assert.equal(real.saves, 0);
  assert.equal(calls.length, 0);
  assert.equal(JSON.stringify(real.result), JSON.stringify(old30.result), 'el mismo plan que a 30 ms');
  assert.equal(real.result.accepted.length + real.result.skippedOverlaps.length, 1500);
  const screenCommit = source.match(/commit: async \(rows, onProgress\) => \{[^]*?\n      \},\n/)[0];
  assert.doesNotMatch(screenCommit, /sliceMs/, 'guardar usa el ritmo por defecto, no uno propio');
});

test('guardar el CSV: el plan cede el hilo cada 100 ms por defecto (no cada 30) y la fase de días sigue en 500 ms', t => {
  const x = harness(t);
  const rows = rowsFrom(x, Array.from({ length: 1500 }, (_, i) => mochiLine(1 + (i % 6), 400 + Math.floor(i / 6), 1)));
  const innerKey = x.h.callDedupeKey;
  const run = options => {
    resetTo(x, []);
    let now = at(1, '19:00').getTime();
    x.advance(new Date(now));
    x.h.callDedupeKey = row => { now += 1; x.advance(new Date(now)); return innerKey(row); };
    const phases = [];
    const steps = x.h.importCalls('', { prepared: rows, stepper: true, ...options });
    let step = steps.next();
    while (!step.done) { phases.push(step.value.phase); step = steps.next(); }
    x.h.callDedupeKey = innerKey;
    return { plan: phases.filter(phase => phase === 'plan').length, result: JSON.stringify(step.value), calls: calls.length };
  };
  const at30 = run({ sliceMs: 30 }), byDefault = run({}), at100 = run({ sliceMs: 100 });
  assert.ok(at30.plan >= 40, `a 30 ms cede ${at30.plan} veces`);
  assert.ok(byDefault.plan <= at30.plan / 2, `por defecto cede ${byDefault.plan} veces contra ${at30.plan} a 30 ms`);
  assert.equal(byDefault.plan, at100.plan, 'el ritmo por defecto es el de sliceMs 100');
  assert.equal(byDefault.result, at30.result, 'guarda lo mismo que a 30 ms');
  assert.equal(byDefault.calls, at30.calls);
  assert.match(source, /const budgetMs = Number\.isFinite\(options\?\.sliceMs\) \? options\.sliceMs : 500;/, 'los días siguen con su trozo de 500 ms');
});

test('barra al guardar: lectura hasta 40 %, aviso 45 %, días de 45 a 99 % y nunca baja', () => {
  assert.deepEqual(mochiSaveProgress({ phase: 'plan', done: 95400, total: 187200 }), { percent: 20, kind: 'rows' });
  assert.deepEqual(mochiSaveProgress({ phase: 'plan', done: 0, total: 187200 }), { percent: 0, kind: 'rows' });
  assert.equal(mochiSaveProgress({ phase: 'plan', done: 187200, total: 187200 }).percent, 40);
  assert.equal(mochiSaveProgress({ phase: 'plan', done: 5, total: 0 }).percent, 0);
  assert.deepEqual(mochiSaveProgress({ phase: 'save', done: 187200, total: 187200 }), { percent: 45, kind: 'save' });
  assert.deepEqual(mochiSaveProgress({ phase: 'days', done: 1900, total: 3120 }), { percent: 78, kind: 'days' });
  assert.equal(mochiSaveProgress({ phase: 'days', done: 0, total: 3120 }).percent, 45);
  assert.equal(mochiSaveProgress({ phase: 'days', done: 3119, total: 3120 }).percent, 99);
  assert.equal(mochiSaveProgress({ phase: 'days', done: 9999, total: 3120 }).percent, 99);
  assert.equal(mochiSaveProgress({ phase: 'days', done: 0, total: 0 }).percent, 45);
  let last = -1;
  const sequence = [...Array.from({ length: 41 }, (_, i) => ({ phase: 'plan', done: i * 100, total: 4000 })), { phase: 'save', done: 4000, total: 4000 },
    ...Array.from({ length: 3120 }, (_, i) => ({ phase: 'days', done: i, total: 3120 }))];
  for (const step of sequence) { const { percent } = mochiSaveProgress(step); assert.ok(percent >= last, `${step.phase} ${step.done}`); assert.ok(percent <= 99); last = percent; }
});

test('pantalla de guardar: muestra «Guardando… un momento» y «Guardando: N de M días» y la barra no retrocede aunque se repita el cálculo', async () => {
  const mk = () => { const handlers = {}; return { handlers, hidden: false, disabled: false, textContent: '', value: '', files: null, style: {}, attrs: {}, classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    setAttribute(name, value) { this.attrs[name] = value; }, addEventListener(type, fn) { handlers[type] = fn; }, click() { return handlers.click?.(); } }; };
  const ids = ['mochiCsvFile', 'mochiPick', 'mochiPickBtn', 'mochiPreview', 'mochiActions', 'mochiImportBtn', 'mochiCancelBtn', 'mochiFileName', 'mochiCount', 'mochiRange', 'mochiTotals', 'mochiSkips', 'mochiReplaced', 'mochiBonus',
    'mochiSaving', 'mochiSavingBar', 'mochiSavingPct', 'mochiSavingFill', 'mochiSavingCount'];
  const els = Object.fromEntries(ids.map(id => [id, mk()]));
  const doc = { getElementById: id => els[id] || null, querySelector: () => mk() };
  const plan = { accepted: [{ call: { callDate: '12/01/2026', durationMin: 10, pay: '0.60' } }], skippedDuplicates: [], skippedOverlaps: [], futureRows: [], diagnostics: [] };
  const seen = [];
  initMochiImport(doc, { parse: () => ({ missing: [], rows: [{ id: 'r1' }] }), plan: () => plan, money: value => `$${value}`, toast() {},
    commit: async (rows, onProgress) => {
      for (const step of [{ phase: 'plan', done: 50, total: 100 }, { phase: 'save', done: 100, total: 100 }, { phase: 'days', done: 1900, total: 3120 },
        { phase: 'plan', done: 10, total: 100 }, { phase: 'days', done: 3000, total: 3120 }]) {
        onProgress(step);
        seen.push([els.mochiSavingPct.textContent, els.mochiSavingFill.style.width, els.mochiSavingBar.attrs['aria-valuenow'], els.mochiSavingCount.textContent, els.mochiImportBtn.textContent]);
      }
      return true;
    } });
  els.mochiCsvFile.files = [{ name: 'mochi.csv', size: 20, arrayBuffer: async () => new TextEncoder().encode('x').buffer }];
  await els.mochiCsvFile.handlers.change();
  await els.mochiImportBtn.click();
  assert.deepEqual(seen.map(item => item[0]), ['20 %', '45 %', '78 %', '78 %', '97 %']);
  assert.deepEqual(seen.map(item => item[1]), ['20%', '45%', '78%', '78%', '97%']);
  assert.deepEqual(seen.map(item => item[2]), ['20', '45', '78', '78', '97']);
  assert.equal(seen[1][3], realTranslate('Guardando… un momento'));
  assert.equal(seen[2][3], realUi`Guardando: ${'1,900'} de ${'3,120'} días`);
  assert.equal(seen[4][4], realUi`Importando… ${97} %`);
  assert.equal(seen[0][3], realUi`${'50'} de ${'100'} filas`, 'leyendo las filas sigue mostrando «N de M filas»');
});

// ---- Guardar sin dibujar (4.3.0): «Mi orden» no se recalcula en cada trozo del guardado ----
// Cada guardado sube pastDaysRevision y render() / el reloj de 1 s volvían a recalcular los 90 días de «Mi orden»
// (≈1.5-5 s por vez) con el modal de importar tapando la pantalla. Ahora no se dibuja mientras se guarda y se pinta una vez.
test('guardar el CSV: mientras se guarda no se dibuja y se pinta UNA vez al terminar, con la bandera ya suelta', { timeout: 20000 }, async t => {
  const x = harness(t);
  x.h.setTimeout = setTimeout;
  x.h.requestAnimationFrame = fn => setTimeout(fn, 0);
  resetTo(x, []);
  const log = [], innerSave = x.h.saveAll;
  x.h.saveAll = (...args) => { log.push(['guardar', x.h.importPaintHeld]); return innerSave(...args); };
  x.h.onReinforcementCallsChanged = () => log.push(['dia', x.h.importPaintHeld]);
  x.h.render = () => log.push(['dibujar', x.h.importPaintHeld]);
  const result = await x.h.runImportSteps({ prepared: daysScenario(x), sliceMs: 0 });
  assert.notEqual(result, false);
  assert.equal(calls.length, 120);
  const kinds = log.map(item => item[0]);
  assert.ok(kinds.includes('guardar') && kinds.filter(kind => kind === 'dia').length === 6, 'se guardó y se recalcularon los 6 días');
  assert.ok(log.filter(item => item[0] !== 'dibujar').every(item => item[1] === true), 'guardar y recalcular días ocurren con el dibujo detenido');
  assert.equal(kinds.filter(kind => kind === 'dibujar').length, 1, 'se pinta una sola vez');
  assert.equal(kinds[kinds.length - 1], 'dibujar', 'y es lo último, cuando ya todo está guardado');
  assert.equal(log[log.length - 1][1], false, 'al pintar la bandera ya está suelta (si no, render() no dibujaría nada)');
  assert.equal(x.h.importPaintHeld, false);
});

test('guardar el CSV: el simulacro de la vista previa nunca detiene el dibujo ni pinta de más', { timeout: 20000 }, async t => {
  const x = harness(t);
  x.h.setTimeout = setTimeout;
  resetTo(x, []);
  const flags = [];
  let paints = 0;
  x.h.render = () => { paints++; };
  const result = await x.h.runImportSteps({ prepared: daysScenario(x), dryRun: true, sliceMs: 0 }, () => { flags.push(!!x.h.importPaintHeld); });
  assert.ok(result.accepted.length > 0);
  assert.ok(flags.length > 0 && flags.every(flag => flag === false), 'durante el simulacro el dibujo sigue activo');
  assert.equal(paints, 0);
  assert.equal(calls.length, 0);
});

test('guardar el CSV: si algo falla a mitad del guardado la bandera se suelta y se pinta igual una vez', { timeout: 20000 }, async t => {
  const x = harness(t);
  x.h.setTimeout = setTimeout;
  x.h.requestAnimationFrame = fn => setTimeout(fn, 0);
  resetTo(x, []);
  let paints = 0;
  x.h.render = () => { paints++; assert.equal(x.h.importPaintHeld, false); };
  x.h.onReinforcementCallsChanged = () => { throw new Error('falla a mitad'); };
  await assert.rejects(x.h.runImportSteps({ prepared: daysScenario(x), sliceMs: 0 }), /falla a mitad/);
  assert.equal(x.h.importPaintHeld, false, 'no se queda la pantalla sin dibujar para siempre');
  assert.equal(paints, 1);
});

test('render() no dibuja nada mientras la importación se guarda y dibuja todo en cuanto se suelta; el reloj de 1 s no repinta el horario', () => {
  const painted = [];
  const names = ['applyBlocksViewMode', 'renderHeader', 'renderFreelancerSession', 'renderSchedule', 'renderWeekSummary', 'renderTable', 'renderDayStatsCards', 'renderFinancePreview',
    'renderHigherRateLiveCard', 'updateLiveActivityBar', 'updateCallsStatusCard', 'updateSidebarProgressWidget', 'renderGame'];
  const ctx = { currentPage: 'home', importPaintHeld: false, withReportCallReadIndex: work => work() };
  for (const name of names) ctx[name] = () => painted.push(name);
  vm.createContext(ctx);
  vm.runInContext(declarations.get('render'), ctx);
  ctx.importPaintHeld = true;
  ctx.render();
  assert.deepEqual(painted, [], 'con el guardado en curso render() sale sin dibujar');
  ctx.importPaintHeld = false;
  ctx.render();
  assert.deepEqual(painted, names, 'suelta la bandera, dibuja lo mismo de siempre y en el mismo orden');
  const tick = source.match(/setInterval\(\(\) => \{\s*refreshScheduleTodayMark\(\);[\s\S]*?\}, 1000\);/)?.[0];
  assert.ok(tick, 'se encontró el reloj de 1 segundo');
  assert.ok(tick.includes('if (!importPaintHeld) renderSchedule();'), 'el horario (y «Mi orden») no se repinta en el reloj mientras se guarda');
  assert.ok(!tick.replace('if (!importPaintHeld) renderSchedule();', '').includes('renderSchedule('), 'ninguna otra llamada al horario sin la guarda');
  assert.ok(tick.includes('renderHeader();') && tick.includes('checkShiftAlarm();') && tick.includes('renderGameLive();'), 'las alarmas, el encabezado y el juego siguen en el reloj');
});
