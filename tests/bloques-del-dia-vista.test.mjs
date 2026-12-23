import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { blockMinutes, remaining, durationLabel } from '../js/block-day-view.js';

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
  assert.match(read('css/app-shell.css'), /\.sblk-extra \.sblk-bar-row\{display:contents!important\}/);
  assert.match(read('css/app-shell.css'), /@keyframes sbd-ring\{from\{--sbd-used:0%\}\}/);
  assert.match(read('css/app-shell.css'), /animation-delay:var\(--sbd-shine\)/);
  assert.match(read('js/block-day-view.js'), /new ResizeObserver/);
});
