import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { configureScheduleContext, renderHomeBlocksFold } from '../js/schedule.js';
import { translateText } from '../js/i18n.js';

const html = readFileSync(new URL('../app.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../css/app-shell.css', import.meta.url), 'utf8');
const bloque = css.slice(css.indexOf('/* meta diaria una linea */'), css.indexOf('/* fin meta diaria una linea */'));

test('meta diaria una linea: la tarjeta ya no se pliega y conserva todos sus datos', () => {
  const i = html.indexOf('id="classicDailyGoalCard"');
  assert.ok(i > 0);
  assert.match(html.slice(html.lastIndexOf('<', i), i), /^<div /);
  const fold = html.indexOf('id="homeBlocksFold"', i);
  const fin = html.indexOf('id="financePreviewBox"', i);
  assert.ok(fold > i && fold < fin, 'la franja de bloques va justo bajo la meta y antes de Pendientes');
  const trozo = html.slice(i, fold);
  for (const id of ['goalDailyLabel', 'goalAmountBadge', 'goalAmountConvertedText', 'goalMinBadge', 'earningsBar', 'remainingText']) {
    assert.ok(trozo.includes(`id="${id}"`), `falta ${id}`);
  }
  assert.ok(!trozo.includes('<summary'));
  const franja = html.slice(html.lastIndexOf('<', fold), fin);
  assert.match(franja, /<details class="fin-preview gh-fold" id="homeBlocksFold" style="display:none;" open>/);
  assert.ok(franja.includes('<summary') && franja.includes('id="homeBlocksTitle"') && franja.includes('id="homeDayBar"'));
});

