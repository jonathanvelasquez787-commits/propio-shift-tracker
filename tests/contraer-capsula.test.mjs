import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../app.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../css/app-shell.css', import.meta.url), 'utf8');
const main = readFileSync(new URL('../js/app-main.js', import.meta.url), 'utf8');

test('contraer capsula: ya no hay boton Contraer/Expandir y las tarjetas de bloques nunca se contraen', () => {
  assert.doesNotMatch(html, /blocksCapsule|collapseAllBlocks|cb-pill|cb-seg/);
  assert.match(html, /class="sched-quick-row"><button[^>]*data-open-week-edit>[^]*?<\/button><button[^>]*data-open-schedule-edit>[^]*?<\/button><\/div>/, 'la fila queda con sus dos enlaces');
  assert.doesNotMatch(css, /\.cb-pill|\.cb-seg/);
  assert.doesNotMatch(main, /collapseAllBlocks|blocksCapsule|blocksCollapsePending|blocksCollapseChoice|resolveBlockCollapsed|hydrateBlockChoices|persistBlockChoices|isCollapsed|sblk-collapsed-line/);
  assert.match(main, /delete settings\.blocksCollapseSaved/, 'lo que ya estaba guardado de contraer se descarta al cargar');
  assert.doesNotMatch(main, /blocksCollapseSaved: /);
});

test('contraer capsula: la fila de enlaces conserva su lugar de 481 a 760 px', () => {
  const a = css.indexOf('/* fila de enlaces de bloques */');
  const b = css.indexOf('/* fin fila de enlaces de bloques */');
  assert.ok(a >= 0 && b > a);
  const block = css.slice(a, b);
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b/);
  assert.match(block, /@media \(max-width: 760px\) \{\s*#scheduleAccordion \.sched-quick-row \{ flex-wrap: wrap; row-gap: 8px; \}/);
  assert.match(block, /@media \(min-width: 481px\) and \(max-width: 760px\) \{\s*#scheduleAccordion > summary \{ display: grid;/, 'de 481 a 760 px la fila ocupa todo el ancho de la tarjeta');
});
