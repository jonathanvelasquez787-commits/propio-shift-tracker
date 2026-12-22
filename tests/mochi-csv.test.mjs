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
import { mochiPreviewModel, mochiCountText, mochiRangeText, mochiDurationText, mochiSkipsText } from '../js/mochi-import.js';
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


const NBSP = '\u00a0';
const HEADER = 'Project ID;Service Date;Start Time;Quantity;Earnings;Adjustment;Service Line;Surge;Billable;Dropped';
const mochiLine = (date, time, minutes, pay = '$0.60') => `;${date};${time.replace(' a. m.', ` a.${NBSP}m.`).replace(' p. m.', ` p.${NBSP}m.`)};${minutes};${pay};$0.00;;No;Yes;No`;
const standaloneDeps = () => { let n = 0; return { toDateFromInputs: planToDate, makeLocalId: () => `m-${++n}`, maxDurationMin: 1440,
  callDedupeKey: c => `${c.customerId}|${c.callDate}|${c.callStart}|${c.durationMin}|${Number(String(c.pay).replace(/[^0-9.-]/g, '')).toFixed(2)}|${String(c.billable).toLowerCase()}|${String(c.dropped).toLowerCase()}` }; };
const mochiFile = lines => [HEADER, ...lines].join('\r\n');

test('el CSV de Mochi se lee con fechas mes/día de dos formas, horas con espacio duro y sin Customer ID', () => {
  const text = mochiFile([mochiLine('08/04/2025', '9:00 a. m.', 5), mochiLine('08-05-2025', '10:15 p. m.', 4, '$0.48'), mochiLine('08/04/2025', '9:00 a. m.', 5), mochiLine('13/05/2025', '9:00 a. m.', 5)]);
  const bytes = Buffer.from(text, 'latin1');
  assert.ok(bytes.includes(0xa0), 'el archivo de prueba es cp1252 con espacio duro');
  const decoded = decodeCsvBytes(bytes);
  assert.ok(decoded.includes(`9:00 a.${NBSP}m.`));
  assert.equal(decodeCsvBytes(Buffer.from('\uFEFFProject ID', 'utf8')), 'Project ID');
  const parsed = parseMochiCsv(decoded, standaloneDeps());
  assert.deepEqual(parsed.missing, []);
  assert.equal(parsed.rows.length, 2);
  assert.deepEqual(parsed.rows.map(r => [r.customerId, r.callDate, r.callStart, r.durationMin, r.pay, r.billable, r.dropped, r.countsAsProductive]),
    [['', '08/04/2025', '9:00 AM', 5, '$0.60', 'Yes', 'No', true], ['', '08/05/2025', '10:15 PM', 4, '$0.48', 'Yes', 'No', true]]);
  assert.equal(parsed.rows[1].startISO, new Date(2025, 7, 5, 22, 15).toISOString());
  assert.equal(parsed.rows[1].endISO, new Date(2025, 7, 5, 22, 19).toISOString());
  assert.deepEqual(parsed.diagnostics.map(d => d.reason), ['duplicate-input', 'date-time']);
  assert.equal(parsed.rows.diagnostics, parsed.diagnostics);
});

test('el CSV de Mochi acepta coma o tabulador, comillas, hora de 24 h y coma decimal, y avisa si faltan columnas', () => {
  const deps = standaloneDeps();
  const comma = 'Service Date,Start Time,Quantity,Earnings,Billable,Dropped\n08/04/2025,16:54,3,"$1,234.56",Yes,No\n"08/05/2025","12:05 AM",2,$0.24,Yes,No\n';
  const a = parseMochiCsv(comma, deps);
  assert.deepEqual(a.rows.map(r => [r.callStart, r.pay]), [['4:54 PM', '$1,234.56'], ['12:05 AM', '$0.24']]);
  const tabs = 'service date\tstart time\tquantity\tearnings\tbillable\tdropped\n08-04-2025\t00:30\t2\t$0,60\tYes\tNo';
  const b = parseMochiCsv(tabs, deps);
  assert.deepEqual(b.rows.map(r => [r.callStart, r.pay]), [['12:30 AM', '$0.60']]);
  const wrong = parseMochiCsv('Customer ID;Call Date;Duration\n1;08/04/2025;5', deps);
  assert.deepEqual(wrong.missing, ['Service Date', 'Start Time', 'Quantity', 'Earnings', 'Billable', 'Dropped']);
  assert.equal(wrong.rows.length, 0);
  const bad = parseMochiCsv(`${HEADER}\n;08/04/2025;9:00 AM;abc;$0.60;;;No;Yes;No\n;08/04/2025;9:10 AM;5;$0.60;;;No;Maybe;No\n;08/04/2025;9:20 AM;5;xyz;;;No;Yes;No\n;08/04/2025\n`, deps);
  assert.deepEqual(bad.diagnostics.map(d => d.reason), ['duration', 'flags', 'pay', 'format']);
  assert.equal(parseMochiCsv('', deps).missing.length, 6);
});

