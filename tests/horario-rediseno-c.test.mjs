import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../app.html', import.meta.url), 'utf8');
const main = fs.readFileSync(new URL('../js/app-main.js', import.meta.url), 'utf8');
const css = fs.readFileSync(new URL('../css/app-shell.css', import.meta.url), 'utf8');
const footer = html.slice(html.indexOf('class="modal-actions mc-action-row sched-footer"'), html.indexOf('<!-- /scheduleConfigAccordion -->'));

test('Horario C: el pie tiene tres botones sueltos: Guardar día, Copiar a Lunes a Viernes y Copiar a Sábado y Domingo', () => {
  const ids = ['saveShiftWindowBtn', 'copyDayToAllBtn', 'copyWeekendBtn'].map(id => footer.indexOf(`id="${id}"`));
  assert.ok(ids.every(i => i > 0));
  assert.deepEqual([...ids].sort((a, b) => a - b), ids, 'van en ese orden');
  assert.match(footer, /id="copyDayToAllBtn"[^>]*title="Copiar este horario a Lunes a Viernes"/);
  assert.match(footer, /id="copyWeekendBtn"[^>]*title="Copiar este horario a Sábado y Domingo"/);
  assert.ok(!footer.includes('schedCopyMenu') && !footer.includes('aria-haspopup') && !/\shidden[\s>]/.test(footer), 'ya no hay menú desplegable');
  assert.ok(!footer.includes('Lunes-Viernes') && !footer.includes('Sábado-Domingo'));
});

test('Horario C: los dos botones de copiar siguen conectados y ya no queda el código del menú', () => {
  assert.match(main, /getElementById\('copyDayToAllBtn'\)\.addEventListener\('click', copyDayToAll\)/);
  assert.match(main, /getElementById\('copyWeekendBtn'\)\.addEventListener\('click', copyDayToWeekend\)/);
  assert.ok(!main.includes('schedCopyMenu') && !main.includes('setCopyMenu'));
});

test('Horario C: estilos en su bloque, Guardar día ocupa el espacio y en celular los tres botones van en una sola línea', () => {
  const block = css.slice(css.indexOf('/* horario rediseño C */'), css.indexOf('/* fin horario rediseño C */'));
  assert.ok(block.length > 100);
  assert.match(block, /#saveShiftWindowBtn \{ flex: 1 1 0;/);
  assert.match(block, /\.sched-copy-btn \{ flex: 0 0 auto;/);
  assert.match(block, /\.sched-footer \{ gap: 6px; flex-wrap: nowrap; \}/);
  assert.match(block, /#saveShiftWindowBtn \{ flex: 1\.1 1 0;/);
  assert.doesNotMatch(block, /flex: 1 1 100%/);
  assert.match(block, /\.sched-copy-label \{ display: none; \}/);
  assert.doesNotMatch(block, /sched-copy-menu/);
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b/);
});
