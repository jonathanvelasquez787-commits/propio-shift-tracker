import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { configureScheduleContext, scheduleTodayKey } from '../js/schedule.js';

const sched = readFileSync(new URL('../js/schedule.js', import.meta.url), 'utf8');
const main = readFileSync(new URL('../js/app-main.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../css/app-shell.css', import.meta.url), 'utf8');
const block = css.slice(css.indexOf('/* horario hoy */'), css.indexOf('/* fin horario hoy */'));

test('El dia de hoy sale del reloj y cambia a las 12:00 am', () => {
  configureScheduleContext({ WEEKDAYS: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] });
  const casos = [['2026-12-13T12:00:00', 'sun'], ['2026-12-14T00:00:00', 'mon'], ['2026-12-14T23:59:00', 'mon'], ['2026-12-15T00:00:00', 'tue'], ['2026-12-17T10:30:00', 'thu'], ['2026-12-19T09:00:00', 'sat']];
  for (const [fecha, esperado] of casos) {
    mock.timers.enable({ apis: ['Date'], now: new Date(fecha) });
    assert.equal(scheduleTodayKey(), esperado, fecha);
    mock.timers.reset();
  }
});

test('Al entrar a Horario desde otra pantalla queda el dia de hoy, sin pisar cambios sin guardar', () => {
  const fn = sched.slice(sched.indexOf('export function showScheduleToday'), sched.indexOf('export function renderDayTabs'));
  assert.match(fn, /scheduleFormIsDirty\(\)\) return;/);
  assert.ok(fn.indexOf('scheduleFormIsDirty()') < fn.indexOf('setScheduleEditDay(todayKey)'), 'primero mira si hay cambios sin guardar');
  assert.match(fn, /syncShiftModalFields\(\)/);
  assert.match(main, /const previousPage = currentPage;/);
  assert.match(main, /if \(page === 'schedule' && previousPage !== 'schedule'\) showScheduleToday\(\);/);
});

test('La pestana de hoy lleva la marca solo en la Plantilla y en la semana actual', () => {
  assert.match(sched, /function scheduleShowsToday\(\) \{\s*return scheduleViewMode === 'template' \|\| \(scheduleViewMode === 'week' && scheduleWeekOffset === 0\);/);
  const tabs = sched.slice(sched.indexOf('export function renderDayTabs'), sched.indexOf('// Pedido del usuario: unificar Trabajo/Break/Lunch'));
  assert.match(tabs, /const isToday = showToday && k === todayKey;/);
  assert.match(tabs, /\$\{isToday \? 'is-today' : ''\}/);
  assert.match(tabs, /setAttribute\('aria-current', 'date'\)/);
});

test('El titulo del dia muestra «Hoy» solo cuando el dia que se mira es hoy', () => {
  const fn = sched.slice(sched.indexOf('function syncScheduleDayTitle'), sched.indexOf('// Pasada la medianoche'));
  assert.match(fn, /scheduleShowsToday\(\) && scheduleEditDay === scheduleTodayKey\(\)/);
  assert.match(fn, /sched-today-chip/);
  assert.match(fn, /translateText\('Hoy'\)/);
  assert.match(sched, /\n      syncScheduleDayTitle\(\);\n      updateShiftLenChip\(\);/);
});

test('Pasada la medianoche la marca se corre sola', () => {
  assert.match(sched, /export function refreshScheduleTodayMark\(\) \{\s*if \(markedTodayKey === scheduleTodayKey\(\)\) return;/);
  assert.match(main, /setInterval\(\(\) => \{\s*refreshScheduleTodayMark\(\);/);
});

test('La marca de hoy no cambia ningun tamano y usa solo colores del tema', () => {
  assert.ok(block.length > 400);
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(block, /linear-gradient|radial-gradient/);
  const pestana = block.split('\n').filter(l => l.includes('.day-tab') && !l.includes('::before')).join('\n');
  assert.match(block, /\.day-tab-name::before\{content:"";width:7px;height:7px;border-radius:50%;/, 'el puntito mide 7 px y no empuja la pestana');
  assert.doesNotMatch(pestana, /[;{]\s*(padding|margin|height|min-height|width|border-width|border):/, 'la pestana no cambia de tamano');
  assert.match(block, /\.day-tab\.is-today:not\(\.active\)\{border-color:var\(--blue\);box-shadow:inset 0 0 0 1px var\(--blue\)\}/);
  assert.match(block, /\.day-tab\.is-today\.off:not\(\.active\)\{opacity:1\}/, 'hoy Libre no se apaga del todo');
  assert.match(block, /\.sched-today-chip\{[^}]*rgba\(var\(--blue-rgb\),\.16\)/);
});
