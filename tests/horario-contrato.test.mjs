import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setAppSettings } from '../js/app-context.js';
import { baseDayConfigFor, dayConfigFor, defaultWeeklySchedule } from '../js/bridge-plan.js';
import {
  activeContractDays, breakContractDay, canSignDay, contractIsActive, contractTypingProgress, hasActiveContracts, signContractDays,
} from '../js/schedule-contract.js';

const read = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const TODAY = '12/14/2026';
const TUE = '12/15/2026';
const WED = '12/16/2026';

function freshSettings() {
  const settings = { weeklySchedule: defaultWeeklySchedule(), scheduleOverridesByWeek: {}, scheduleHistoryByDay: {}, scheduleContracts: {} };
  setAppSettings(settings);
  return settings;
}

test('contrato: solo se firma desde mañana, nunca hoy ni días pasados ni un día ya firmado', () => {
  const settings = freshSettings();
  assert.equal(canSignDay(settings, TODAY, TODAY), false);
  assert.equal(canSignDay(settings, '12/13/2026', TODAY), false);
  assert.equal(canSignDay(settings, TUE, TODAY), true);
  assert.equal(canSignDay(settings, 'no-es-fecha', TODAY), false);
  signContractDays(settings, [{ dayKey: TUE, config: baseDayConfigFor(TUE) }], TODAY, '2026-12-14T16:30:00.000Z');
  assert.equal(canSignDay(settings, TUE, TODAY), false);
});

test('contrato: firmar congela el horario del día y la plantilla ya no lo mueve', () => {
  const settings = freshSettings();
  const before = JSON.parse(JSON.stringify(baseDayConfigFor(TUE)));
  const signed = signContractDays(settings, [{ dayKey: TUE, config: baseDayConfigFor(TUE) }], TODAY, '2026-12-14T16:30:00.000Z');
  assert.equal(signed, 1);
  settings.weeklySchedule.tue = { ...settings.weeklySchedule.tue, start: '09:00', end: '17:00', blocks: [] };
  assert.deepEqual(dayConfigFor(TUE), before, 'el martes firmado sigue como estaba al firmar');
  assert.deepEqual(dayConfigFor(WED), settings.weeklySchedule.wed, 'otros días siguen su plantilla');
  assert.notDeepEqual(dayConfigFor(TUE), settings.weeklySchedule.tue);
});

test('contrato: lo firmado no cambia con una semana personalizada nueva', () => {
  const settings = freshSettings();
  const before = JSON.parse(JSON.stringify(baseDayConfigFor(TUE)));
  signContractDays(settings, [{ dayKey: TUE, config: baseDayConfigFor(TUE) }], TODAY, 'x');
  settings.scheduleOverridesByWeek['2026-12-12'] = { tue: { off: true, start: '07:00', end: '15:00', blocks: [] } };
  assert.deepEqual(dayConfigFor(TUE), before);
});

test('contrato: romper libera solo ese día y lo devuelve a la plantilla', () => {
  const settings = freshSettings();
  signContractDays(settings, [
    { dayKey: TUE, config: baseDayConfigFor(TUE) },
    { dayKey: WED, config: baseDayConfigFor(WED) },
  ], TODAY, 'x');
  settings.weeklySchedule.tue = { ...settings.weeklySchedule.tue, start: '10:00', end: '18:00' };
  assert.equal(breakContractDay(settings, TUE, TODAY), true);
  assert.equal(contractIsActive(settings, TUE, TODAY), false);
  assert.equal(dayConfigFor(TUE).start, '10:00');
  assert.equal(contractIsActive(settings, WED, TODAY), true, 'el miércoles sigue firmado');
  assert.equal(breakContractDay(settings, TUE, TODAY), false, 'romper dos veces no hace nada');
});

test('contrato: un contrato solo manda hasta el final de su día', () => {
  const settings = freshSettings();
  signContractDays(settings, [{ dayKey: TUE, config: baseDayConfigFor(TUE) }], TODAY, 'x');
  assert.equal(contractIsActive(settings, TUE, TUE), true, 'el mismo día sigue firmado');
  assert.equal(contractIsActive(settings, TUE, WED), false, 'al día siguiente ya es historial');
  assert.equal(hasActiveContracts(settings, TUE), true);
  assert.equal(hasActiveContracts(settings, WED), false);
  assert.deepEqual(activeContractDays(settings, TODAY), [TUE]);
  assert.equal(breakContractDay(settings, TUE, WED), false, 'un día pasado ya no se rompe');
  assert.ok(settings.scheduleHistoryByDay[TUE], 'el horario del día pasado queda como historial');
});

test('contrato: el mensaje no distingue mayúsculas ni espacios repetidos, pero sí letras, tildes y signos', () => {
  const message = 'Firmé este contrato. Nadie me obliga.';
  assert.equal(contractTypingProgress('firmé   ESTE contrato. nadie me obliga.', message).exact, true);
  assert.equal(contractTypingProgress('firmé este contrato. nadie me obliga. ', message).exact, true, 'un espacio al final no estorba');
  assert.equal(contractTypingProgress('firme este contrato. nadie me obliga.', message).exact, false, 'sin tilde no vale');
  assert.equal(contractTypingProgress('firmé este contrato nadie me obliga', message).exact, false, 'sin signos no vale');
  const half = contractTypingProgress('Firmé este', message);
  assert.deepEqual([half.matched, half.wrong, half.exact], [10, false, false]);
  const wrong = contractTypingProgress('Firmé esto', message);
  assert.deepEqual([wrong.matched, wrong.wrong, wrong.exact], [9, true, false]);
  assert.equal(contractTypingProgress('', message).matched, 0);
  assert.equal(contractTypingProgress(`${message} y más`, message).exact, false, 'texto de sobra no vale');
});