const mochiRows = x => parseMochiCsv(mochiFile([
  mochiLine('08/04/2025', '9:00 a. m.', 5), mochiLine('08-05-2025', '10:15 p. m.', 4, '$0.48'), mochiLine('08/04/2025', '9:00 a. m.', 5),
  mochiLine('08/06/2025', '9:00 a. m.', 5), mochiLine('08/06/2025', '9:03 a. m.', 4, '$0.48'), mochiLine('08/07/2025', '11:00 a. m.', 0, '$0.00'),
  mochiLine('09/02/2025', '8:00 a. m.', 5), mochiLine('13/05/2025', '9:00 a. m.', 5)]),
  { toDateFromInputs: x.h.toDateFromInputs, callDedupeKey: x.h.callDedupeKey, makeLocalId: x.h.makeLocalId, maxDurationMin: 1440 });

test('el simulacro de importar CSV de Mochi cuenta lo mismo que la importación real y no guarda nada', t => {
  const x = harness(t), parsed = mochiRows(x);
  assert.equal(parsed.rows.length, 6);
  const before = JSON.stringify({ calls, state, settings }), saves = x.saves();
  const plan = x.h.importCalls('', { prepared: parsed.rows, dryRun: true });
  assert.equal(JSON.stringify({ calls, state, settings }), before, 'el simulacro no cambia nada');
  assert.equal(x.saves(), saves);
  assert.equal(plan.accepted.length, 4);
  assert.equal(plan.skippedOverlaps.length, 1);
  assert.equal(plan.futureRows.length, 1);
  assert.equal(plan.skippedDuplicates.length, 0);
  assert.deepEqual(plan.diagnostics.map(d => d.reason), ['duplicate-input', 'date-time']);
  const model = mochiPreviewModel(plan);
  assert.deepEqual([model.count, model.replaced, model.repeated, model.overlapped, model.future, model.unreadable], [4, 0, 1, 1, 1, 1]);
  assert.equal(x.element('callInput').value, '', 'el cuadro de pegar no se toca');
  x.h.importCalls('', { prepared: parsed.rows });
  assert.equal(calls.length, model.count);
  assert.equal(JSON.stringify(calls.map(c => [c.customerId, c.source, c.callDate, c.callStart])),
    JSON.stringify([['', 'import', '08/04/2025', '9:00 AM'], ['', 'import', '08/05/2025', '10:15 PM'], ['', 'import', '08/06/2025', '9:00 AM'], ['', 'import', '08/07/2025', '11:00 AM']]));
});

test('importar el mismo CSV de Mochi dos veces no duplica y una llamada oficial de Propio no se reemplaza', t => {
  const x = harness(t);
  x.import([['777', '08/05/2025', '10:16 PM', '3', 'Yes', 'No', '$0.36']]);
  assert.equal(calls.length, 1);
  const parsed = mochiRows(x);
  const first = mochiPreviewModel(x.h.importCalls('', { prepared: parsed.rows, dryRun: true }));
  assert.equal(first.count, 3, 'la de las 10:15 PM se traslapa con la oficial y se omite');
  assert.equal(first.overlapped, 2);
  x.h.importCalls('', { prepared: parsed.rows });
  assert.equal(calls.length, 4);
  assert.equal(calls.find(c => c.customerId === '777').callStart, '10:16 PM');
  const again = mochiRows(x);
  const second = mochiPreviewModel(x.h.importCalls('', { prepared: again.rows, dryRun: true }));
  assert.equal(second.count, 0);
  assert.equal(second.repeated, 4);
  x.h.importCalls('', { prepared: again.rows });
  assert.equal(calls.length, 4);
});

