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

// Ninguna animación que se repite para siempre puede mover propiedades de pintura: solo transform y opacity.
// Antes había dos excepciones (calls-status-pulse y calls-status-pulse-light, de la tarjeta de llamadas): era código muerto
// porque #callsStatusCard.live está en display:none !important. Se borraron en 4.2.2 y esta lista ya no tiene excepciones.
// El aviso de adherencia y el rebote de la meta ya se animan solo con transform y opacity (4.1.9).
const BARATAS_TEXTO = name => sources.find(item => item.name === name).text;
function cuerpos(file, selector) {
  return [...BARATAS_TEXTO(file).matchAll(new RegExp(selector.source + '\\s*\\{([^}]*)\\}', 'g'))].map(match => match[1]);
}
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
  assert.deepEqual([...offenders], []);
});

test('el pulso muerto de la tarjeta de llamadas ya no existe en ningún CSS', () => {
  const all = keyframes();
  assert.equal(all.has('calls-status-pulse'), false);
  assert.equal(all.has('calls-status-pulse-light'), false);
  for (const { name, text } of sources) assert.ok(!/calls-status-pulse/.test(text), name + ' todavía menciona calls-status-pulse');
});

test('el anillo del aviso de adherencia es fijo en ::after y solo cambia de opacidad', () => {
  const frames = keyframes().get('adherence-live-pulse');
  assert.ok(frames, 'falta adherence-live-pulse');
  assert.deepEqual([...frames.props].filter(prop => !BARATAS.has(prop)), []);
  assert.ok(frames.props.has('opacity'));
  const propio = cuerpos('app-core.css', /\.slot-status\.live-exception/);
  assert.ok(propio.length >= 1);
  assert.ok(propio.every(body => !/animation/.test(body)), 'el aviso mismo no debe animarse');
  assert.ok(propio.some(body => /position:\s*relative;/.test(body)));
  const anillo = cuerpos('app-core.css', /\.slot-status\.live-exception::after/);
  assert.equal(anillo.length, 1);
  assert.match(anillo[0], /animation:\s*adherence-live-pulse 1\.8s ease-in-out infinite;/);
  assert.match(anillo[0], /box-shadow:\s*0 0 0 2\.5px rgba\(var\(--pink-rgb\), \.175\);/);
  assert.match(anillo[0], /opacity:\s*0;/);
  assert.match(anillo[0], /pointer-events:\s*none;/);
});

test('el rebote de la meta cumplida usa solo transform y el brillo es un filtro fijo que se quita con movimiento reducido', () => {
  const frames = keyframes().get('goalBump');
  assert.ok(frames, 'falta goalBump');
  assert.deepEqual([...frames.props].filter(prop => !BARATAS.has(prop)), []);
  assert.ok(frames.props.has('transform'));
  const rebote = cuerpos('app-shell.css', /#earningsValue\.is-goal-bump,\s*#cycleEarningsValue\.is-goal-bump/).filter(body => body.includes('goalBump'));
  assert.equal(rebote.length, 1);
  assert.match(rebote[0], /filter:\s*drop-shadow\(0 0 7px color-mix\(in srgb, var\(--earnings-gold-top\) 30%, transparent\)\);/);
  assert.match(BARATAS_TEXTO('app-shell.css'), /prefers-reduced-motion: reduce\)\s*\{\s*#earningsValue\.is-goal-bump, #cycleEarningsValue\.is-goal-bump \{ animation: none; filter: none; \}/);
});