test('contrato: Horario no deja guardar ni copiar sobre un día firmado', () => {
  const js = read('js/schedule.js');
  const save = js.slice(js.indexOf('export async function saveShiftWindow'), js.indexOf('export function copyDayToAll'));
  assert.match(save, /if \(typeof scheduleDayContracted === 'function' && scheduleDayContracted\(\)\) \{ toast\(translateText\('Para cambiar este horario tienes que romper el contrato\.'\)\); return; \}/);
  const all = js.slice(js.indexOf('export function copyDayToAll'), js.indexOf('export function copyDayToWeekend'));
  assert.match(all, /!\(typeof scheduleDayContracted === 'function' && scheduleDayContracted\(key\)\)/);
  assert.match(all, /reviewScheduleChange\(cfg, weekdayKeys/);
  assert.match(all, /weekdayKeys\.forEach\(k =>/);
  const weekend = js.slice(js.indexOf('export function copyDayToWeekend'));
  assert.match(weekend, /\['sat', 'sun'\]\.filter\(key => !\(typeof scheduleDayContracted === 'function' && scheduleDayContracted\(key\)\)\)/);
  assert.match(weekend, /weekendKeys\.forEach\(k =>/);
});

test('contrato: el formulario de un día firmado va apagado, con el horario congelado y sin avisos de cambios', () => {
  const js = read('js/schedule.js');
  assert.match(js, /setScheduleFormDisabled\(isPast \|\| !hasCustom \|\| dayContracted\)/);
  assert.match(js, /customInput\.disabled = isPast \|\| dayContracted/);
  assert.match(js, /const cfg = scheduleStoredConfig\(scheduleEditDay, target\) \|\| defaultDaySchedule\(true\)/);
  assert.match(js, /if \(scheduleDayContracted\(\)\) return false;\n\s+const stored = activeScheduleTarget\(\)\[scheduleEditDay\]/);
  assert.match(js, /day-tab-lock/);
  assert.match(js, /arrow\.toggleAttribute\('hidden', !signable\)/, 'la flecha es un SVG: hidden no le funciona como propiedad');
});

test('contrato: la Plantilla no tiene contrato, solo la Semana específica', () => {
  const js = read('js/schedule.js');
  assert.match(js, /function scheduleDayContracted[^{]*\{\n\s+if \(scheduleViewMode !== 'week'\) return false;/);
  assert.match(js, /const show = scheduleViewMode === 'week' && !isPast;/);
});

test('contrato: Editar día no deja pasar un día firmado a Libre ni a Trabajado', () => {
  const main = read('js/app-main.js');
  const setNote = main.slice(main.indexOf('function setDayNote('), main.indexOf('export function weekSummaryForOffset'));
  assert.match(setNote, /typeof contractIsActive === 'function' && contractIsActive\(settings, normalized, todayCallDateKey\(\)\) && forced !== /);
  assert.ok(setNote.indexOf('contractIsActive') < setNote.indexOf('state.dayNotes[normalized] = '), 'la guardia va antes de guardar');
  assert.match(main, /#dayNoteStatusTabs \[data-daynote-status\], #dayNoteCategoryChips \.dn-chip\.is-free/);
  assert.match(main, /syncDayNoteCategoryUI\(\);\n\s+syncDayNoteContractLock\(normalized\);/);
});

test('contrato: Reiniciar todos los datos no borra el Horario mientras haya contratos', () => {
  const main = read('js/app-main.js');
  assert.match(main, /'scheduleHistoryByDay', 'scheduleContracts'\]/, 'los contratos cuentan como Horario, no como Ajustes');
  assert.match(main, /schedule: erases\('resetEraseScheduleInput'\) && !\(typeof hasActiveContracts === 'function' && hasActiveContracts\(settings, todayCallDateKey\(\)\)\)/);
  assert.match(main, /scheduleContractsLocked: \(\) => hasActiveContracts\(settings, todayCallDateKey\(\)\)/);
  const picker = read('js/backup-recovery.js');
  assert.match(picker, /!scheduleLocked, scheduleLocked\]/);
  assert.match(picker, /\$\{locked \? ' disabled' : ''\}/);
  assert.match(main, /scheduleContracts: \{\},/, 'ajustes por defecto');
});

test('contrato: el mensaje no se puede pegar ni arrastrar, ni copiar del recuadro', () => {
  const main = read('js/app-main.js');
  assert.match(main, /\['paste', 'drop'\]\.forEach\(type => contractBreakInput\.addEventListener\(type, e => e\.preventDefault\(\)\)\)/);
  assert.match(main, /'insertFromPaste', 'insertFromPasteAsQuotation', 'insertFromDrop'/);
  const css = read('css/app-shell.css');
  const block = css.slice(css.indexOf('/* contrato de horario */'), css.indexOf('/* fin contrato de horario */'));
  assert.ok(block.length > 500);
  assert.match(block, /\.contract-quote \{[^}]*user-select: none/);
  const html = read('app.html');
  assert.match(html, /id="contractBreakInput" rows="4" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"/);
  assert.match(html, /<button class="mc-btn-warn-pill contract-break-ok" id="contractBreakOkBtn" type="button" disabled>/, 'romper empieza apagado');
});

test('contrato: romper el contrato exige el mensaje completo y vuelve a comprobarlo al confirmar', () => {
  const js = read('js/schedule.js');
  const fn = js.slice(js.indexOf('export function confirmContractBreak'), js.indexOf('    // Guardar día modifica únicamente'));
  assert.match(fn, /contractTypingProgress\(input\.value, contractBreakMessage\(\)\)\.exact/);
  assert.match(fn, /breakContractDay\(settings, key, todayCallDateKey\(\)\)/);
  assert.match(js, /if \(ok\) ok\.disabled = !progress\.exact;/);
});
