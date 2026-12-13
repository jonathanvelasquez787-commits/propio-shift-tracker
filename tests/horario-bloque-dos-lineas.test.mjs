import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../css/app-shell.css', import.meta.url), 'utf8');
const rules = css.split('\n').filter(l => l.includes('#blocksEditorList .sched-bk-field') || l.includes('#blocksEditorList label.sched-bk-field'));

test('Horario: Desde, Hasta y Meta llevan su etiqueta dentro de la caja (el bloque queda en 2 lineas)', () => {
  const caja = rules.find(l => /\.sched-bk-field \{ position: relative;/.test(l));
  assert.ok(caja, 'falta la regla de la caja');
  assert.match(caja, /height: 46px/);
  assert.match(caja, /border: 1px solid var\(--hb-line\)/);
  assert.match(caja, /background: var\(--panel-2\)/);
  assert.ok(rules.some(l => /\.sched-bk-field > span \{[^}]*text-align: center/.test(l)));
  assert.ok(rules.some(l => /input[^{]*\{[^}]*border: 0; background: transparent/.test(l)));
});

test('Horario: ese cambio no usa colores fijos', () => {
  for (const l of rules) assert.doesNotMatch(l, /#[0-9a-fA-F]{3,8}\b/);
});