test('la vista previa de Mochi resume llamadas, fechas, horas, dinero y omitidas en español e inglés', () => {
  const call = (callDate, durationMin, pay) => ({ call: { callDate, durationMin, pay }, replacementKind: null });
  const plan = { accepted: [call('03/30/2026', 5, '$0.60'), call('03/31/2026', 4, '$0.48'), call('11/28/2026', 481, '$57.72')],
    skippedDuplicates: [1, 2, 3, 4], skippedOverlaps: [1, 2], futureRows: [], diagnostics: [{ reason: 'duplicate-input' }, { reason: 'duplicate-input' }] };
  const model = mochiPreviewModel(plan);
  assert.deepEqual([model.count, model.minutes, model.pay, model.dayCount, model.repeated, model.overlapped, model.future, model.unreadable], [3, 490, 58.8, 3, 6, 2, 0, 0]);
  setLanguage('es');
  assert.equal(mochiCountText(3), '3 llamadas nuevas'); assert.equal(mochiCountText(1), '1 llamada nueva'); assert.equal(mochiCountText(0), 'Ninguna llamada nueva');
  assert.match(mochiRangeText(model), /^30 mar.* – 28 nov 2026 · 3 días$/);
  assert.equal(mochiDurationText(481), '8 h 1 min'); assert.equal(mochiDurationText(39), '39 min');
  assert.equal(mochiSkipsText(model), 'Se omiten 6 repetidas y 2 que se traslapan.');
  assert.equal(mochiSkipsText({ repeated: 1, overlapped: 0, future: 0, unreadable: 0 }), 'Se omite 1 repetida.');
  assert.equal(mochiSkipsText({ repeated: 0, overlapped: 0, future: 0, unreadable: 0 }), '');
  setLanguage('en');
  assert.equal(mochiCountText(3), '3 new calls'); assert.equal(mochiCountText(0), 'No new calls');
  assert.match(mochiRangeText(model), /^Mar 30.* – Nov 28, 2026 · 3 days$/);
  assert.equal(mochiSkipsText(model), 'Skipped 6 repeated and 2 that overlap.');
  setLanguage('es');
});

test('el HTML trae todos los ids que usa la pantalla de Mochi y el cuadro de pegar se esconde con una clase', () => {
  const html = fs.readFileSync(new URL('../app.html', import.meta.url), 'utf8');
  const css = fs.readFileSync(new URL('../css/app-shell.css', import.meta.url), 'utf8');
  const ui = fs.readFileSync(new URL('../js/mochi-import.js', import.meta.url), 'utf8');
  const main = fs.readFileSync(new URL('../js/app-main.js', import.meta.url), 'utf8');
  const ids = [...ui.matchAll(/el\('([A-Za-z]+)'\)/g)].map(m => m[1]);
  assert.equal(ids.length, 26);
  for (const id of ids) assert.equal(html.split(`id="${id}"`).length - 1, 1, id);
  assert.equal(html.split('id="callsPasteNote"').length - 1, 1);
  const block = css.slice(css.indexOf('/* mochi csv */'), css.indexOf('/* fin mochi csv */'));
  assert.ok(block.includes('.mochi-previewing') && block.includes('#callsPasteNote') && !/gradient/i.test(block));
  assert.ok(main.includes("initMochiImport(document, {") && main.includes('mochiImport?.reset();'));
  assert.ok(html.indexOf('id="mochiImportBox"') > html.indexOf('id="callsModal"') && html.indexOf('id="mochiImportBox"') < html.indexOf('id="importSkippedSummary"'));
});

test('el CSV que exporta la app se lee desde el detalle de llamadas, con sus columnas en español o en inglés', () => {
  const file = (head, rows) => ['\uFEFFResumen por día,Agosto', 'Moneda,USD', 'Fecha,Llamadas,Productivo (min),Adherencia (%),Ganancias ($)', 'lun 4 de ago,2,21,,2.73', 'Total,2,21,,2.73', '', 'Detalle de llamadas', head, ...rows].join('\r\n');
  const es = 'Fecha,Customer ID,Inicio,Duración (min),Billable,Dropped,Pago base ($),Higher Rate ($),Total ($)';
  const en = 'Date,Customer ID,Home,Duration (min),Billable,Dropped,Base pay ($),Higher Rate ($),Total ($)';
  const rows = ['08/04/2025,111,9:00 AM,9,Yes,No,1.08,0.18,1.26', '08/04/2025,,9:30 AM,12,Yes,No,1.44,0.00,1.44', '08/04/2025,333,10:00 AM,5,Yes,No,0.60,0.07,0.67', '08/04/2025,444,10:30 AM,x,Yes,No,0.60,0.00,0.60'];
  for (const head of [es, en]) {
    const parsed = parseMochiCsv(file(head, rows), standaloneDeps());
    assert.deepEqual(parsed.missing, []);
    assert.deepEqual(parsed.rows.map(r => [r.customerId, r.callDate, r.callStart, r.durationMin, r.pay, r.importOrigin]),
      [['111', '08/04/2025', '9:00 AM', 9, '1.08', undefined], ['', '08/04/2025', '9:30 AM', 12, '1.44', 'mochi'], ['333', '08/04/2025', '10:00 AM', 5, '0.60', undefined]]);
    assert.deepEqual(parsed.rows.map(r => r.frozenHigherRateBonus), [{ tier: 'silver', amount: .18, windowId: '' }, undefined, { tier: 'Higher Rate', amount: .07, windowId: '' }]);
    assert.deepEqual(parsed.diagnostics.map(d => d.reason), ['duration']);
  }
});

