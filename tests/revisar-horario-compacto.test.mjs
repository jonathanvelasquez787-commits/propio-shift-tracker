import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { confirmSchedulePlan } from '../js/shift-work-review.js';

const css = readFileSync(new URL('../css/app-shell.css', import.meta.url), 'utf8');

function run(plan) {
  const els = new Map();
  const get = id => { if (!els.has(id)) els.set(id, { textContent: '', className: '', innerHTML: '' }); return els.get(id); };
  globalThis.document = { getElementById: get };
  const ui = (s, ...v) => s.reduce((a, p, i) => a + p + (i < v.length ? v[i] : ''), '');
  const esc = v => String(v);
  confirmSchedulePlan({ ui, translateText: t => t, escapeHtml: esc, appConfirm() {}, signature: () => 'x', toast() {}, valid: () => true,
    timeLabel: t => t, blockLabel: t => t,
    barSegments: segs => segs.map(s => `<span class="sched-bar-seg" data-bar-type="${s.type}" data-start="${s.startMin}" data-dur="${s.dur}"></span>`).join('') }, plan, () => true);
  return get('confirmModalDetails');
}
const cfg = { start: '06:00', end: '14:00', blocks: [{ type: 'work', start: '06:00', dur: 480 }] };
const days = [{ label: 'Lunes', before: cfg }, { label: 'Martes', before: cfg }, { label: 'Miércoles', before: cfg }];

test('revisar horario compacto: sin cambios muestra una sola fila rv-same', () => {
  const el = run({ config: cfg, keys: ['mon', 'tue', 'wed'], order: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], days, scope: '' });
  assert.match(el.className, /sched-review/);
  assert.match(el.innerHTML, /rv-same/);
  assert.doesNotMatch(el.innerHTML, /rv-diff/);
  assert.doesNotMatch(el.innerHTML, /polished-days/);
  assert.match(el.innerHTML, /Lunes a Miércoles/);
  assert.equal((el.innerHTML.match(/<span class="on">/g) || []).length, 3, 'resalta los 3 dias que se aplican');
  assert.match(el.innerHTML, /sched-daybar/);
});

test('revisar horario compacto: la barra del dia muestra cada bloque con su tipo y las horas de inicio y fin', () => {
  const full = { start: '07:00', end: '15:00', blocks: [
    { type: 'work', start: '07:00', dur: 130 }, { type: 'break', start: '09:10', dur: 20 }, { type: 'work', start: '09:30', dur: 120 },
    { type: 'lunch', start: '11:30', dur: 30 }, { type: 'work', start: '12:00', dur: 180 }] };
  const el = run({ config: full, keys: ['mon'], order: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], days: [{ label: 'Lunes', before: full }], scope: '' });
  assert.equal((el.innerHTML.match(/class="sched-bar-seg"/g) || []).length, 5);
  assert.match(el.innerHTML, /data-bar-type="break"/);
  assert.match(el.innerHTML, /data-bar-type="lunch"/);
  assert.doesNotMatch(el.innerHTML, /rv-bar|rv-ticks|rv-legend/, 'la barra proporcional con horas y leyenda ya no existe');
  assert.doesNotMatch(el.innerHTML, /rv-dense/, 'con 5 bloques se ve completa');
  assert.doesNotMatch(el.innerHTML, /Ver por día/, 'con un solo dia no hace falta la fila Ver por día');
  assert.match(el.innerHTML, /Ver bloques/);
});

test('revisar horario compacto: si cambia muestra Antes y Después en rv-diff', () => {
  const after = { ...cfg, start: '07:00', end: '15:00' };
  const el = run({ config: after, keys: ['mon', 'tue', 'wed'], order: ['mon', 'tue', 'wed'], days, scope: '' });
  assert.match(el.innerHTML, /rv-diff/);
  assert.doesNotMatch(el.innerHTML, /rv-same/);
  assert.match(el.innerHTML, /Ver por día/);
});

test('revisar horario compacto: el CSS cuida solo este pop up y no usa colores fijos', () => {
  const a = css.indexOf('/* revisar horario */'), b = css.indexOf('/* fin revisar horario */');
  assert.ok(a > 0 && b > a);
  const block = css.slice(a, b);
  assert.match(block, /:has\(\.sched-review\) \.modal-actions/);
  assert.equal(/:\s*#[0-9a-fA-F]{3,8}/.test(block), false);
});

test('revisar horario compacto: con 8 o mas bloques la barra se vuelve compacta y los huecos no dibujan tramos', () => {
  const blocks = Array.from({ length: 8 }, (_, i) => ({ type: i % 2 ? 'break' : 'work', start: `${String(7 + i).padStart(2, '0')}:00`, dur: i % 2 ? 15 : 45 }));
  const many = { start: '07:00', end: '15:00', blocks };
  const el = run({ config: many, keys: ['mon'], order: ['mon'], days: [{ label: 'Lunes', before: many }], scope: '' });
  assert.match(el.innerHTML, /sched-daybar rv-dense/);
  assert.equal((el.innerHTML.match(/class="sched-bar-seg"/g) || []).length, 8, 'los huecos entre bloques no son tramos');
});

const tight = (() => {
  const a = css.indexOf('/* revisar horario compacto */'), b = css.indexOf('/* fin revisar horario compacto */');
  assert.ok(a > 0 && b > a, 'existe el bloque compacto');
  return css.slice(a, b);
})();

test('revisar horario una tarjeta: une días, barra y Ver bloques, sin degradados ni colores fijos y solo en esta ventana', () => {
  assert.equal(/:\s*#[0-9a-fA-F]{3,8}/.test(tight), false, 'sin colores fijos');
  assert.doesNotMatch(tight, /gradient/);
  assert.match(tight, /\.rv-hero \+ \.rv-hero/);
  assert.match(tight, /\.rv-hero \+ \.rv-rows/);
  assert.match(tight, /\.rv-hero:has\(\+ \.rv-hero,\+ \.rv-rows\)/);
  const rules = tight.replace(/\/\*[^]*?\*\//g, '').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('@media') && l !== '}');
  rules.forEach(line => assert.match(line, /^html:root #confirmModal/, `solo toca esta ventana: ${line.slice(0, 60)}`));
  rules.forEach(line => assert.match(line, /sched-review/, `siempre dentro de .sched-review: ${line.slice(0, 60)}`));
});

test('revisar horario una tarjeta: la barra baja a 50 px solo en esta ventana y Horario conserva 60 px', () => {
  assert.match(tight, /#confirmModal \.sched-review \.sched-daybar\{height:50px/);
  const horario = css.slice(css.indexOf('/* horario barra una fila */'), css.indexOf('/* fin horario barra una fila */'));
  assert.match(horario, /#scheduleConfigAccordion \.sched-daybar, #confirmModal \.sched-review \.sched-daybar \{ height: 60px/);
});

test('revisar horario una tarjeta: Antes y Después van en una fila y se apilan bajo 491 px', () => {
  assert.match(tight, /\.rv-diff-row\{display:flex;align-items:flex-end/);
  assert.match(tight, /@media \(max-width:490px\)\{[^]*?\.rv-diff-row\{display:grid/);
});
