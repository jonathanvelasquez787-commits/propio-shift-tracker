import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { ui, translateText } from '../js/i18n.js';
import { confirmReplacement } from '../js/backup-recovery.js';

const source = fs.readFileSync(new URL('../js/app-main.js', import.meta.url), 'utf8');
const body = source.slice(source.indexOf('    function eraseAllData()'), source.indexOf('    function resetDay()'));

function harness(boxes, initialCalls = [{ id: 'c1' }], persist = () => true) {
  const opened = [];
  const context = vm.createContext({
    state: { shiftStartedAt: 'viejo', activeCall: { id: 'en-vivo' }, pauseHistory: [{ id: 'pa1' }], dayNotes: { '12/01/2026': { category: 'sick' } }, productiveGoalMin: 99, earningsGoal: 9, game: { streak: 7 } }, calls: initialCalls,
    settings: { shiftStart: '07:00', adherenceGoalPct: 80, scheduleHistoryByDay: { '12/01/2026': {} }, userName: 'Jonathan', rate: 0.2, theme: 'dark', financePayments: [{ id: 'p1' }], higherRateWindows: [{ id: 'w1' }] },
    useSnapshotTools: (_a, _k, change) => change(),
    canPersistLocalChanges: () => true,
    setAppState: v => { context.state = v; }, setAppCalls: v => { context.calls = v; }, setAppSettings: v => { context.settings = v; },
    defaultState: () => ({ shiftStartedAt: null, activeCall: null, pauseHistory: [], dayNotes: {}, productiveGoalMin: 59, earningsGoal: 7.08, game: { streak: 0 } }),
    defaultSettings: () => ({ shiftStart: '06:00', adherenceGoalPct: 95, scheduleHistoryByDay: {}, userName: '', rate: 0.12, theme: 'auto', higherRateWindows: [] }),
    ensureCurrencySettings() {}, persistFullSnapshot: persist, render() {}, toast() {},
    translateText, closeModal() {}, openModal: id => opened.push(id), renderEmojiPicker() {}, setContextScheduleEditDay() {}, resetCallEditorState() {},
    weekViewOffset: 0, cycleViewOffset: 0, editingGapContext: null, DEFAULT_USER_EMOJI: 'x',
    document: { getElementById: id => (id in boxes ? { checked: boxes[id] } : null) },
  });
  vm.runInContext(body, context);
  return { context, opened };
}
const all = Object.fromEntries(['Calls', 'Shifts', 'Pauses', 'Schedule', 'Goals', 'HigherRate', 'Profile', 'Settings', 'Finance'].map(name => [`resetErase${name}Input`, false]));
const run = (boxes, initialCalls, persist) => { const h = harness({ ...all, ...boxes }, initialCalls, persist); const result = vm.runInContext('eraseAllData()', h.context); return { ...h, result }; };

test('reiniciar con solo "Llamadas" marcada deja turnos, pausas, horario, perfil y Finanzas', () => {
  const { context } = run({ resetEraseCallsInput: true });
  assert.equal(context.calls.length, 0);
  assert.equal(context.state.activeCall, null);
  assert.equal(context.state.shiftStartedAt, 'viejo');
  assert.equal(context.state.pauseHistory.length, 1);
  assert.equal(context.state.game.streak, 7);
  assert.equal(context.state.productiveGoalMin, 99);
  assert.equal(context.settings.shiftStart, '07:00');
  assert.equal(context.settings.userName, 'Jonathan');
  assert.deepEqual(JSON.parse(JSON.stringify(context.settings.financePayments)), [{ id: 'p1' }]);
  assert.equal(context.settings.higherRateWindows.length, 1);
});

test('reiniciar con solo "Horario" marcada conserva llamadas, metas y perfil', () => {
  const { context } = run({ resetEraseScheduleInput: true });
  assert.equal(context.calls.length, 1);
  assert.equal(context.state.shiftStartedAt, 'viejo');
  assert.equal(context.state.productiveGoalMin, 99);
  assert.equal(context.settings.adherenceGoalPct, 80);
  assert.equal(context.settings.shiftStart, '06:00');
  assert.deepEqual(JSON.parse(JSON.stringify(context.settings.scheduleHistoryByDay)), {});
  assert.equal(context.settings.userName, 'Jonathan');
  assert.equal(context.settings.theme, 'dark');
  assert.equal(context.settings.higherRateWindows.length, 1);
});

