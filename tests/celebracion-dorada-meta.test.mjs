import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { goalCrossed, goalArrived, goalRepeat, isShown, celebrateGoal, markGoalMet } from '../js/goal-celebration.js';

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
  assert.match(block, /@media \(prefers-reduced-motion: reduce\)/);
  assert.doesNotMatch(block, /gradient/);
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(block, /^\.gh-ring\s*\{|^\.earnings-big\s*\{|font-size/m);
});

test('Celebración dorada: corre al cruzar el 100 % con una ganancia nueva, al llegar a un día o ciclo con la meta cumplida y se repite en los pasados', () => {
  assert.equal(goalCrossed('t', 'd1', 17, 11.96, false), false);
  assert.equal(goalCrossed('t', 'd1', 17, 11.96, false), false);
  assert.equal(goalCrossed('t', 'd1', 17, 17.96, true), true);
  assert.equal(goalCrossed('t', 'd1', 17, 18.5, true), false);
  assert.equal(goalCrossed('t', 'd1', 17, 18.5, true), false);
  assert.equal(goalCrossed('t2', 'd1', 17, 20, true), false);
  goalCrossed('t3', 'd1', 17, 5, false);
  assert.equal(goalCrossed('t3', 'd2', 17, 20, true), false);
  goalCrossed('t4', 'd1', 17, 5, false);
  assert.equal(goalCrossed('t4', 'd1', 4, 5, true), false);
  goalCrossed('t5', 'd1', 17, 5, false);
  assert.equal(goalCrossed('t5', 'd1', 17, 5, true), false);
  assert.equal(goalArrived('a1', 'd1', true), false);
  assert.equal(goalArrived('a1', 'd1', true), false);
  assert.equal(goalArrived('a1', 'd2', false), false);
  assert.equal(goalArrived('a1', 'd3', true), true);
  assert.equal(goalArrived('a1', 'd3', true), false);
  assert.equal(goalArrived('a1', 'd1', true), true);
  assert.equal(goalArrived('a2', 'x', true), false);
  assert.equal(goalArrived('a3', 'd1', true, false), false);
  assert.equal(goalArrived('a3', 'd2', true, false), false);
  assert.equal(goalArrived('a3', 'd2', true, false), false);
  assert.equal(goalArrived('a3', 'd2', true, true), true);
  assert.equal(goalArrived('a3', 'd2', true, true), false);
  assert.equal(goalArrived('a4', 'd1', true, true), false);
  assert.equal(goalArrived('a4', 'd2', true, false), false);
  assert.equal(goalArrived('a4', 'd3', true, true), true);
  assert.equal(goalArrived('a4', 'd3', true, true), false);
  assert.equal(goalArrived('a5', 'd1', true, true), false);
  assert.equal(goalArrived('a5', 'd2', true, false), false);
  assert.equal(goalArrived('a5', 'd2', false, true), false);
  assert.equal(goalArrived('a5', 'd2', true, true), false);
  assert.equal(goalRepeat('r1', 'd1', true, true, 1000), false);
  assert.equal(goalRepeat('r1', 'd1', true, true, 6400), false);
  assert.equal(goalRepeat('r1', 'd1', true, true, 6500), true);
  assert.equal(goalRepeat('r1', 'd1', true, true, 11900), false);
  assert.equal(goalRepeat('r1', 'd1', true, true, 12000), true);
  assert.equal(goalRepeat('r1', 'd2', true, true, 20000), false);
  assert.equal(goalRepeat('r1', 'd2', true, true, 25500), true);
  assert.equal(goalRepeat('r1', 'd2', false, true, 40000), false);
  assert.equal(goalRepeat('r1', 'd2', true, true, 90000), false);
  assert.equal(goalRepeat('r1', 'd2', true, false, 97000), false);
  assert.equal(goalRepeat('r1', 'd2', true, true, 98000), false);
  assert.equal(goalRepeat('r1', 'd2', true, true, 103500), true);
  assert.equal(isShown(null), true);
  assert.equal(isShown({}), true);
  assert.equal(isShown({ getClientRects: () => [] }), false);
  assert.equal(isShown({ getClientRects: () => [{}] }), true);
});

test('Celebración dorada: crea 7 chispas y 2 ondas, las quita al terminar, y marca el aro', async () => {
  const s = fakeScene();
  assert.equal(celebrateGoal(s.value, s.ring), true);
  assert.ok(s.value.classList.contains('is-goal-bump'));
  const sparks = s.host.children.find((n) => n.className === 'goal-sparks');
  assert.equal(sparks.children.length, 7);
  assert.equal(s.ring.children.filter((n) => n.className === 'goal-wave').length, 2);
  await new Promise((r) => setTimeout(r, 1800));
  assert.ok(!s.value.classList.contains('is-goal-bump'));
  assert.equal(s.host.children.some((n) => n.className === 'goal-sparks'), false);
  assert.equal(s.ring.children.length, 0);
  assert.equal(celebrateGoal(s.value, s.ring), true);
  await new Promise((r) => setTimeout(r, 1000));
  assert.equal(celebrateGoal(s.value, s.ring), true);
  await new Promise((r) => setTimeout(r, 900));
  assert.ok(s.value.classList.contains('is-goal-bump'));
  await new Promise((r) => setTimeout(r, 900));
  assert.ok(!s.value.classList.contains('is-goal-bump'));
  markGoalMet(s.ring, true);
  assert.ok(s.ring.classList.contains('is-goal-met'));
  markGoalMet(s.ring, false);
  assert.ok(!s.ring.classList.contains('is-goal-met'));
  assert.doesNotThrow(() => { markGoalMet(null, true); markGoalMet({}, true); });
  assert.equal(celebrateGoal({}, {}), false);
  globalThis.matchMedia = () => ({ matches: true });
  try { assert.equal(celebrateGoal(fakeScene().value, fakeNode()), false); } finally { delete globalThis.matchMedia; }
});

test('Celebración dorada: la app marca el aro, celebra al cruzar hoy o el ciclo actual, al llegar a un día o ciclo con la meta cumplida y se repite en los pasados', () => {
  assert.match(main, /markGoalMet\(earningsGoalRingEl, dayGoalMet\)/);
  assert.match(main, /const dayGoalArrived = goalArrived\('day', dayKey, dayGoalMet, isShown\(earningsValueEl\)\);/);
  assert.match(main, /\(goalCrossed\('day', dayKey, goalUsd, stats\.earnings, dayGoalMet\) && viewingToday\) \|\| dayGoalArrived \|\| dayGoalRepeat\) celebrateGoal\(earningsValueEl, earningsGoalRingEl\)/);
  assert.match(main, /markGoalMet\(cycleGoalRingEl, cycleGoalMet\)/);
  assert.match(main, /const dayGoalRepeat = goalRepeat\('day', dayKey, dayGoalMet && !viewingToday, isShown\(earningsValueEl\)\);/);
  assert.match(main, /const cycleGoalRepeat = goalRepeat\('cycle', cycleViewOffset, cycleGoalMet && cycleViewOffset !== 0, isShown\(cycleEarningsValueEl\)\);/);
  assert.match(main, /const cycleGoalArrived = goalArrived\('cycle', cycleViewOffset, cycleGoalMet, isShown\(cycleEarningsValueEl\)\);/);
  assert.match(main, /\(goalCrossed\('cycle', cycleViewOffset, cycleGoalAmount, cycle\.earnings, cycleGoalMet\) && cycleViewOffset === 0\) \|\| cycleGoalArrived \|\| cycleGoalRepeat\) celebrateGoal\(cycleEarningsValueEl, cycleGoalRingEl\)/);
});