test('exportar e importar el CSV de la app devuelve el mismo detalle y no duplica', t => {
  const x = harness(t);
  x.h.document.documentElement = {};
  vm.runInContext(declarations.get('csvField'), x.h);
  const ctx = { translateText, formatCallDayLabel: key => key, formatMinutes: String, csvField: x.h.csvField, parseMoney: x.h.parseMoney, higherRateBonusForCall };
  const exported = () => accountingCsvContent(ctx, { label: 'Agosto' }, x.h.accountingExportDays({ start: new Date(2025, 7, 4), end: new Date(2025, 7, 5) }));
  const read = text => parseMochiCsv(text, { toDateFromInputs: x.h.toDateFromInputs, callDedupeKey: x.h.callDedupeKey, makeLocalId: x.h.makeLocalId, maxDurationMin: 1440 }).rows;
  x.import([['111', '08/04/2025', '9:00 AM', '9', 'Yes', 'No', '$1.08'], ['222', '08/05/2025', '10:00 AM', '5', 'Yes', 'No', '$0.60']]);
  calls[0].frozenHigherRateBonus = { tier: 'bronze', windowId: 'w1' };
  for (const language of ['es', 'en']) {
    setLanguage(language);
    const original = exported(), before = calls;
    const repeated = mochiPreviewModel(x.h.importCalls('', { prepared: read(original), dryRun: true }));
    assert.deepEqual([repeated.count, repeated.repeated], [0, 2]);
    setAppCalls([]);
    const rows = read(original), preview = mochiPreviewModel(x.h.importCalls('', { prepared: rows, dryRun: true }));
    assert.deepEqual([preview.count, preview.pay, preview.bonus], [2, 1.68, .09]);
    x.h.importCalls('', { prepared: rows });
    assert.equal(exported(), original);
    setAppCalls(before);
  }
});

const portalText = rows => rows.map(([customer, time, minutes, pay]) => [customer, '09/01/2025', time, minutes, 'Yes', 'No', pay].join('\t')).join('\n');
const portalRows = () => calls.map(call => [call.customerId, call.callStart, call.durationMin]);

test('Portal V2: lo ya traído del V1 no se repite ni frena las filas nuevas, y el V1 completa el Customer ID', t => {
  const x = harness(t);
  assert.equal(x.h.importCalls(portalText([['42', '9:00 AM', 10, '$1.20']])), true);
  setAppCalls([...calls, { id: 'propio_live', source: 'live', customerId: '', callDate: '09/01/2025', callStart: '11:00 AM', durationMin: 5,
    startISO: at(1, '11:00').toISOString(), endISO: at(1, '11:05').toISOString(), pay: '$0.60', billable: 'Yes', dropped: 'No' }]);
  assert.equal(x.h.importCalls(portalText([['V2', '9:00 AM', 10, '$1.20'], ['V2', '9:30 AM', 5, '$0.60'], ['V2', '11:00 AM', 5, '$0.60']])), true);
  assert.deepEqual(JSON.parse(JSON.stringify(portalRows())).sort(), [['42', '9:00 AM', 10], ['V2', '11:00 AM', 5], ['V2', '9:30 AM', 5]]);
  const reconciled = calls.find(call => call.callStart === '11:00 AM');
  assert.ok(reconciled.records.tool && reconciled.records.propio, 'quedan los dos registros');
  assert.equal(x.h.importCalls(portalText([['77', '11:00 AM', 5, '$0.60']])), true);
  assert.equal(calls.length, 3);
  assert.equal(calls.find(call => call.callStart === '11:00 AM').customerId, '77');
});

test('Portal V2: dos filas que se pisan por el redondeo son dos llamadas y la misma hora corrige', t => {
  const x = harness(t);
  assert.equal(x.h.importCalls(portalText([['V2', '10:00 AM', 2, '$0.24'], ['V2', '10:01 AM', 5, '$0.60']])), true);
  assert.equal(calls.length, 2);
  assert.equal(x.h.importCalls(portalText([['V2', '10:01 AM', 6, '$0.72']])), true);
  assert.deepEqual(JSON.parse(JSON.stringify(portalRows())).sort(), [['V2', '10:00 AM', 2], ['V2', '10:01 AM', 6]]);
});