test('reiniciar con solo "Higher Rate" marcada borra las ventanas y conserva horario, llamadas y perfil', () => {
  const { context } = run({ resetEraseHigherRateInput: true });
  assert.equal(context.settings.higherRateWindows.length, 0);
  assert.equal(context.calls.length, 1);
  assert.equal(context.settings.shiftStart, '07:00');
  assert.equal(context.settings.userName, 'Jonathan');
});

test('reiniciar con solo "Higher Rate" marcada quita el bono guardado de las llamadas que se conservan', () => {
  const original = [{ id: 'a', pay: '2.40', frozenHigherRateBonus: { tier: 'gold', amount: 0.36, windowId: 'w1' } }, { id: 'b', pay: '2.40' }];
  const { context } = run({ resetEraseHigherRateInput: true }, original);
  assert.deepEqual(JSON.parse(JSON.stringify(context.calls)), [{ id: 'a', pay: '2.40' }, { id: 'b', pay: '2.40' }]);
  assert.equal(context.settings.higherRateWindows.length, 0);
});

test('reiniciar sin la casilla "Higher Rate" o sin poder guardar deja el bono guardado de las llamadas', () => {
  const original = () => [{ id: 'a', pay: '2.40', frozenHigherRateBonus: { tier: 'gold', amount: 0.36, windowId: 'w1' } }];
  const sinCasilla = run({ resetEraseScheduleInput: true }, original());
  assert.equal(sinCasilla.context.calls[0].frozenHigherRateBonus.tier, 'gold');
  const sinGuardar = run({ resetEraseHigherRateInput: true }, original(), () => false);
  assert.equal(sinGuardar.result, false);
  assert.equal(sinGuardar.context.calls[0].frozenHigherRateBonus.tier, 'gold');
  assert.equal(sinGuardar.context.settings.higherRateWindows.length, 1);
});

test('reiniciar con solo "Perfil" marcada borra el nombre, conserva los ajustes y vuelve la bienvenida', () => {
  const { context, opened } = run({ resetEraseProfileInput: true });
  assert.equal(context.settings.userName, '');
  assert.equal(context.settings.rate, 0.2);
  assert.equal(context.settings.theme, 'dark'); // el tema elegido se conserva al reiniciar
  assert.equal(context.settings.shiftStart, '07:00');
  assert.equal(context.calls.length, 1);
  assert.deepEqual(opened, ['onboardingModal']);
});

test('reiniciar sin tocar el perfil no vuelve a pedir el nombre', () => {
  const { opened, result } = run({ resetEraseCallsInput: true, resetEraseScheduleInput: true, resetEraseSettingsInput: true });
  assert.equal(result, true);
  assert.deepEqual(opened, []);
});

test('reiniciar con las 9 casillas marcadas borra todo, Finanzas y Higher Rate incluidas', () => {
  const { context } = run(Object.fromEntries(Object.keys(all).map(id => [id, true])));
  assert.equal(context.calls.length, 0);
  assert.equal(context.state.shiftStartedAt, null);
  assert.equal(context.state.game.streak, 0);
  assert.equal(context.state.productiveGoalMin, 59);
  assert.equal(context.settings.rate, 0.12);
  assert.equal(context.settings.userName, '');
  assert.equal(Object.hasOwn(context.settings, 'financePayments'), false);
  assert.equal(context.settings.higherRateWindows.length, 0);
});

test('reiniciar con solo "Turnos" marcada conserva llamadas y pausas', () => {
  const { context } = run({ resetEraseShiftsInput: true });
  assert.equal(context.state.shiftStartedAt, null);
  assert.deepEqual(JSON.parse(JSON.stringify(context.state.dayNotes)), {});
  assert.equal(context.calls.length, 1);
  assert.equal(context.state.activeCall.id, 'en-vivo');
  assert.equal(context.state.pauseHistory.length, 1);
  assert.equal(context.state.game.streak, 7);
});

