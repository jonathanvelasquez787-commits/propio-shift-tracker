import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { blockMinutes, remaining, durationLabel, shortClock, detailParts } from '../js/block-day-view.js';

test('la franja de bloques calcula duraciones y lo que queda, también cruzando medianoche', () => {
  assert.equal(blockMinutes('06:00 – 08:30'), 150);
  assert.equal(blockMinutes('23:00 – 01:00'), 120);
  assert.equal(remaining('11:20', new Date(2026, 11, 22, 10, 5, 0)), '01:15:00');
  assert.equal(remaining('00:30', new Date(2026, 11, 22, 23, 30, 0)), '01:00:00');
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
  assert.match(css, /@keyframes sbd-ring\{from\{stroke-dashoffset/);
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

test('bloques: un color por clase de bloque, también en los pendientes', () => {
  const css = fs.readFileSync(new URL('../css/app-shell.css', import.meta.url), 'utf8');
  assert.match(css, /#scheduleList\{--sbd-break:#c084fc;--sbd-lunch:#4ade80\}/);
  for (const [accent, color] of [['cyan', 'cyan'], ['warn', 'sbd-break'], ['blue', 'sbd-lunch']])
    assert.match(css, new RegExp(`:not\\(\\.is-nodata\\) \\.sblk-card\\.sbd-card\\[data-accent="${accent}"\\]\\{--sbd-c:var\\(--${color}\\)\\}`));
  assert.doesNotMatch(css, /\.sbd-on\[data-accent/);
});
