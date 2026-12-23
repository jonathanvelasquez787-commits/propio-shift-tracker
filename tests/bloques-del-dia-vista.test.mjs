import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { blockMinutes, remaining, durationLabel, shortClock } from '../js/block-day-view.js';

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
