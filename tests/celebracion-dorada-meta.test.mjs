import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { keepGoalCelebration, markGoalMet } from '../js/goal-celebration.js';

const css = readFileSync(new URL('../css/app-shell.css', import.meta.url), 'utf8');
const main = readFileSync(new URL('../js/app-main.js', import.meta.url), 'utf8');
const a = css.indexOf('/* celebracion dorada al llegar a la meta */');
const b = css.indexOf('/* fin celebracion dorada al llegar a la meta */');

function fakeNode() {
  const classes = new Set();
  const node = {
    children: [], style: { props: {}, setProperty(k, v) { this.props[k] = v; } }, attrs: {}, offsetWidth: 1,
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)), contains: (c) => classes.has(c) },
    setAttribute(k, v) { this.attrs[k] = v; },
    appendChild(n) { this.children.push(n); n.parent = this; return n; },
    remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); },
    querySelectorAll(sel) { return this.children.filter((c) => '.' + c.className === sel); }
  };
  return node;
}
function fakeScene() {
  const doc = { createElement: () => fakeNode() };
  const host = fakeNode(); const value = fakeNode(); const ring = fakeNode();
  value.ownerDocument = doc; value.parentElement = host; host.appendChild(value);
  return { host, value, ring };
}

test('Celebración dorada: aro dorado liso con estrella, chispas y ondas, todo sin degradados y con movimiento reducido', () => {
  assert.ok(a > 0 && b > a);
  const block = css.slice(a, b);
  assert.match(block, /\.gh-ring\.is-goal-met \{ background: var\(--earnings-gold-mid\) !important; \}/);
  assert.match(block, /\.gh-ring\.is-goal-met::after/);
  assert.match(block, /\.goal-sparks i/);
  assert.match(block, /\.gh-ring \.goal-wave/);
  assert.match(block, /@keyframes goalBump/);
  assert.match(block, /animation: goalBump 1\.1s ease-out infinite;/);
  assert.match(block, /animation: goalSpark 1\.4s ease-out var\(--d\) infinite both;/);
  assert.match(block, /animation: goalWave 1\.2s ease-out var\(--d\) infinite both;/);
  assert.match(block, /@media \(prefers-reduced-motion: reduce\)/);
  assert.doesNotMatch(block, /gradient/);
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(block, /^\.gh-ring\s*\{|^\.earnings-big\s*\{|font-size/m);
});

test('Celebración dorada: sigue en bucle mientras la meta esté cumplida y no se reinicia en cada repintado', async () => {
  const s = fakeScene();
  assert.equal(keepGoalCelebration(s.value, s.ring, true), true);
  assert.ok(s.value.classList.contains('is-goal-bump'));
  const sparks = s.host.children.find((n) => n.className === 'goal-sparks');
  assert.equal(sparks.children.length, 7);
  const delays = sparks.children.map((n) => parseInt(n.style.props['--d'], 10));
  assert.equal(new Set(delays).size, 7);
  assert.ok(Math.max(...delays) >= 1000);
  const waves = s.ring.children.filter((n) => n.className === 'goal-wave');
  assert.deepEqual(waves.map((n) => n.style.props['--d']), ['0ms', '600ms']);
  await new Promise((r) => setTimeout(r, 1800));
  for (let i = 0; i < 3; i += 1) assert.equal(keepGoalCelebration(s.value, s.ring, true), true);
  assert.ok(s.value.classList.contains('is-goal-bump'));
  assert.equal(s.host.children.filter((n) => n.className === 'goal-sparks').length, 1);
  assert.equal(s.host.children.find((n) => n.className === 'goal-sparks'), sparks);
  assert.deepEqual(s.ring.children, waves);
  sparks.remove();
  assert.equal(keepGoalCelebration(s.value, s.ring, true), true);
  assert.equal(s.host.children.filter((n) => n.className === 'goal-sparks').length, 1);
  assert.equal(s.ring.children.length, 2);
  assert.doesNotMatch(readFileSync(new URL('../js/goal-celebration.js', import.meta.url), 'utf8'), /setTimeout|setInterval/);
});

test('Celebración dorada: se apaga al dejar de cumplir la meta o con movimiento reducido, y marca el aro', () => {
  const s = fakeScene();
  keepGoalCelebration(s.value, s.ring, true);
  assert.equal(keepGoalCelebration(s.value, s.ring, false), false);
  assert.ok(!s.value.classList.contains('is-goal-bump'));
  assert.equal(s.host.children.some((n) => n.className === 'goal-sparks'), false);
  assert.equal(s.ring.children.length, 0);
  markGoalMet(s.ring, true);
  assert.ok(s.ring.classList.contains('is-goal-met'));
  markGoalMet(s.ring, false);
  assert.ok(!s.ring.classList.contains('is-goal-met'));
  assert.doesNotThrow(() => { markGoalMet(null, true); markGoalMet({}, true); });
  assert.equal(keepGoalCelebration({}, {}, true), false);
  assert.equal(keepGoalCelebration(null, null, true), false);
  globalThis.matchMedia = () => ({ matches: true });
  try {
    const r = fakeScene();
    assert.equal(keepGoalCelebration(r.value, r.ring, true), false);
    assert.equal(r.ring.children.length, 0);
    assert.ok(!r.value.classList.contains('is-goal-bump'));
  } finally { delete globalThis.matchMedia; }
  const t = fakeScene();
  assert.equal(keepGoalCelebration(t.value, t.ring, true), true);
  globalThis.matchMedia = () => ({ matches: true });
  try {
    assert.equal(keepGoalCelebration(t.value, t.ring, true), false);
    assert.equal(t.ring.children.length, 0);
    assert.equal(t.host.children.some((n) => n.className === 'goal-sparks'), false);
  } finally { delete globalThis.matchMedia; }
});

test('Celebración dorada: la app mantiene la celebración en Hoy y en Ciclo mientras la meta esté cumplida', () => {
  assert.match(main, /import \{ markGoalMet, keepGoalCelebration \} from '\.\/goal-celebration\.js';/);
  assert.match(main, /markGoalMet\(earningsGoalRingEl, dayGoalMet\);\n  keepGoalCelebration\(earningsValueEl, earningsGoalRingEl, dayGoalMet\);/);
  assert.match(main, /markGoalMet\(cycleGoalRingEl, cycleGoalMet\);\n  keepGoalCelebration\(cycleEarningsValueEl, cycleGoalRingEl, cycleGoalMet\);/);
  assert.doesNotMatch(main, /goalCrossed|goalArrived|goalRepeat|celebrateGoal/);
});
