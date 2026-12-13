import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { toMinutes, formatHHMM, minutesToHHMM } from '../js/bridge-plan.js';

const js = readFileSync(new URL('../js/schedule.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../css/app-shell.css', import.meta.url), 'utf8');
const fn = js.slice(js.indexOf('export function daySegmentsHtml('), js.indexOf('export function updateScheduleRowSummary'));
const block = css.slice(css.indexOf('/* horario barra una fila */'), css.indexOf('/* fin horario barra una fila */'));

test('La barra del dia pone en cada tramo el icono, la hora de inicio y la duracion', () => {
  assert.match(fn, /sched-bar-ic/);
  assert.match(fn, /sched-bar-range">\$\{clock\(startMin\)\}<span class="sched-bar-to">/);
  assert.match(fn, /sched-bar-dur">\$\{durLabel\}</);
  assert.match(fn, /formatBlockDurationLabel\(dur\)/);
  assert.match(fn, /BLOCK_TIMELINE_META/);
  assert.match(fn, /ticks\.innerHTML = ''/);
});

test('Todos los tramos de la barra del dia llevan lo mismo, sin depender del ancho', () => {
  assert.doesNotMatch(fn, /barWidth|ResizeObserver|data-bar-size|data-bar-detail|sched-bar-gap/);
  assert.doesNotMatch(fn, /style="flex:/);
  assert.match(fn, /title="\$\{BLOCK_TYPE_LABELS\[t\]\} \$\{range\} \(\$\{durLabel\}\)"/, 'el titulo conserva el horario completo');
});

test('La barra del dia es una sola fila baja con tramos del mismo ancho', () => {
  assert.ok(block.length > 200);
  assert.match(block, /#scheduleConfigAccordion \.sched-daybar, [^{]*\{ height: 60px; gap: 4px; \}/);
  assert.match(block, /\.sched-bar-seg \{ flex: 1 1 0;/);
  assert.match(block, /\.sched-daybar-ticks \{ display: none; \}/);
  assert.doesNotMatch(block, /flex-wrap|grid/);
});

test('El estilo de la barra del dia usa solo variables del tema', () => {
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(css, /horario barra clara|horario barra alta/);
});

test('En escritorio la barra del dia muestra el nombre y la hora de fin; en celular no', () => {
  assert.match(fn, /sched-bar-head">\$\{icon\}<span class="sched-bar-name">\$\{BLOCK_TYPE_LABELS\[t\]\}</);
  assert.match(fn, /sched-bar-to"> - \$\{clock\(startMin \+ dur\)\}</);
  assert.match(block, /#scheduleConfigAccordion \.sched-bar-to, [^{]*\{ display: none; \}/);
  assert.match(block, /@media \(min-width: 761px\) \{[^}]*\.sched-bar-name \{ display: inline;[^}]*\}[^}]*\.sched-bar-to \{ display: inline; \}/);
});

test('La ventana Revisar horario usa las mismas reglas de la barra del Horario', () => {
  assert.match(block, /#confirmModal \.sched-review \.sched-bar-seg/);
  assert.match(block, /#confirmModal \.sched-review \.sched-bar-name/);
  assert.match(js, /barSegments: segs => daySegmentsHtml\(segs\)/);
});

const appMain = readFileSync(new URL('../js/app-main.js', import.meta.url), 'utf8');
const followSrc = js.slice(js.indexOf('// Inicio y Fin del día siguen a los bloques'), js.indexOf('export function renderBlocksEditor')).replace(/export function/g, 'function');

function dayEditor(start, end, blocks) {
  const inputs = { dayStartInput: { value: start }, dayEndInput: { value: end } };
  const rows = blocks.map(([s, e]) => ({
    dataset: {},
    inputs: { '.block-start-input': { value: s }, '.block-end-input': { value: e } },
    querySelector(sel) { return this.inputs[sel] || null; },
  }));
  const document = {
    getElementById: id => inputs[id] || null,
    querySelectorAll: sel => (sel === '#blocksEditorList .block-row' ? rows : []),
  };
  const api = new Function('document', 'toMinutes', 'formatHHMM', 'minutesToHHMM', 'updateScheduleRowSummary', 'updateShiftLenChip', 'renderDayBar',
    `${followSrc}\nreturn { stampBlockRows, fitShiftWindowToBlocks, followShiftWindow };`)(document, toMinutes, formatHHMM, minutesToHHMM, () => {}, () => {}, () => {});
  api.stampBlockRows();
  const edit = (i, kind, value) => { rows[i].inputs[kind === 'start' ? '.block-start-input' : '.block-end-input'].value = value; api.followShiftWindow(rows[i], kind); };
  return { inputs, rows, edit, api, window: () => `${inputs.dayStartInput.value}-${inputs.dayEndInput.value}` };
}
const FULL_DAY = [['07:00', '09:30'], ['09:30', '09:50'], ['09:50', '12:20'], ['12:20', '13:10'], ['13:10', '15:40'], ['15:40', '16:00']];

test('Inicio y Fin del dia siguen al primer Desde y al ultimo Hasta, tambien al acortarse', () => {
  const d = dayEditor('07:00', '16:00', FULL_DAY);
  d.edit(0, 'start', '06:30');
  assert.equal(d.window(), '06:30-16:00');
  d.edit(5, 'end', '16:20');
  assert.equal(d.window(), '06:30-16:20');
  d.edit(0, 'start', '07:30');
  d.edit(5, 'end', '15:40');
  assert.equal(d.window(), '07:30-15:40');
});

test('Un bloque del medio dentro del turno no mueve Inicio ni Fin y uno que se sale lo amplia', () => {
  const d = dayEditor('07:00', '16:00', FULL_DAY);
  d.edit(1, 'end', '10:00');
  assert.equal(d.window(), '07:00-16:00');
  d.edit(2, 'end', '16:30');
  assert.equal(d.window(), '07:00-16:30');
});

test('Si el ultimo bloque termina antes del Fin, tocar ese Hasta pega el Fin al bloque', () => {
  const d = dayEditor('07:00', '16:00', [['07:00', '12:00'], ['12:00', '15:00']]);
  d.edit(0, 'end', '11:30');
  assert.equal(d.window(), '07:00-16:00');
  d.edit(1, 'end', '15:30');
  assert.equal(d.window(), '07:00-15:30');
});

test('Un turno de noche tambien sigue a sus bloques', () => {
  const d = dayEditor('22:00', '06:00', [['22:00', '00:30'], ['00:30', '03:00'], ['03:00', '06:00']]);
  d.edit(2, 'end', '06:30');
  assert.equal(d.window(), '22:00-06:30');
  d.edit(0, 'start', '21:30');
  assert.equal(d.window(), '21:30-06:30');
});

test('Quitar el primer o el ultimo bloque ajusta el turno y agregar uno fuera del turno lo amplia', () => {
  const d = dayEditor('07:00', '16:00', FULL_DAY);
  d.rows.splice(5, 1);
  d.api.fitShiftWindowToBlocks({ endEdge: true });
  assert.equal(d.window(), '07:00-15:40', 'al quitar el ultimo, el Fin baja al Hasta del nuevo ultimo');
  d.rows.push({ dataset: {}, inputs: { '.block-start-input': { value: '15:40' }, '.block-end-input': { value: '15:55' } }, querySelector(sel) { return this.inputs[sel] || null; } });
  d.api.fitShiftWindowToBlocks();
  assert.equal(d.window(), '07:00-15:55', 'un bloque nuevo que pasa del Fin amplia el turno');
});

test('El editor conecta los bloques con Inicio y Fin al escribir, agregar y quitar', () => {
  assert.match(appMain, /if \(row\) followShiftWindow\(row, timeInput\.classList\.contains\('block-start-input'\) \? 'start' : 'end'\);\n\s*if \(row\) updateScheduleRowSummary\(row\);/);
  assert.match(js, /current\.push\(\{ type, start: newStart, dur \}\);\n\s*renderBlocksEditor\(current\);\n\s*fitShiftWindowToBlocks\(\);/);
  assert.match(js, /renderBlocksEditor\(current\);\n\s*fitShiftWindowToBlocks\(\{ startEdge: edges\.first, endEdge: edges\.last \}\);/);
  assert.match(js, /stampBlockRows\(\);\n\s*renderDayBar\(\);/);
});

const bloquesB = css.slice(css.indexOf('/* horario rediseño B */'), css.indexOf('/* fin horario rediseño B */'));

test('El Break del Horario usa el violeta de la app y los tramos van con borde de color, sin relleno', () => {
  assert.ok(bloquesB.length > 500);
  assert.doesNotMatch(bloquesB, /5b6482|7b84a8|123,\s*132,\s*168/);
  assert.match(bloquesB, /--hb-break-rgb: 192, 132, 252/);
  assert.match(bloquesB, /\.sched-bar-seg, [^{]*\{[^}]*background: var\(--seg-bg\)[^}]*box-shadow: inset 0 0 0 2px var\(--seg-c\)/);
  assert.match(bloquesB, /\.sched-bar-seg\[data-bar-type="break"\][^{]*\{ --seg-c: var\(--seg-break\); \}/);
  assert.match(bloquesB, /\.sched-bk\[data-block-type="break"\] \.sched-tl-card::before \{ background: rgb\(var\(--hb-break-rgb\)\); \}/);
});

test('En tema claro el Trabajo del Horario es indigo y no se confunde con el Break', () => {
  const claro = /html:root\.theme-light #scheduleConfigAccordion[^{]*\{([^}]*)\}/.exec(bloquesB);
  assert.ok(claro, 'regla del tema claro');
  assert.match(claro[1], /--hb-work-rgb: var\(--rail-work-rgb\)/);
  assert.match(claro[1], /--hb-break-rgb: var\(--rail-break-rgb\)/);
  assert.match(bloquesB, /@media \(prefers-color-scheme: light\) \{ html:root:not\(\.theme-dark\) #scheduleConfigAccordion[^{]*\{[^}]*--hb-work-rgb: var\(--rail-work-rgb\)/);
});

test('En tema claro las lineas de las tarjetas y casillas de bloque usan el tono firme', () => {
  assert.match(bloquesB, /--hb-line: var\(--line\);/);
  const claro = /html:root\.theme-light #scheduleConfigAccordion[^{]*\{([^}]*)\}/.exec(bloquesB);
  assert.ok(claro, 'regla del tema claro');
  assert.match(claro[1], /--hb-line: var\(--line-2\)/);
  assert.match(bloquesB, /@media \(prefers-color-scheme: light\) \{ html:root:not\(\.theme-dark\) #scheduleConfigAccordion[^{]*\{[^}]*--hb-line: var\(--line-2\)/);
  assert.match(bloquesB, /\.sched-bk \.sched-tl-card \{[^}]*border: 1px solid var\(--hb-line\)/);
  assert.match(bloquesB, /\.sched-bk-field \{[^}]*border: 1px solid var\(--hb-line\)/);
});
