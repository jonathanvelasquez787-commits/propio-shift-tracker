import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../app.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../css/app-shell.css', import.meta.url), 'utf8');
const main = readFileSync(new URL('../js/app-main.js', import.meta.url), 'utf8');

test('editar semana: hay un acceso discreto en Inicio (bajo el subtítulo) y otro en el menú', () => {
  assert.equal((html.match(/data-open-week-edit/g) || []).length, 2);
  assert.match(html, /<p id="scheduleSubtitle">[^<]*<\/p>\s*<div class="sched-quick-row"><button type="button" class="week-edit-link" data-open-week-edit>Libre o trabajado/);
  assert.match(html, /data-open-schedule-edit>Cambiar horario/);
  assert.doesNotMatch(html, /home-fl-row|homeFreelancerInput|data-open-freelancer-config/);
  const menu = html.slice(html.indexOf('id="sidebarProgressCard"'), html.indexOf('class="sidebar-footer"'));
  assert.match(menu, /class="week-edit-link sidebar-week-edit" data-open-week-edit/);
});

test('editar semana: al tocarlo abre Reportes > Semana con el resumen abierto sin cerrar la tarjeta', () => {
  const a = main.indexOf("closest('[data-open-week-edit]')");
  assert.ok(a > 0);
  const b = main.slice(a, a + 700);
  assert.match(b, /e\.preventDefault\(\)/);
  assert.match(b, /navigateToPage\('reports'\)/);
  assert.match(b, /setReportsTab\('semana'\)/);
  assert.match(b, /weekSummaryAccordion/);
  assert.match(b, /acc\.open = true/);
  const modal = html.slice(html.indexOf('id="dayNoteModal"'), html.indexOf('id="callEditModal"'));
  assert.match(modal, /id="dayNoteCategoryChips"/);
  for (const v of ['rest', 'holiday', 'sick', 'burnout', 'power_outage', 'internet_outage', 'platform_issues', 'other']) {
    assert.ok(modal.includes('data-daynote-cat="' + v + '"'), v);
  }
  assert.equal((modal.match(/dn-chip is-free/g) || []).length, 3);
  assert.match(main, /DAY_NOTE_FREE_CATEGORIES = \['rest', 'holiday', 'sick'\]/);
  const h = main.slice(main.indexOf("getElementById('dayNoteCategoryChips').addEventListener"), main.indexOf("getElementById('weekSummaryTipDismissBtn')"));
  assert.match(h, /statusSelect\.value === ''\) \{ statusSelect\.value = 'off'; dayNoteAutoOff = true/);
  assert.match(h, /dayNoteAutoOff && statusSelect\.value === 'off'/);
  assert.match(css, /\/\* editar dia categorias \*\//);
});

test('editar semana: estilo discreto con variables del tema', () => {
  const b = css.slice(css.indexOf('/* editar semana acceso */'), css.indexOf('/* fin editar semana acceso */'));
  assert.ok(b.length > 200);
  assert.match(b, /\.week-edit-link \{ background: none; border: 0;/);
  assert.match(b, /color: var\(--cyan\)/);
  assert.doesNotMatch(b, /#[0-9a-fA-F]{3,8}\b/);
});

test('editar semana: la fila Libre o trabajado / Cambiar horario / Freelancer no se parte en dos líneas', () => {
  assert.match(css, /#scheduleAccordion \.sched-quick-row \{ display: flex; flex-wrap: nowrap;/, 'la fila no salta de línea');
  assert.doesNotMatch(css, /#scheduleAccordion \.sched-quick-row \{ display: flex; flex-wrap: wrap/, 'la regla base sigue sin saltar de línea; solo en ventanas de 760 px o menos puede saltar');
  assert.match(css, /@media \(max-width: 340px\) \{\s*#scheduleAccordion \.sched-quick-row/, 'pantallas muy chicas la compactan');
});
