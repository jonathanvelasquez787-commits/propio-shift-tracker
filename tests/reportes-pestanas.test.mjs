import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../app.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../css/app-shell.css', import.meta.url), 'utf8');
const js = readFileSync(new URL('../js/reports.js', import.meta.url), 'utf8');
const pagina = html.slice(html.indexOf('id="pageReports"'), html.indexOf('<!-- /pageReports -->'));
const panel = k => {
  const a = pagina.indexOf(`id="rptPanel${k}"`);
  const b = pagina.indexOf(`<!-- /rptPanel${k} -->`);
  return pagina.slice(a, b);
};

test('reportes pestanas: hay 4 pestañas Hoy, Ciclo, Semana y Detalle con sus paneles', () => {
  for (const k of ['hoy', 'ciclo', 'semana', 'detalle']) {
    assert.match(pagina, new RegExp(`data-rpt-tab-btn="${k}"`));
    assert.match(pagina, new RegExp(`data-rpt-tab="${k}"`));
  }
  assert.match(pagina, /id="rptTabs"[^>]*role="tablist"/);
  assert.equal((pagina.match(/role="tab"/g) || []).length, 4);
});

test('reportes pestanas: cada sección vive en su panel y no se perdió ningún id', () => {
  const dentro = {
    Hoy: ['rptGoalsGrid', 'rptGoalsStatus', 'rptGoalsComparison', 'rptChartSvg', 'rptSecChart'],
    Ciclo: ['rptCycleGrid', 'earningsDetailsSection', 'earningsDayBreakdown', 'earningsCycleBreakdown'],
    Semana: ['weekSummaryAccordion', 'weekSummaryWrap', 'weekPrevBtn', 'rptMonthlyDetails', 'rptMonthlyChartSvg'],
    Detalle: ['rptAdherenceHistory', 'workDayReviewDetails', 'rptHoursDetails', 'rptHourBars', 'rptQualityDetails', 'rptTriGrid', 'rptTrendRow', 'dayStatsGrid', 'statsAccordion'],
  };
  for (const [k, ids] of Object.entries(dentro)) {
    const p = panel(k);
    assert.ok(p.length > 50, `falta el panel ${k}`);
    for (const id of ids) assert.ok(p.includes(`id="${id}"`), `${id} debe estar en el panel ${k}`);
  }
  assert.ok(pagina.includes('id="rptDashboard"'));
  assert.ok(pagina.includes('id="rptDatePill"'));
});

test('reportes pestanas: solo Hoy se ve al inicio y la pestaña elegida se recuerda', () => {
  assert.doesNotMatch(panel('Hoy').slice(0, 200), /hidden/);
  for (const k of ['Ciclo', 'Semana', 'Detalle']) assert.match(panel(k).slice(0, 220), /role="tabpanel"[^>]*hidden/);
  assert.match(js, /settings\.reportsTab/);
  assert.match(js, /saveSettingsOnly\(\)/);
  assert.match(readFileSync(new URL('../js/app-main.js', import.meta.url), 'utf8'), /reportsTab: 'hoy'/);
  assert.match(js, /wireReportsTabs[\s\S]*applyReportsTab\(\);\n\}/);
});

