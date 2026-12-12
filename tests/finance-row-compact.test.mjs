import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const js = readFileSync(new URL('../js/finance.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../css/app-shell.css', import.meta.url), 'utf8');

test('Finanzas: tarjeta de gasto compacta con una sola barra de monto', () => {
  const start = js.indexOf('<div class="fin-row-bar">');
  assert.ok(start > 0, 'existe la barra unida');
  const bar = js.slice(start, js.indexOf('</div>', js.indexOf('>Aplicar</button>', start)));
  for (const piece of ["financeAmountInputHtml(row, 'reservation')", '${signPillHtml}', 'data-fin-apply=']) {
    assert.ok(bar.includes(piece), `la barra contiene ${piece}`);
  }
  assert.ok(!bar.includes('data-fin-reset'), 'Liberar reserva queda fuera de la barra');
  assert.ok(!bar.includes('data-fin-edit') && !bar.includes('data-fin-delete'), 'Editar y Eliminar quedan fuera de la barra');
  assert.ok(js.includes('data-fin-mark-paid'), 'se conserva Omitir reserva automática');
});

test('Finanzas: en celular la tarjeta de gasto reordena sin cambiar sus botones', () => {
  assert.match(css, /#pageFinance \.fin-row-main,#pageFinance \.fin-row-actions\{display:contents\}/);
  assert.match(css, /#pageFinance \.fin-row-bar\{order:5;flex:0 0 100%;display:flex/);
  assert.match(css, /#pageFinance \.fin-row-sub\{order:2/);
});

test('Finanzas: bloque compacto en celular conserva todas las funciones de cada fila', () => {
  const start = css.indexOf('/* finanzas compacto */');
  const end = css.indexOf('/* fin finanzas compacto */');
  assert.ok(start > 0 && end > start, 'existe el bloque rotulado');
  const block = css.slice(start, end);
  assert.match(block, /@media \(max-width:760px\)\{/, 'solo en pantalla angosta');
  assert.match(block, /\.fin-item-tools\{order:5;display:flex/, 'editar y borrar suben a la línea de la barra');
  assert.match(block, /\.fin-row-bar\{flex:1 1 280px\}/, 'la barra deja lugar a editar y borrar');
  assert.match(block, /\.wk-total-metrics\{display:grid;grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/, 'los tres totales van en una sola tarjeta');
  assert.ok(!/gradient/.test(block), 'sin degradados');
  assert.ok(!/display:none/.test(block), 'el bloque no oculta ninguna pieza');
  for (const piece of ['data-fin-edit=', 'data-fin-delete=', 'data-fin-reset=', 'data-fin-apply=', 'data-fin-mark-paid=', 'data-fin-priority-up=', 'data-fin-priority-down=']) {
    assert.ok(js.includes(piece), `se conserva ${piece}`);
  }
  assert.match(js, /class="fin-ghost-btn fin-ghost-btn-icon" type="button" data-fin-delete=/, 'la papelera usa la misma forma que el lápiz');
});
