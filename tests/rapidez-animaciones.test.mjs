import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const cssDir = new URL('../css/', import.meta.url);
const sources = fs.readdirSync(cssDir).filter(name => name.endsWith('.css'))
  .map(name => ({ name, text: fs.readFileSync(new URL(name, cssDir), 'utf8') }));

function keyframes() {
  const found = new Map();
  for (const { name, text } of sources) {
    for (const match of text.matchAll(/@keyframes\s+([\w-]+)\s*\{/g)) {
      let depth = 1, index = match.index + match[0].length;
      while (depth && index < text.length) { depth += (text[index] === '{') - (text[index] === '}'); index++; }
      const body = text.slice(match.index + match[0].length, index - 1);
      found.set(match[1], { file: name, props: new Set([...body.matchAll(/([a-z-]+)\s*:/g)].map(item => item[1])) });
    }
  }
  return found;
}

// Animaciones que se repiten para siempre y que SÍ mueven propiedades de diseño o de pintura.
// Ya estaban así antes de este arreglo y no se midieron: no se tocan aquí.
const PENDIENTES = new Set(['adherence-live-pulse', 'calls-status-pulse', 'calls-status-pulse-light', 'goalBump']);
const BARATAS = new Set(['transform', 'opacity']);

test('el brillo del botón activo se anima con transform y opacidad, no con left', () => {
  const sheen = keyframes().get('action-running-sheen');
  assert.ok(sheen, 'falta action-running-sheen');
  assert.deepEqual([...sheen.props].filter(prop => !BARATAS.has(prop)), []);
  assert.ok(sheen.props.has('transform'));
});

test('ninguna animación infinita nueva mueve propiedades de diseño mientras el turno está activo', () => {
  const all = keyframes(), offenders = new Set();
  for (const { text } of sources) {
    for (const match of text.matchAll(/[:;]\s*([^;{}]*\binfinite\b[^;{}]*);/g)) {
      for (const name of match[1].match(/[A-Za-z][\w-]*/g) || []) {
        const frames = all.get(name);
        if (frames && [...frames.props].some(prop => !BARATAS.has(prop))) offenders.add(name);
      }
    }
  }
  assert.deepEqual([...offenders].filter(name => !PENDIENTES.has(name)), []);
});
