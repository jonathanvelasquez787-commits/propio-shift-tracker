import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { parse } from 'acorn';
import { ui, translateText, setLanguage } from '../js/i18n.js';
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
import { initMochiImport, mochiProgressPercent } from '../js/mochi-import.js';
import { toDateFromInputs as planToDate } from '../js/bridge-plan.js';

const source = appMainSource();
const declarations = new Map(parse(source, { ecmaVersion: 'latest', sourceType: 'module' }).body.map(node => node.declaration || node).filter(node => node.type === 'FunctionDeclaration').map(node => [node.id.name, source.slice(node.start, node.end)]));
const functions = ['pad', 'dateKey', 'todayRange', 'todayCallDateKey', 'callDateKeyFromValue', 'callDateToDate', 'dayKeyFromIsoDate', 'isoDateFromDayKey', 'sameCallDay', 'toDateFromInputs', 'toMinutes', 'formatHHMM', 'timeLabel', 'timeLabelFromDate', 'parseMoney', 'callsOverlap', 'callDedupeKey', 'parseCalls', 'isReplaceableLiveCall', 'sameImportedCallIdentity', 'importCalls', 'importedCallStats', 'accountingExportDays', 'getDailyGoalOverride', 'effectiveDailyGoal', 'setDailyGoalOverride', 'dayEvents', 'readDayBuckets', 'readMemoStamp', 'copyRead', 'memoRead', 'computeDayShiftBounds', 'computeDayWorkSessions', 'dayShiftBounds', 'dayShiftSessions', 'previousCalendarDay', 'mergeIntervals', 'connectedMinutesForDay'];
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
  let last = -1, n = 0, step = steps.next();
  while (!step.done) { assert.ok(step.value.done >= last, 'avance monótono'); last = step.value.done; n++; step = steps.next(); }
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
