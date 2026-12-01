import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../app.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../css/app-shell.css', import.meta.url), 'utf8');
const main = readFileSync(new URL('../js/app-main.js', import.meta.url), 'utf8');

test('contraer capsula: una sola capsula con dos mitades y el interruptor de siempre conserva su id', () => {
  assert.match(html, /id="blocksCapsule"/);
  assert.match(html, /id="collapseAllBlocksBtn"/);
  assert.match(html, /id="collapseAllBlocksLabel">Contraer</);
  assert.match(html, /id="collapseCompletedBlocksBtn"[^>]*aria-pressed="false"[^>]*aria-label="Contraer bloques al terminar"/);
  assert.match(html, /<span>Auto-contraer<\/span>/);
  assert.doesNotMatch(html, /sblk-collapse-row/);
  const capsule = html.indexOf('id="blocksCapsule"');
  const quick = html.indexOf('class="sched-quick-row"');
  assert.ok(capsule > html.indexOf('data-open-schedule-edit') && capsule > quick && capsule < html.indexOf('id="blocksView"'), 'nace en la misma fila que los enlaces Corregir dias y Cambiar horario');
  assert.doesNotMatch(html, /blocks-footer-row/);
  assert.match(main, /blocksCollapseSaved: null/);
  assert.match(main, /function hydrateBlockChoices\(\)/);
  assert.match(main, /function persistBlockChoices\(\)/);
  assert.match(main, /saved\.day !== getActiveDayKey\(\)/, 'la orden guardada solo vale el mismo dia');
  assert.match(css, /\.chips > \.hero-shift-actions \{\s*display: flex; flex: 0 0 auto; width: fit-content; max-width: 100%; margin-inline: auto;/, 'la capsula de acciones se ajusta a sus botones');
  assert.match(main, /hero\.style\.width = 'max-content'/, 'pegada arriba tambien se ajusta');
});

test('contraer capsula: estilos propios sin colores fijos, 25 px de alto y lugar en la linea de Freelancer', () => {
  const a = css.indexOf('/* contraer capsula */');
  const b = css.indexOf('/* fin contraer capsula */');
  assert.ok(a >= 0 && b > a);
  const block = css.slice(a, b);
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b/);
  assert.match(block, /\.cb-pill \{[^}]*height: 25px/);
  assert.match(block, /\.cb-seg \+ \.cb-seg \{ border-left: 1px solid var\(--line\)/);
  assert.match(block, /#scheduleAccordion \.sched-quick-row \.cb-pill \{ margin-left: 4px/);
  assert.match(block, /is-calls-view \.sched-quick-row \.cb-pill \{ display: none/);
  assert.match(block, /@media \(min-width: 481px\) and \(max-width: 760px\) \{\s*#scheduleAccordion > summary \{ display: grid;/, 'de 481 a 760 px la fila ocupa todo el ancho de la tarjeta');
  assert.match(block, /@media \(max-width: 480px\) \{\s*#scheduleAccordion \.sched-quick-row \.cb-pill \{ margin-left: 0/);
});

test('contraer capsula: el clic dentro del summary no pliega el acordeon y se coloca segun el ancho', () => {
  assert.match(main, /blocksCapsule\.addEventListener\('click', \(e\) => e\.preventDefault\(\)\)/);
  assert.match(main, /collapseAllBlocksBtn\.addEventListener\('click', toggleCollapseAllBlocks\)/);
  assert.doesNotMatch(main, /placeBlocksCapsule|BLOCKS_CAPSULE_WIDE_QUERY/);
});

function loadCapsule() {
  const start = main.indexOf('let blocksCollapsePending = null;');
  const end = main.indexOf('function renderSchedule() {');
  assert.ok(start > 0 && end > start);
  const label = { textContent: '' };
  const classes = new Set();
  const btn = { classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) } };
  const auto = { hidden: false };
  const calls = [];
  const sandbox = {
    document: { getElementById: id => (id === 'collapseAllBlocksBtn' ? btn : id === 'collapseAllBlocksLabel' ? label : id === 'collapseCompletedBlocksBtn' ? auto : null) },
    translateText: t => t,
    renderSchedule: () => calls.push('render'),
    settings: { collapseCompletedBlocks: false },
  };
  vm.createContext(sandbox);
  vm.runInContext(main.slice(start, end) + '\nthis.api = { syncCollapseAllBlocksUI, toggleCollapseAllBlocks, get manual() { return blocksCollapsePending; }, set all(v) { blocksAllCollapsed = v; }, resolveBlockCollapsed, releaseDoneBlockChoices, endPass() { blocksCollapsePending = null; } };', sandbox);
  return { api: sandbox.api, label, classes, calls, auto, settings: sandbox.settings };
}

test('contraer capsula: el boton contrae todo y, con todo contraido, pasa a Expandir', () => {
  const { api, label, classes, calls } = loadCapsule();
  api.toggleCollapseAllBlocks();
  assert.equal(api.manual, 'collapsed');
  api.all = true;
  api.syncCollapseAllBlocksUI();
  assert.equal(label.textContent, 'Expandir');
  assert.ok(classes.has('is-expand'));
  api.toggleCollapseAllBlocks();
  assert.equal(api.manual, 'expanded');
  api.all = false;
  api.syncCollapseAllBlocksUI();
  assert.equal(label.textContent, 'Contraer');
  assert.ok(!classes.has('is-expand'));
  assert.equal(calls.length, 2, 'cada toque vuelve a dibujar los bloques');
  const { api: api2, auto, settings } = loadCapsule();
  api2.all = false; api2.syncCollapseAllBlocksUI();
  assert.equal(auto.hidden, false, 'con Contraer a la vista Al terminar se ve');
  api2.all = true; api2.syncCollapseAllBlocksUI();
  assert.equal(auto.hidden, true, 'con Expandir y apagado se esconde');
  settings.collapseCompletedBlocks = true; api2.syncCollapseAllBlocksUI();
  assert.equal(auto.hidden, false, 'encendido siempre se ve para poder apagarlo');
  assert.match(css, /\.cb-seg\[hidden\] \{ display: none; \}/);
});

test('contraer capsula: la orden manual vale una vez y Al terminar sigue funcionando con la misma regla', () => {
  const { api, settings } = loadCapsule();
  const pass = (rows) => rows.map(([k, done]) => api.resolveBlockCollapsed(k, done));
  settings.collapseCompletedBlocks = true;
  assert.deepEqual(pass([['a', true], ['b', false]]), [true, false], 'Al terminar contrae solo los terminados');
  api.toggleCollapseAllBlocks();
  assert.deepEqual(pass([['a', true], ['b', false]]), [true, true], 'Contraer contrae todos');
  api.endPass();
  api.all = true;
  api.toggleCollapseAllBlocks();
  assert.deepEqual(pass([['a', true], ['b', false]]), [false, false], 'Expandir abre todos aunque Al terminar siga encendido');
  api.endPass();
  assert.deepEqual(pass([['a', true], ['b', false]]), [false, false], 'la orden se queda en esos bloques mientras no terminen');
  assert.deepEqual(pass([['a', true], ['b', true]]), [false, true], 'al terminar un bloque abierto a mano, Al terminar lo contrae y el ya abierto a mano sigue abierto');
  settings.collapseCompletedBlocks = false;
  assert.deepEqual(pass([['a', true], ['b', true], ['c', true]]), [false, false, false], 'sin Al terminar nada se contrae solo');
  settings.collapseCompletedBlocks = true;
  api.releaseDoneBlockChoices();
  assert.deepEqual(pass([['a', true], ['b', true], ['c', true]]), [true, true, true], 'al encender Al terminar se contraen tambien los ya terminados');
});

test('contraer capsula: el interruptor Al terminar sigue guardando el ajuste y suelta el modo manual', () => {
  const at = main.indexOf('function toggleCollapseCompletedBlocks()');
  const piece = main.slice(at, at + 400);
  assert.match(piece, /settings\.collapseCompletedBlocks = !settings\.collapseCompletedBlocks/);
  assert.match(piece, /releaseDoneBlockChoices\(\)/);
  assert.match(piece, /saveSettingsOnly\(\)/);
});
