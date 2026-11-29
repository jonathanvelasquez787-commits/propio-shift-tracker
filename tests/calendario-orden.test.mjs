import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../app.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../css/app-core.css', import.meta.url), 'utf8');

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
