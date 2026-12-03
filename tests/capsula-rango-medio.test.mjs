import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../css/app-shell.css', import.meta.url), 'utf8');
const a = css.indexOf('/* capsula rango medio */');
const b = css.indexOf('/* fin capsula rango medio */');
const block = css.slice(a, b);

test('capsula rango medio: de 761 a 1179 px los otros botones conservan su nombre y se achican poco a poco, y la barra no crece', () => {
  assert.ok(a >= 0 && b > a, 'faltan los marcadores del bloque CSS');
  assert.match(block, /@media \(min-width: 761px\) and \(max-width: 1179px\)/);
  assert.match(block, /--cap-gap: 6px/);
  assert.match(block, /flex: 0 1 108px !important/);
  assert.match(block, /> \.action-short \{ display: block !important; \}/);
  assert.match(block, /min-width: 215px/);
  assert.doesNotMatch(block, /display: none !important/);
  assert.match(block, /height: 56px !important/);
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b/);
});

test('capsula rango medio: ningun ancho deja la capsula ni la pildora en fila propia', () => {
  assert.match(css, /\/\* capsula larga \*\/[\s\S]*\.chips > \.hero-shift-actions\[data-live-type="break"\] > \.hbc \{ order: 21;/);
  assert.doesNotMatch(css, /@media \(min-width: 480px\) \{\s*\.chips > \.hero-shift-actions\[data-live-type="break"\] > \.hbc \{ order: 21;/);
  assert.doesNotMatch(css, /max-width: 959px/);
  assert.doesNotMatch(css, /\(min-width: 960px\) and \(max-width: 1179px\)/);
  const stack = css.slice(css.indexOf('/* tarjeta de bloques en inicio */'), css.indexOf('/* fin tarjeta de bloques en inicio */'));
  assert.doesNotMatch(stack, /position: relative; padding-bottom: 64px;/);
  assert.doesNotMatch(stack, /\.hbc \{ position: absolute; left: 10px; right: 10px; bottom: 6px;/);
  const fila = css.slice(css.indexOf('/* tarjeta en curso en una fila */'));
  assert.match(fila, /@media \(max-width: 479px\)[\s\S]*container: hbc-live \/ inline-size; flex: 0 8 112px; min-width: 56px;/);
  assert.match(fila, /@container hbc-live \(max-width: 109px\)[\s\S]*\.hbc-live-n, \.hbc-live \.hbc-live-r2 \{ display: none !important; \}/);
  assert.match(fila, /@media \(max-width: 429px\)[\s\S]*\.hero-shift-sep \{ display: none; \}/);
});

test('capsula rango medio: el hover sube junto tambien desde 761 px', () => {
  const h = css.slice(css.indexOf('/* capsula sube junta */'), css.indexOf('/* fin capsula sube junta */'));
  assert.match(h, /@media \(hover: hover\) and \(pointer: fine\) \{/);
  assert.doesNotMatch(h, /min-width: 480px/);
});

test('capsula rango medio: desde 761 px la pildora de Break y Lunch muestra nombre, cronometro, horario y barra como en celular', () => {
  const c = css.indexOf('/* pildora igual en compu */');
  const d = css.indexOf('/* fin pildora igual en compu */');
  assert.ok(c >= 0 && d > c, 'faltan los marcadores del bloque CSS');
  const blk = css.slice(c, d);
  assert.match(blk, /@media \(min-width: 761px\)/);
  assert.match(blk, /\.hbc-slide > \* \{ visibility: hidden; \}/);
  assert.match(blk, /\.hbc-live \.hbc-live-r2 \{ display: block;/);
  assert.match(blk, /\.hbc-live \.hbc-live-bar \{ position: absolute;/);
  assert.match(blk, /min-width: 172px/);
  assert.doesNotMatch(blk, /#[0-9a-fA-F]{3,8}\b/);
});