test('reportes pestanas: estilo del botón-grupo con variables del tema y celular a todo el ancho', () => {
  const b = css.slice(css.indexOf('/* reportes pestanas */'), css.indexOf('/* fin reportes pestanas */'));
  assert.ok(b.length > 100);
  assert.match(b, /border-radius:\s*12px/);
  assert.match(b, /var\(--line-2\)/);
  assert.match(b, /rgba\(var\(--blue-rgb\), \.32\)/);
  assert.match(b, /@media \(max-width: 760px\)[\s\S]*flex:\s*1 1 0/);
  assert.doesNotMatch(b, /#[0-9a-fA-F]{3,8}\b/);
});

test('reportes hoy: la pestaña Hoy tiene 4 tarjetas, gráfica con Tu ciclo y 3 enlaces', () => {
  const hoy = panel('Hoy');
  for (const id of ['rptKpis', 'rptDashboard', 'rptChartSvg', 'rptChartDots', 'rptChartXAxis', 'rptChartYAxis', 'rptCycleSide', 'rptMoreLinks']) {
    assert.ok(hoy.includes(`id="${id}"`), `${id} debe estar en la pestaña Hoy`);
  }
  assert.equal((hoy.match(/data-rpt-go="/g) || []).length, 3);
  assert.match(hoy, /data-rpt-go="semana" data-rpt-open="weekSummaryAccordion"/);
  assert.match(hoy, /data-rpt-open="rptHoursDetails"/);
  assert.match(hoy, /data-rpt-open="rptQualityDetails"/);
  for (const id of ['rptGoalsGrid', 'rptGoalsStatus', 'rptGoalsComparison', 'rptSecGoals']) assert.ok(hoy.includes(`id="${id}"`), `${id} se conserva`);
  assert.match(hoy, /id="rptGoalsLegacy" hidden/);
});

test('reportes hoy: las tarjetas y Tu ciclo usan los mismos datos que ya calcula la app', () => {
  for (const nombre of ['effectiveDailyGoal(dayKey)', 'reportsCycleBreakdown()', 'reportsCycleProjection()', 'cycleGoalPace()', 'computeComplianceStreak()']) {
    assert.ok(js.includes(nombre), `debe reutilizar ${nombre}`);
  }
  for (const texto of ['Ganancias de hoy', 'Ganado del ciclo']) assert.ok(js.includes(`translateText('${texto}')`));
  assert.match(js, /id="rptProjectionHow"/);
  assert.match(js, /data-rpt-go="ciclo" data-rpt-open="rptProjectionHow"/);
});

test('reportes hoy: estilo con variables del tema, 4 columnas en compu y 2x2 en celular', () => {
  const b = css.slice(css.indexOf('/* reportes hoy */'), css.indexOf('/* fin reportes hoy */'));
  assert.ok(b.length > 500);
  assert.match(b, /\.rpt-kpis \{ display: grid; grid-template-columns: repeat\(4, minmax\(0, 1fr\)\)/);
  assert.match(b, /minmax\(0, 1\.75fr\) minmax\(0, 1fr\)/);
  assert.match(b, /color-mix\(in srgb, var\(--c\) 16%/);
  assert.match(b, /@media \(max-width: 760px\)[\s\S]*\.rpt-kpis \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  assert.doesNotMatch(b, /#[0-9a-fA-F]{3,8}\b/);
});

test('reportes pulido: Detalle sin hueco extra y el ritmo por día del Ciclo en una línea', () => {
  const b = css.slice(css.indexOf('/* reportes pulido */'), css.indexOf('/* fin reportes pulido */'));
  assert.ok(b.length > 200);
  assert.match(b, /#rptPanelDetalle #rptGoalsDetails \{ margin: 0; \}/);
  assert.match(b, /#rptPanelCiclo \.polished-pace \.polished-amount \{ display: inline; \}/);
  assert.match(b, /\.fin-row-converted-inline \{ display: inline !important;/);
  assert.doesNotMatch(b, /#[0-9a-fA-F]{3,8}\b/);
});

test('reportes compacto: Hoy usa el estilo chico de Mi avance en pantalla angosta y la gráfica sin degradado', () => {
  const b = css.slice(css.indexOf('/* reportes compacto */'), css.indexOf('/* fin reportes compacto */'));
  assert.ok(b.length > 1500);
  assert.match(b, /^\/\* reportes compacto \*\/\n@media \(max-width:760px\)\{/);
  assert.match(b, /#pageReports \.rpt-header-icon\{width:34px;height:34px;[^}]*background:var\(--rpt-blue\)\}/);
  assert.match(b, /#pageReports \.rpt-sub\{display:none\}/);
  assert.match(b, /#pageReports \.rpt-kpi-body\{display:contents\}/);
  assert.match(b, /#pageReports \.rpt-more-link\{[^}]*min-height:28px/);
  assert.doesNotMatch(b, /gradient/);
  assert.doesNotMatch(b, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(js, /rptChartFill|linearGradient/);
  assert.match(js, /fill="var\(--rpt-blue\)" fill-opacity="\.12"/);
  assert.doesNotMatch(js, /translateText\('min hoy'\)/);
  assert.match(js, /const earnFoot = statusText \? '' : legacy\(2, '\.gh-goal-foot'\);/);
  assert.match(js, /const earnHelp = earnFoot \? \[\[earnHead, earnFoot\]\.join\(' · '\), legacy\(2, '\.rpt-goal-delta'\)\] : withDelta\(\[earnHead\], 2\);/);
  assert.match(js, /<div class="rpt-kpi-help">\$\{helpHtml\(help\)\}<\/div>/);
});

test('reportes compacto 2: Ciclo, Semana y Detalle usan tarjetas chicas en pantalla angosta y el titulo sin emoji', () => {
  const a = css.indexOf('/* reportes compacto 2 */');
  const b = css.slice(a, css.indexOf('/* fin reportes compacto 2 */'));
  assert.ok(a > css.indexOf('/* fin reportes compacto */'));
  assert.ok(b.length > 6000);
  assert.match(b, /^\/\* reportes compacto 2 \*\/\n@media \(max-width:760px\)\{/);
  assert.match(b, /#earningsDetailsSection,#rptMonthlyDetails,#rptAdherenceHistory,#workDayReviewDetails,#rptHoursDetails,#rptQualityDetails\)\{border:1px solid var\(--card-line\);border-radius:12px;background:var\(--panel-navy\)/);
  assert.match(b, /#pageReports :is\(#weekSummaryAccordion,#statsAccordion\)>summary\{padding:8px 12px/);
  assert.match(b, /#rptCycleGrid>\.polished-forecast\{[^}]*grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
  assert.match(b, /#pageReports \.rpt-cycle-layout>#rptCycleGrid\{grid-template-columns:1fr\}/);
  assert.match(b, /#pageReports \.wk-total-metrics\{display:grid;grid-template-columns:repeat\(6,minmax\(0,1fr\)\)/);
  assert.match(b, /@media \(min-width:440px\)\{\s*html:root #pageReports \.wk-row-add-note-title\{display:inline\}/);
  assert.match(b, /#pageReports \.rpt-hour-bar\{background:var\(--rpt-blue\)\}/);
  assert.match(b, /@media \(max-width:439px\)\{\s*html:root #pageReports \.wk-row-right\{display:block\}\s*\}\s*\}\s*$/);
  assert.match(b, /#rptMonthlyChartSvg rect\[rx="6"\]\{fill:#fff;/);
  assert.doesNotMatch(b, /gradient/);
  assert.ok(b.trimEnd().endsWith('}'));
  assert.doesNotMatch(html, /📊/);
  assert.match(html, /<h2>Detalle de llamadas de hoy<\/h2>/);
});

const mainJs = readFileSync(new URL('../js/app-main.js', import.meta.url), 'utf8');
const IDS_ABIERTOS = ['rptProjectionHow', 'earningsDetailsSection', 'earningsDayBreakdown', 'earningsDayBreakdownTotal',
  'earningsCycleBreakdown', 'earningsCycleBreakdownTotal', 'weekSummaryAccordion', 'rptMonthlyDetails', 'rptAdherenceHistory',
  'workDayReviewDetails', 'workDayGoals', 'workDayCauses', 'workDayPauses', 'rptHoursDetails', 'rptQualityDetails', 'statsAccordion'];

test('reportes abiertos: todos los desplegables arrancan abiertos y lo que se cambie queda guardado', () => {
  const desde = mainJs.indexOf('    const ALWAYS_OPEN_FOLDS');
  const hasta = mainJs.indexOf('\n    }\n', mainJs.indexOf('function wireAccordionPersistence()')) + 7;
  assert.ok(desde > 0 && hasta > desde);
  const mk = id => ({ id, open: false, tagName: 'DETAILS', toggles: [], querySelector: () => null,
    addEventListener(n, fn) { this.toggles.push(fn); } });
  const folds = [...IDS_ABIERTOS.map(mk), mk('financePreviewBox')];
  const ctx = { settings: { accordionState: { weekSummaryAccordion: false } }, saves: 0, document: { querySelectorAll: () => folds } };
  ctx.saveSettingsOnly = () => { ctx.saves += 1; };
  vm.createContext(ctx);
  vm.runInContext(mainJs.slice(desde, hasta) + '\napplyAccordionState(); wireAccordionPersistence();', ctx);
  const por = id => folds.find(f => f.id === id);
  for (const id of IDS_ABIERTOS) assert.equal(por(id).open, id !== 'weekSummaryAccordion', id);
  assert.equal(por('financePreviewBox').open, false, 'lo que no es de Reportes no cambia');
  por('statsAccordion').toggles[0]();
  assert.equal(ctx.saves, 0, 'abrirse solo por defecto no guarda nada');
  por('statsAccordion').open = false; por('statsAccordion').toggles[0]();
  assert.equal(ctx.settings.accordionState.statsAccordion, false);
  assert.equal(ctx.saves, 1);
  por('statsAccordion').open = true; por('statsAccordion').toggles[0]();
  assert.equal(ctx.settings.accordionState.statsAccordion, true);
  por('weekSummaryAccordion').open = false; por('weekSummaryAccordion').toggles[0]();
  assert.equal(ctx.saves, 2, 'si ya estaba guardado como cerrado y sigue cerrado no vuelve a guardar');
  por('financePreviewBox').open = true; por('financePreviewBox').toggles[0]();
  assert.equal(ctx.settings.accordionState.financePreviewBox, true);
});

test('reportes abiertos: cada desplegable de la pagina y los que se repintan por dentro tienen su id', () => {
  const enPagina = [...pagina.matchAll(/<details[^>]*\bid="([^"]+)"/g)].map(m => m[1]);
  assert.equal(enPagina.length, 10);
  for (const id of enPagina) assert.ok(IDS_ABIERTOS.includes(id), id);
  assert.match(js, /id="rptProjectionHow"/);
  const review = readFileSync(new URL('../js/shift-work-review.js', import.meta.url), 'utf8');
  for (const id of ['workDayGoals', 'workDayCauses', 'workDayPauses']) assert.equal(review.split(`id="${id}"`).length, 2, id);
  const vista = readFileSync(new URL('../js/detail-views.js', import.meta.url), 'utf8');
  assert.match(vista, /id="\$\{host\}Total"/);
  assert.match(vista, /\(wrap\.innerHTML \|\| ''\)\.replace\(\/ open=""\/g, ''\) !== markup/);
  for (const id of IDS_ABIERTOS) assert.ok(mainJs.includes(`'${id}'`), id);
});

test('reportes abiertos: no se carga el detalle al arrancar y lo repintado vuelve a su estado', () => {
  assert.match(mainJs, /\.filter\(\(\{ panel \}\) => panel\?\.open && currentPage === 'reports'\)/);
  assert.match(mainJs, /workDayReviewDetails'\)\.open && currentPage === 'reports'\) openWorkDayReview\(\); \}\);/);
  assert.match(mainJs, /function wireReportsFolds\(\)/);
  assert.match(mainJs, /new MutationObserver\(records =>/);
  assert.match(mainJs, /addEventListener\('toggle', event => \{\s*const el = event\.target;\s*if \(el instanceof HTMLDetailsElement && REPORTS_OPEN_FOLDS\.has\(el\.id\)\) persistAccordion\(el\);\s*\}, true\)/);
  assert.match(mainJs, /wireAccordionPersistence\(\);\s*wireReportsFolds\(\);/);
});