test('reiniciar con solo "Pausas y acciones" marcada conserva llamadas y turnos', () => {
  const { context } = run({ resetErasePausesInput: true });
  assert.equal(context.state.pauseHistory.length, 0);
  assert.equal(context.state.shiftStartedAt, 'viejo');
  assert.equal(context.calls.length, 1);
  assert.equal(context.state.game.streak, 7);
});

test('reiniciar con solo "Metas" marcada conserva el horario y los premios', () => {
  const { context } = run({ resetEraseGoalsInput: true });
  assert.equal(context.state.productiveGoalMin, 59);
  assert.equal(context.state.earningsGoal, 7.08);
  assert.equal(context.settings.adherenceGoalPct, 95);
  assert.equal(context.settings.shiftStart, '07:00');
  assert.equal(context.state.shiftStartedAt, 'viejo');
  assert.equal(context.state.game.streak, 7);
});

test('reiniciar con solo "Ajustes" marcada conserva el perfil y no vuelve la bienvenida', () => {
  const { context, opened } = run({ resetEraseSettingsInput: true });
  assert.equal(context.settings.rate, 0.12);
  assert.equal(context.settings.theme, 'dark');
  assert.equal(context.settings.userName, 'Jonathan');
  assert.equal(context.settings.shiftStart, '07:00');
  assert.equal(context.calls.length, 1);
  assert.deepEqual(opened, []);
});

test('los premios solo se reinician con Llamadas, Turnos y Pausas y acciones juntas', () => {
  const dos = run({ resetEraseCallsInput: true, resetEraseShiftsInput: true });
  assert.equal(dos.context.state.game.streak, 7);
  const tres = run({ resetEraseCallsInput: true, resetEraseShiftsInput: true, resetErasePausesInput: true });
  assert.equal(tres.context.state.game.streak, 0);
  assert.equal(tres.context.state.productiveGoalMin, 99);
  assert.equal(tres.context.state.pauseHistory.length, 0);
});

test('reiniciar sin ninguna casilla marcada no cambia nada', () => {
  const { context, result } = run({});
  assert.equal(result, false);
  assert.equal(context.calls.length, 1);
  assert.equal(context.settings.userName, 'Jonathan');
});

test('el aviso de reiniciar trae 9 casillas: siete marcadas, Higher Rate y Finanzas sin marcar', () => {
  const details = { innerHTML: '', className: '' };
  const prior = globalThis.document;
  globalThis.document = { getElementById: id => (id === 'confirmModalDetails' ? details : null) };
  try {
    const data = { state: {}, calls: [], settings: {} };
    confirmReplacement({ ui, translateText, escapeHtml: String, data: () => data, account: () => 'a', preserve() {}, appConfirm() {}, canPersistLocalChanges: () => true, toast() {}, restore() {} }, 'reset', () => true);
  } finally { if (prior === undefined) delete globalThis.document; else globalThis.document = prior; }
  for (const name of ['Calls', 'Shifts', 'Pauses', 'Schedule', 'Goals', 'Profile', 'Settings']) assert.match(details.innerHTML, new RegExp(`id="resetErase${name}Input" type="checkbox" checked/>`));
  assert.equal((details.innerHTML.match(/class="reset-pick"/g) || []).length, 9);
  assert.doesNotMatch(details.innerHTML, /Llamadas y turnos|Horario y metas|Perfil y ajustes/);
  assert.match(details.innerHTML, /id="resetEraseFinanceInput" type="checkbox"\/>/);
  assert.match(details.innerHTML, /id="resetEraseHigherRateInput" type="checkbox"\/>/);
  assert.match(details.innerHTML, /id="resetHowBtn"[^>]*aria-label="[^"]+"[^>]*>(¿\?|\?)<\/button>/);
  assert.doesNotMatch(details.innerHTML, /También borrar Finanzas|Also delete Finance/);
});
