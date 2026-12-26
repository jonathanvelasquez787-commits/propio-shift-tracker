import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { blockMinutes, durationLabel, shortClock, detailParts, dayTimeline, legendOpen, openBlocks, dayMark, stretchMinutes } from '../js/block-day-view.js';

test('la franja de bloques calcula duraciones, también cruzando medianoche', () => {
  assert.equal(blockMinutes('06:00 – 08:30'), 150);
  assert.equal(blockMinutes('23:00 – 01:00'), 120);
  assert.deepEqual([durationLabel(40), durationLabel(150)], ['40 min', '2 h 30']);
});

test('la vista de bloques se carga en la app y el pulso no anima box-shadow', () => {
  const read = file => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  assert.match(read('app.html'), /block-day-view\.js/);
  assert.match(read('scripts/build.mjs'), /'block-day-view'/);
  assert.match(read('css/app-shell.css'), /@keyframes sbd-pulse\{from\{opacity/);
});

test('bloques como la propuesta D: animaciones continuas, detalle al tocar y sin desbordar', () => {
  const read = file => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  const js = read('js/block-day-view.js'), css = read('css/app-shell.css');
  assert.deepEqual([shortClock('00:19:32'), shortClock('02:30:00')], ['19:32', '02:30:00']);
  assert.match(css, /animation-delay:var\(--sbd-shine/);
  assert.match(css, /animation-delay:var\(--sbd-beat/);
  assert.match(js, /new ResizeObserver/);
  // Nada se pierde: el detalle de app-main se pliega.
  assert.match(js, /el\('div', 'sbd-detail', subs, extra\)/);
  // En celular la columna de la tarjeta no puede crecer con el texto.
  assert.match(css, /sbd-card\{[^}]*grid-template-columns:minmax\(0,1fr\)/);
});

test('bloques: cerrada como D con «Adh.», abierta sin barras repetidas y sin «Omitido» con llamadas', () => {
  const read = file => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  const js = read('js/block-day-view.js'), css = read('css/app-shell.css');
  assert.match(js, /const skipped = work && tone === 'bad' && used > 0;/);
  assert.match(js, /`Adh\. /);
  assert.match(css, /\.sbd-detail \.sblk-bar-row,[^{]*\.sblk-diagnostic-track,[^{]*\{display:none!important\}/);
  assert.doesNotMatch(css, /\.sbd-card>\.sblk-diagnostic/);
});

test('bloques: el detalle usa el mismo estilo que la línea de datos sin mover nada', () => {
  const css = fs.readFileSync(new URL('../css/app-shell.css', import.meta.url), 'utf8');
  assert.deepEqual(detailParts('Actividad real: 06:25 AM – 10:25 PM · 1 llamada(s)'),
    ['Actividad real: ', '06:25', ' – ', '22:25', ' · ', '1', ' llamada']);
  assert.deepEqual(detailParts('Adherencia: 86% (129/150 min)'), ['Adherencia: ', '86%', ' (', '129/150 min', ')']);
  assert.match(css, /\.sblk-diagnostic div\{font-size:11px!important;color:var\(--muted\)!important/);
  assert.match(css, /\.sbd-detail \.sblk-sub-line\{line-height:16\.8px!important\}/);
  assert.match(css, /\.sbd-detail b\{color:var\(--text\)!important/);
});

test('«Tu día»: agendado y real, sin título ni cuenta del bloque', () => {
  const blocks = [{ type: 'work', from: '07:00', to: '09:00', minutes: 120 }, { type: 'break', from: '09:00', to: '09:20', minutes: 20 },
    { type: 'lunch', from: '09:20', to: '11:00', minutes: 100 }];
  const at = (h, m) => new Date(2026, 11, 23, h, m);
  const day = ['12/23/2026', [{ startISO: at(7, 0).toISOString(), endISO: at(8, 0).toISOString() }],
    [{ type: 'pause', start: at(8, 0), end: at(8, 12) }], { startedAt: at(8, 36).toISOString() }];
  const view = dayTimeline(blocks, day, at(9, 0));
  assert.deepEqual(view.marks.map(m => m.text), ['07:00', '09:00', '09:20', '11:00']);
  assert.deepEqual(view.real.map(p => [p.kind, Math.round(p.left), Math.round(p.width)]),
    [['break soon', 50, 8], ['lunch soon', 58, 42], ['call', 0, 25], ['call', 40, 10], ['pause', 25, 5]]);
  assert.equal(view.now, 50);
  assert.equal(dayTimeline(blocks, day, new Date(2026, 11, 24, 9, 0)).now, null);
  const read = file => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  assert.doesNotMatch(read('js/block-day-view.js'), /sbd-head|sbd-end|'Tu día'|'Quedan'/);
  assert.doesNotMatch(read('css/app-shell.css'), /\.sbd-(head|end)\b/);
});

test('bloques: un color por clase de bloque, también en los pendientes', () => {
  const css = fs.readFileSync(new URL('../css/app-shell.css', import.meta.url), 'utf8');
  assert.match(css, /#scheduleList\{--sbd-break:[^}]*168,85,247[^}]*--sbd-lunch:[^}]*34,197,94/);
  for (const [accent, color] of [['cyan', 'cyan'], ['warn', 'sbd-break'], ['blue', 'sbd-lunch']])
    assert.ok(css.includes(`:not(.is-nodata) .sblk-card.sbd-card[data-accent="${accent}"]{--sbd-c:var(--${color})}`), accent);
  assert.doesNotMatch(css, /\.sbd-on\[data-accent/);
});

test('bloques: riel a la izquierda con el punto que baja, caja con borde de color e icono sin anillo', () => {
  const read = file => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  const js = read('js/block-day-view.js'), css = read('css/app-shell.css');
  assert.doesNotMatch(css, /\.sblk-rail,[^{]*\{display:none/);
  assert.match(css, /\.sblk-card\.sbd-card\{border-left:4px solid var\(--sbd-rail\)!important\}/);
  assert.doesNotMatch(js + css, /sbd-ring|sbd-arc/);
  assert.match(read('js/app-main.js'), /class="sblk-dot" style="top:\$\{sblkPct\}%"/);
});

test('«Bloques de hoy»: las dos líneas van en el marco de inicio, sin palabras al lado, cajitas ni copia abajo', () => {
  const read = file => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  const js = read('js/block-day-view.js'), css = read('css/app-shell.css');
  assert.match(js, /host = document\.getElementById\('homeDayBar'\)/);
  assert.match(js, /host\.replaceChildren\(strip\)/);
  assert.doesNotMatch(js + css, /sbd-names/);
  assert.doesNotMatch(js, /list\.prepend\(strip\)/);
  assert.doesNotMatch(js + read('app.html'), /sched-daybar" id="homeDayBar"|blockDayStrip'\)\) return/);
  assert.doesNotMatch(css, /#scheduleList \.sbd-(strip|mark|legend|nowline)|#homeBlocksFold[^{\n]*\.sched-bar/);
  assert.match(css, /#homeDayBar \.sbd-mark\{[^}]*font-size:11px/);
});

test('«Bloques de hoy»: la leyenda arranca cerrada, se abre al tocar y se recuerda', () => {
  const saved = new Map(), store = () => ({ setItem: (k, v) => saved.set(k, v), getItem: k => saved.get(k) ?? null });
  assert.equal(legendOpen(store), false);
  assert.equal(legendOpen(store, true), true);
  assert.equal(legendOpen(store), true);
  assert.equal(legendOpen(store, false), false);
  const blocked = () => { throw new Error('sin almacenamiento'); };
  assert.deepEqual([legendOpen(blocked), legendOpen(blocked, true)], [false, true]);
  const css = fs.readFileSync(new URL('../css/app-shell.css', import.meta.url), 'utf8');
  assert.match(css, /#homeDayBar \.sbd-legend\{display:none/);
  assert.match(css, /#homeDayBar\[aria-expanded="true"\] \.sbd-legend\{display:flex\}/);
});

test('bloques: lo que se abre o se cierra se recuerda al volver a entrar', () => {
  const data = new Map(), store = () => ({ getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) });
  assert.deepEqual([...openBlocks(store)], []);
  openBlocks(store, new Set(['Bloque 1', 'Break 1']));
  assert.deepEqual([...openBlocks(store)], ['Bloque 1', 'Break 1']);
  openBlocks(store, new Set(['Break 1']));
  assert.deepEqual([...openBlocks(store)], ['Break 1']);
  const blocked = () => { throw new Error('sin almacenamiento'); };
  assert.deepEqual([...openBlocks(blocked, new Set(['Bloque 2']))], ['Bloque 2']);
  const js = fs.readFileSync(new URL('../js/block-day-view.js', import.meta.url), 'utf8');
  assert.match(js, /const open = openBlocks\(store\)/);
  assert.match(js, /openBlocks\(store, open\);/);
});

test('«Bloques de hoy»: en modo claro la línea de abajo tiene fondo gris, sin borde', () => {
  const css = fs.readFileSync(new URL('../css/app-shell.css', import.meta.url), 'utf8');
  assert.match(css, /html\.theme-light #homeDayBar \.sbd-real,html\.theme-light #homeDayBar \.sbd-strip i\.is-none\{background:#cbd5e1\}/);
});

test('«Bloques de hoy»: lo pasado sin turno anotado se marca «Fuera de turno», sin inventar turnos', () => {
  const blocks = [{ type: 'work', from: '07:00', to: '11:00', minutes: 240 }];
  const at = (h, m = 0) => new Date(2026, 11, 23, h, m);
  const ev = (...times) => times.map(time => ({ type: 'shift', ts: time.toISOString() }));
  const off = (shifts, events) => dayTimeline(blocks, ['12/23/2026', [], [], null, shifts, events], at(10)).real
    .filter(piece => piece.kind === 'off').map(piece => [Math.round(piece.left * 2.4), Math.round(piece.width * 2.4)]);
  // Entrada 7:30, corte 8:00–8:30 y turno vivo: nada hacia adelante.
  assert.deepEqual(off([{ start: at(7, 30), end: at(8) }, { start: at(8, 30), end: at(10), live: true }], ev(at(7, 30), at(8), at(8, 30))), [[0, 30], [60, 30]]);
  assert.deepEqual(off([{ start: at(7), end: at(9) }], ev(at(7), at(9))), [[120, 60]]);
  assert.deepEqual(off([{ start: at(7, 30), end: at(9) }], []), []); // estimado por llamadas
  assert.deepEqual(off([{ start: at(7), end: at(9) }], ev(at(7))), []); // salida sin anotar
  const view = fs.readFileSync(new URL('../js/block-day-view.js', import.meta.url), 'utf8');
  for (const word of ['Fuera de turno', 'Off shift', 'Fora do turno']) assert.ok(view.includes(word));
});

test('«Bloques de hoy»: un día marcado sin turno ni llamadas muestra el motivo en lo ya pasado', () => {
  const blocks = [{ type: 'work', from: '07:00', to: '11:00', minutes: 240 }];
  const at = h => new Date(2026, 11, 23, h);
  const view = (calls, shifts, mark) => dayTimeline(blocks, ['12/23/2026', calls, [], null, shifts, [], mark], at(10));
  const off = data => data.real.filter(piece => piece.kind === 'off').map(piece => [piece.left, piece.width]);
  assert.equal(view([], [], 'Día festivo').idle, 'Día festivo');
  assert.deepEqual(off(view([], [], 'Día festivo')), [[0, 75]]);
  assert.equal(view([], [], '').idle, '');
  assert.equal(view([], [{ start: at(7), end: at(9) }], 'Día festivo').idle, '');
  assert.equal(view([{ startISO: at(8).toISOString(), endISO: at(9).toISOString() }], [], 'Día festivo').idle, '');
  const meta = value => ({ holiday: { label: 'Día festivo' } })[value];
  assert.equal(dayMark({ category: 'holiday', forcedStatus: 'off' }, meta, 'Libre'), 'Día festivo');
  assert.equal(dayMark({ category: '', forcedStatus: 'off' }, meta, 'Libre'), 'Libre');
  assert.equal(dayMark({ category: '', forcedStatus: 'work' }, meta, 'Libre'), '');
  assert.equal(dayMark(null, meta, 'Libre'), '');
});

test('«Bloques de hoy»: al pasar el mouse cada tramo dice cuánto duró', () => {
  const iso = (h, m) => new Date(2026, 11, 23, h, m).toISOString();
  const blocks = [['work', '07:00', '09:00', 120], ['break', '09:00', '09:20', 20], ['work', '09:20', '11:00', 100]]
    .map(([type, from, to, minutes]) => ({ type, from, to, minutes }));
  const calls = [{ startISO: iso(6, 50), endISO: iso(7, 10) }, { startISO: iso(7, 30), endISO: iso(7, 58) }];
  const pauses = [{ type: 'break', start: iso(9, 0), end: iso(9, 20) }];
  const view = dayTimeline(blocks, ['12/23/2026', calls, pauses], new Date(2026, 11, 23, 10, 0));
  const piece = (row, index, kind) => stretchMinutes(view, kind, { row, index });
  assert.deepEqual([piece('plan', 0, 'work'), piece('plan', 1, 'break')], [120, 20]);
  // La llamada que empezó antes de la franja dice lo que duró entera, no el pedazo que se ve.
  assert.deepEqual([piece('real', 0, 'call'), piece('real', 1, 'call'), piece('real', 2, 'break')], [20, 28, 20]);
  // «Sin llamada»: el hueco bajo el mouse, hasta la hora actual.
  const gap = minute => stretchMinutes(view, 'none', { row: 'real', at: minute / 240 * 100 });
  assert.deepEqual([gap(20), gap(100), gap(170), gap(200)], [20, 62, 40, 0]);
  // Un Break que todavía no llega dice lo que dura según el horario.
  const early = dayTimeline(blocks, ['12/23/2026'], new Date(2026, 11, 23, 9, 10));
  assert.equal(stretchMinutes(early, 'break', { row: 'real', index: 0 }), 20);
});

test('«Bloques de hoy»: Break y Lunch dicen nombre y duración debajo de su hora, sin hacer más alta la tarjeta', () => {
  const blocks = [['work', '07:00', '09:00', 120], ['break', '09:00', '09:20', 20], ['lunch', '09:20', '10:10', 50]]
    .map(([type, from, to, minutes]) => ({ type, from, to, minutes }));
  assert.deepEqual(dayTimeline(blocks, ['12/23/2026']).marks.map(m => m.lasts), [undefined, 20, 50, undefined]);
  const read = file => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  // La duración va abajo de la hora y ocupa el aire de arriba: 1 + 21 px, igual que los 8 + 14 de antes.
  const css = read('css/app-shell.css');
  assert.match(css, /\.sbd-mark small\{display:block;text-align:right/);
  assert.match(css, /#homeDayBar \.sbd-strip\{padding-top:1px/);
  assert.match(css, /grid-template-rows:21px 12px 12px/);
  // Nombre y duración; si no entra queda la duración, y si tampoco, solo la hora.
  const js = read('js/block-day-view.js');
  assert.match(js, /timelineView\(view, \{ break: w\[5\], lunch: w\[6\] \}\)/);
  assert.match(js, /label\.firstChild\.hidden = true/);
  assert.match(css, /\.sbd-mark \[hidden\]\{display:none\}/);
});