test('meta diaria una linea: CSS en una fila con la barra debajo y sin colores fijos', () => {
  assert.ok(bloque.length > 50);
  assert.match(bloque, /flex-wrap:\s*wrap/);
  assert.match(bloque, /flex:\s*0 0 100%/);
  assert.doesNotMatch(bloque, /#[0-9a-fA-F]{3,8}\b/);
});

test('meta diaria una linea: en celular achica el texto para que quepa en una linea', () => {
  const bloque = css.slice(css.indexOf('/* meta diaria una linea */'), css.indexOf('/* fin meta diaria una linea */'));
  const m = bloque.match(/@media \(max-width: 760px\) \{([\s\S]*?)\n\}\n/);
  assert.ok(m, 'falta la regla para celular dentro del bloque');
  assert.match(m[1], /#classicDailyGoalCard \.gp-label \{ font-size: 8\.5px/);
  assert.match(m[1], /white-space: nowrap/);
  assert.doesNotMatch(bloque, /#[0-9a-fA-F]{3,8}\b/);
});

test('meta diaria una linea: la franja de bloques usa los bloques del dia y se esconde si no hay', t => {
  const prior = globalThis.document, els = new Map();
  globalThis.document = { getElementById: id => { if (!els.has(id)) els.set(id, { textContent: '', innerHTML: '', dataset: {}, style: {} }); return els.get(id); } };
  t.after(() => { if (prior === undefined) delete globalThis.document; else globalThis.document = prior; });
  configureScheduleContext({ iconHtml: name => `<i>${name}</i>` });
  const slots = [{ type: 'Work', startMin: 420, endMin: 550 }, { type: 'Break', startMin: 550, endMin: 570 }, { type: 'Lunch', startMin: 785, endMin: 835 }];
  renderHomeBlocksFold({ slots, isToday: true });
  const fold = els.get('homeBlocksFold');
  assert.equal(fold.style.display, '');
  assert.equal(els.get('homeBlocksTitle').textContent, translateText('Bloques de hoy'));
  assert.equal(els.get('homeDayBar')?.innerHTML || '', '', 'ya no pinta cajitas');
  renderHomeBlocksFold({ slots, isToday: false });
  assert.equal(els.get('homeBlocksTitle').textContent, translateText('Bloques del día'));
  renderHomeBlocksFold({ slots: [], isToday: true });
  assert.equal(fold.style.display, 'none');
  const toggles = [];
  fold.parentElement = { classList: { toggle: (name, on) => toggles.push([name, on]) } };
  renderHomeBlocksFold({ slots, isToday: true });
  renderHomeBlocksFold({ slots: [], isToday: true });
  assert.deepEqual(toggles, [['has-blocks-fold', true], ['has-blocks-fold', false]]);
  const main = readFileSync(new URL('../js/app-main.js', import.meta.url), 'utf8');
  assert.match(main, /const freeByScheduleOnly = !!\(dayCfg && dayCfg\.off\) && getDayNote\(dayKey\)\?\.forcedStatus !== 'work';/);
  assert.match(main, /renderHomeBlocksFold\(\{ slots: \(freelancerBlocksOn \|\| \(freeByScheduleOnly && !noDataDay\)\) \? \[\] : plannedSlots/);
  assert.doesNotMatch(main + css, /homeBlocksBarStyle|data-bar-style/);
  const tarjeta = css.slice(css.indexOf('/* bloques bajo meta */'), css.indexOf('/* fin bloques bajo meta */'));
  assert.match(tarjeta, /#homeBlocksFold > summary \{ position: absolute; top: -8px/);
  assert.doesNotMatch(tarjeta, /#homeBlocksFold:not\(\[open\]\)/);
  assert.doesNotMatch(tarjeta, /#homeBlocksFold \.gh-fold-chevron/);
  assert.match(tarjeta, /has-blocks-fold > #classicDailyGoalCard \{ margin-top: 0/);
  const titulo = () => els.get('homeBlocksTitle').textContent;
  renderHomeBlocksFold({ slots, isToday: true, noData: true });
  assert.equal(titulo(), translateText('Bloques de hoy · sin datos: día libre'));
  renderHomeBlocksFold({ slots, isToday: false, noData: true });
  assert.equal(titulo(), translateText('Bloques del día · sin datos: día libre'));
  renderHomeBlocksFold({ slots, isToday: true });
  assert.equal(titulo(), translateText('Bloques de hoy'));
  assert.match(main, /const noDataDay = dayIsEffectivelyOff\(dayKey\);/);
  assert.match(main, /const plannedSlots = \(noDataDay && !effectiveSlots\.length && dayCfg\) \? buildPlannedSlots\(\{ \.\.\.dayCfg, off: false \}\) : effectiveSlots;/);
  assert.match(main, /isToday: dayKey === todayCallDateKey\(\), noData: noDataDay \}\);/);
  assert.match(main, /class="sblk-item\$\{noDataDay \? ' is-nodata' : ''\}"/);
  assert.match(main, /translateText\('Sin datos · Libre'\)/);
  const grises = css.slice(css.indexOf('/* bloques sin datos */'));
  assert.ok(grises.includes('.sblk-item.is-nodata .sblk-card'));
  assert.doesNotMatch(grises, /gradient/);
});

test('meta diaria una linea: «Editar ›» abre Horario y solo se ve con la franja abierta', () => {
  const fold = html.indexOf('id="homeBlocksFold"');
  const resumen = html.slice(html.indexOf('<summary', fold), html.indexOf('</summary>', fold));
  assert.ok(!resumen.includes('data-open-schedule-edit'), 'el enlace no va en el resumen: se ve solo abierta');
  const cuerpo = html.slice(html.indexOf('<div class="gh-fold-body">', fold), html.indexOf('id="homeDayBar"', fold));
  assert.match(cuerpo, /<button class="fin-preview-goto" data-open-schedule-edit type="button" aria-label="Editar bloques del día" title="Editar bloques del día">Editar ›<\/button>/);
  const enlace = css.slice(css.indexOf('#financePreviewBox > .gh-fold-body > .fin-preview-goto'), css.indexOf('/* fin pendientes una linea */'));
  assert.ok(enlace.includes('#homeBlocksFold > .gh-fold-body > .fin-preview-goto {'));
  assert.match(enlace, /html\.theme-light #homeBlocksFold > \.gh-fold-body > \.fin-preview-goto \{ background: var\(--accordion-bg\)/);
  assert.ok(enlace.includes('#homeBlocksFold > .gh-fold-body > .fin-preview-goto::before'));
});

test('meta diaria una linea: rotulo sobre el borde y «Editar ›» abre Ajustes en Dinero', () => {
  const i = html.indexOf('id="classicDailyGoalCard"');
  const fold = html.indexOf('id="homeBlocksFold"', i);
  const tarjeta = html.slice(i, fold);
  assert.ok(!tarjeta.includes('<summary'), 'la tarjeta no se cierra');
  assert.match(tarjeta, /<button class="fin-preview-goto" data-open-goal-edit type="button" aria-label="Editar meta del día" title="Editar meta del día">Editar ›<\/button>/);
  assert.match(bloque, /#classicDailyGoalCard \{[^}]*position: relative/);
  assert.match(bloque, /#classicDailyGoalCard #goalDailyLabel \{ position: absolute; top: -8px; left: 14px;/);
  assert.match(bloque, /html\.theme-light #classicDailyGoalCard #goalDailyLabel \{ background: var\(--accordion-bg\)/);
  const enlace = css.slice(css.indexOf('#classicDailyGoalCard > .fin-preview-goto,'), css.indexOf('/* fin pendientes una linea */'));
  assert.ok(enlace.includes('#classicDailyGoalCard > .fin-preview-goto,\n#financePreviewBox > .gh-fold-body > .fin-preview-goto,\n#homeBlocksFold > .gh-fold-body > .fin-preview-goto { position: absolute; top: -8px; right: 14px;'));
  assert.match(enlace, /html\.theme-light #classicDailyGoalCard > \.fin-preview-goto,/);
  assert.ok(enlace.includes('#classicDailyGoalCard > .fin-preview-goto::before'));
  const main = readFileSync(new URL('../js/app-main.js', import.meta.url), 'utf8');
  assert.match(main, /closest\('\[data-open-goal-edit\]'\)[\s\S]{0,160}openSettingsModal\(\);\s*setSettingsTab\('dinero'\);/);
});

test('meta diaria una linea: la franja de bloques va siempre abierta y sin flecha', () => {
  const fold = html.indexOf('id="homeBlocksFold"');
  const franja = html.slice(html.lastIndexOf('<', fold), html.indexOf('id="financePreviewBox"', fold));
  assert.ok(!franja.includes('gh-fold-chevron'), 'la franja ya no trae flecha');
  assert.match(franja, /<summary class="fin-preview-sum" tabindex="-1">/);
  const main = readFileSync(new URL('../js/app-main.js', import.meta.url), 'utf8');
  const desde = main.indexOf('    const ALWAYS_OPEN_FOLDS');
  const hasta = main.indexOf('\n    }\n', main.indexOf('function wireAccordionPersistence()')) + 7;
  assert.ok(desde > 0 && hasta > desde);
  const mk = id => {
    const clicks = [];
    const summary = { addEventListener: (n, fn) => clicks.push([n, fn]) };
    return { id, open: true, clicks, toggles: [], summary,
      querySelector: sel => (sel === ':scope > summary' ? summary : null),
      addEventListener(n, fn) { this.toggles.push([n, fn]); } };
  };
  const bloques = mk('homeBlocksFold'), finanzas = mk('financePreviewBox');
  const ctx = { settings: { accordionState: { homeBlocksFold: false, financePreviewBox: false } }, saves: 0,
    document: { querySelectorAll: () => [bloques, finanzas] } };
  ctx.saveSettingsOnly = () => { ctx.saves += 1; };
  vm.createContext(ctx);
  vm.runInContext(main.slice(desde, hasta) + '\napplyAccordionState(); wireAccordionPersistence();', ctx);
  assert.equal(bloques.open, true, 'lo guardado como cerrado ya no la cierra');
  assert.equal(finanzas.open, false, '«Ver Finanzas» sigue usando lo guardado');
  assert.equal(bloques.toggles.length, 0, 'la franja no guarda su estado');
  assert.equal(finanzas.toggles.length, 1);
  assert.equal(bloques.clicks.length, 1);
  let frenado = false;
  bloques.clicks[0][1]({ preventDefault: () => { frenado = true; } });
  assert.equal(frenado, true, 'tocar el título no la cierra');
  assert.equal(ctx.saves, 0);
});


test('meta diaria una linea: la barra se llena al abrir y el brillo solo mueve transform', () => {
  assert.match(css, /#classicDailyGoalCard #earningsBar\{[^}]*transform-origin:left;animation:sbd-fill /);
  assert.match(css, /#classicDailyGoalCard #earningsBar::after\{[^}]*animation:sbd-shine [^}]*infinite/);
  assert.match(css, /@keyframes sbd-fill\{from\{transform:scaleX\(0\)\}\}/);
  assert.match(css, /@keyframes sbd-shine\{to\{transform:translateX\(100%\)\}\}/);
  assert.match(css, /reduce\)\{#classicDailyGoalCard #earningsBar,#classicDailyGoalCard #earningsBar::after\{animation:none\}\}/);
});
