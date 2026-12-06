import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../app.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../css/app-core.css', import.meta.url), 'utf8');
const calendarJs = readFileSync(new URL('../js/calendar.js', import.meta.url), 'utf8');
const appMain = readFileSync(new URL('../js/app-main.js', import.meta.url), 'utf8');

test('Calendario: la leyenda de colores va debajo de la cuadricula y se quito el significado de los estados', () => {
  assert.ok(!html.includes('Significado de los estados'));
  assert.ok(!html.includes('cal-status-help'));
  assert.ok(html.indexOf('id="calDayGrid"') < html.indexOf('class="cal-legend-row"'), 'la leyenda debe ir despues de la cuadricula');
  assert.ok(html.indexOf('class="cal-legend-row"') < html.indexOf('</div><!-- /pageCalendar -->'));
  assert.ok(html.indexOf('class="cal-weekday-row"') < html.indexOf('id="calDayGrid"'));
});

test('Calendario: Volver al año y la navegacion del mes quedan en una sola linea', () => {
  assert.match(css, /#calMonthDetailView \.cal-year-nav-row \{ flex-wrap: nowrap;/);
  assert.match(css, /#calMonthDetailView \.cal-nav-track \{ flex: 1 1 0; width: auto; min-width: 0; \}/);
  assert.match(css, /#calMonthDetailView \{ min-width: 0; \}/);
});

test('Calendario: tocar un dia abre el mismo Editar dia de Reportes, sin popup nuevo', () => {
  assert.match(calendarJs, /const cellAttrs = `\$\{titleAttr\} role="button" tabindex="0" data-day-note-edit="\$\{escapeHtml\(dayKey\)\}"`;/);
  assert.match(calendarJs, /class="cal-day-cell \$\{tier\}"\$\{cellAttrs\}>/);
  assert.doesNotMatch(calendarJs, /cal-empty[^\n]*data-day-note-edit/, 'las celdas vacias no se pueden tocar');
  assert.equal((html.match(/id="dayNoteModal"/g) || []).length, 1, 'un solo popup Editar dia');
  assert.match(appMain, /closest\('\[data-day-note-edit\]'\)[\s\S]{0,200}openDayNoteModal\(dayKey, btn\.getAttribute\('data-day-note-focus'\)\)/);
  assert.match(css, /\.cal-day-cell\[data-day-note-edit\] \{ cursor: pointer; \}/);
});

test('Calendario: Enter y Espacio sobre un dia lo abren igual que el toque', () => {
  assert.match(appMain, /e\.key !== 'Enter' && e\.key !== ' '[\s\S]{0,200}closest\('\.cal-day-cell\[data-day-note-edit\]'\)[\s\S]{0,160}cell\.click\(\)/);
});
