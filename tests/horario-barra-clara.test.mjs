import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const js = readFileSync(new URL('../js/schedule.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../css/app-shell.css', import.meta.url), 'utf8');
const fn = js.slice(js.indexOf('export function renderDayBar()'), js.indexOf('export function updateScheduleRowSummary'));
const block = css.slice(css.indexOf('/* horario barra una fila */'), css.indexOf('/* fin horario barra una fila */'));

test('La barra del dia pone en cada tramo el icono, la hora de inicio y la duracion', () => {
  assert.match(fn, /sched-bar-ic/);
  assert.match(fn, /sched-bar-range">\$\{clock\(shiftStart \+ from\)\}</);
  assert.match(fn, /sched-bar-dur">\$\{durLabel\}</);
  assert.match(fn, /formatBlockDurationLabel\(dur\)/);
  assert.match(fn, /BLOCK_TIMELINE_META/);
  assert.match(fn, /ticks\.innerHTML = ''/);
});

test('Todos los tramos de la barra del dia llevan lo mismo, sin depender del ancho', () => {
  assert.doesNotMatch(fn, /barWidth|ResizeObserver|data-bar-size|data-bar-detail|sched-bar-name|sched-bar-gap/);
  assert.doesNotMatch(fn, /style="flex:/);
  assert.match(fn, /title="\$\{BLOCK_TYPE_LABELS\[t\]\} \$\{range\} \(\$\{durLabel\}\)"/, 'el titulo conserva el horario completo');
});

test('La barra del dia es una sola fila baja con tramos del mismo ancho', () => {
  assert.ok(block.length > 200);
  assert.match(block, /\.sched-daybar \{ height: 60px; gap: 4px; \}/);
  assert.match(block, /\.sched-bar-seg \{ flex: 1 1 0;/);
  assert.match(block, /\.sched-daybar-ticks \{ display: none; \}/);
  assert.doesNotMatch(block, /flex-wrap|grid/);
});

test('El estilo de la barra del dia usa solo variables del tema', () => {
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(css, /horario barra clara|horario barra alta/);
});
