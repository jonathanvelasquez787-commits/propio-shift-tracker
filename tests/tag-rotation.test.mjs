import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { renderTagCells, TAG_TURN_MS } from '../js/tag-rotation.js';

// DOM mínimo: solo lo que usa el módulo.
class Node {
  constructor(doc) { this.ownerDocument = doc; this.children = []; this.dataset = {}; this.attrs = {}; this.listeners = {}; this.parentNode = null; this.hidden = false; this.html = ''; }
  get innerHTML() { return this.html; }
  set innerHTML(value) { this.html = value; }
  getAttribute(name) { return this.attrs[name] ?? null; }
  setAttribute(name, value) { this.attrs[name] = value; }
  insertBefore(node, ref) { node.remove(); node.parentNode = this; const at = ref ? this.children.indexOf(ref) : this.children.length; this.children.splice(at, 0, node); }
  append(node) { this.insertBefore(node, null); }
  remove() { const list = this.parentNode?.children; if (list) list.splice(list.indexOf(this), 1); this.parentNode = null; }
  get lastElementChild() { return this.children.at(-1); }
  contains(node) { return node === this; }
  addEventListener(type, fn) { this.listeners[type] = fn; }
}
const doc = { createElement: tag => {
  const node = new Node(doc);
  if (tag === 'template') Object.defineProperty(node, 'innerHTML', { set(html) {
    node.content = { children: [...html.matchAll(/<span>(.*?)<\/span>/g)].map(match => { const span = new Node(doc); span.html = match[1]; return span; }) };
  } });
  return node;
} };
const spans = (...texts) => texts.map(text => `<span>${text}</span>`);
const on = cell => cell.children.filter(node => !node.hidden && (!node.dataset.turn || node.dataset.turn === 'in')).map(node => node.html);

test('las píldoras que comparten sitio se turnan cada 4 s, el ACW dura dos turnos y tocar la Diferencia abre su detalle', t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const row = new Node(doc), chip = new Node(doc), diff = new Node(doc);
  chip.html = 'ACW'; diff.html = 'Diferencia';
  let opened = 0; chip.click = () => { opened += 1; };
  const render = () => renderTagCells(row, chip, diff, [
    spans('En turno', 'Conectado'), spans('Calls', 'ACW total', 'Otro'), spans('Gold', 'Silver', 'Bronce'), spans('Adherencia')]);
  render();
  const shown = () => row.children.map(cell => on(cell).join('+'));
  const seen = [shown()];
  for (let i = 0; i < 2; i += 1) { t.mock.timers.tick(TAG_TURN_MS); render(); seen.push(shown()); }
  assert.equal(TAG_TURN_MS, 4000);
  assert.deepEqual(seen, [
    ['ACW', 'En turno', 'Calls', 'Gold', 'Adherencia'],
    ['ACW', 'Conectado', 'ACW total', 'Silver', 'Adherencia'],
    ['Diferencia', 'En turno', 'Otro', 'Bronce', 'Adherencia']]);
  const cell = row.children[0];
  cell.listeners.click({ target: diff });
  assert.equal(opened, 1);
  cell.listeners.click({ target: chip });
  assert.equal(opened, 1, 'el botón ya abre solo: no se abre dos veces');
  diff.hidden = true; render();
  assert.deepEqual(on(cell), ['ACW']);
});

test('las píldoras de Break y Lunch ya no se repiten en Ganancias de hoy', () => {
  const main = fs.readFileSync(new URL('../js/app-main.js', import.meta.url), 'utf8');
  assert.doesNotMatch(main, />(Break|Lunch): \$\{formatDuration/);
  assert.match(main, /renderTagCells\(document\.getElementById\('earningsTagsRow'\),/);
});

test('la píldora del turno se turna En turno, Conectado (aunque coincida) y Adherencia', () => {
  const main = fs.readFileSync(new URL('../js/app-main.js', import.meta.url), 'utf8');
  const call = main.slice(main.indexOf("renderTagCells(document.getElementById('earningsTagsRow'),"));
  const first = call.slice(0, call.indexOf('], ['));
  assert.match(first, /En turno: [^\n]*\n\s*hasShift \? [^\n]*Conectado: [^\n]*\n\s*adherenceForTag \? [^\n]*Adherencia: /);
  assert.doesNotMatch(main, /connectedDiffers/);
});
