import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CALL_CELEBRATION_MS, callCelebrationTargets, playCallCelebration } from '../js/call-celebration.js';
import { callFeedbackAmount, chooseCallFeedback } from '../js/reinforcement-feedback.js';

const css = readFileSync(new URL('../css/app-shell.css', import.meta.url), 'utf8');
const main = readFileSync(new URL('../js/app-main.js', import.meta.url), 'utf8');
const finance = readFileSync(new URL('../js/finance.js', import.meta.url), 'utf8');
const reinforcement = readFileSync(new URL('../js/reinforcement.js', import.meta.url), 'utf8');
const a = css.indexOf('/* celebracion al colgar */');
const b = css.indexOf('/* fin celebracion al colgar */');

test('Celebración al colgar: el CSS usa solo variables de la app, sin degradados ni colores nuevos, y respeta movimiento reducido', () => {
  assert.ok(a > 0 && b > a);
  const block = css.slice(a, b);
  assert.match(block, /\.call-gain-chip \{/);
  assert.match(block, /\.call-sparks i \{/);
  assert.match(block, /animation: callSpark 1\.1s ease-out var\(--d\) 1 both;/);
  assert.match(block, /\.call-coin \{/);
  assert.match(block, /\.gh-ring\.is-call-pop/);
  assert.match(block, /#financePreviewBox \.fin-preview-row\.is-gain \{/);
  assert.match(block, /outline: 2px solid var\(--earnings-value-color\);/);
  assert.match(block, /@media \(prefers-reduced-motion: reduce\)/);
  assert.doesNotMatch(block, /gradient/);
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(block, /infinite/);
});

test('Celebración al colgar: las filas de Finanzas que recibieron plata salen del último reparto reciente y no de uno viejo', () => {
  const now = Date.parse('2026-12-04T16:40:00Z');
  const fresh = { financeLastDistribution: { at: '2026-12-04T16:39:58Z', items: [
    { id: 'renta', name: 'Renta', amount: 1.2 },
    { id: 'quitada', name: 'Quitada', amount: -3 },
    { id: 'cero', name: 'Cero', amount: 0 },
    { id: 'internet', name: 'Internet', amount: 0.5 },
  ] } };
  assert.deepEqual(callCelebrationTargets(fresh, now), [{ id: 'renta', delta: 1.2 }, { id: 'internet', delta: 0.5 }]);
  const stale = { financeLastDistribution: { at: '2026-12-04T16:30:00Z', items: [{ id: 'renta', amount: 1.2 }] } };
  assert.deepEqual(callCelebrationTargets(stale, now), []);
  assert.deepEqual(callCelebrationTargets({}, now), []);
  assert.deepEqual(callCelebrationTargets({ financeLastDistribution: { at: 'nunca', items: [{ id: 'x', amount: 1 }] } }, now), []);
  const many = { financeLastDistribution: { at: '2026-12-04T16:39:59Z', items: ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, amount: 1 })) } };
  assert.equal(callCelebrationTargets(many, now).length, 3);
});

test('Celebración al colgar: sin pantalla donde mostrarla no hace nada y el aviso de texto queda como siempre', () => {
  assert.equal(playCallCelebration({ dayKey: '12/04/2026', afterUsd: 6.96, gainUsd: 1.2 }), false);
  assert.equal(playCallCelebration({}), false);
  const T = CALL_CELEBRATION_MS;
  assert.ok(T.count <= T.coinStart, 'la moneda sale cuando el monto termina de contar');
  assert.ok(T.chipIn < T.chipOut && T.ringOn < T.ringOff);
});

test('Celebración al colgar: con la celebración a la vista se calla «llamada normal», pero «mejor llamada», «larga» y Higher Rate se siguen avisando', () => {
  const call = { id: 'c1', pay: '1.20', durationMin: 10 };
  const options = { previousCalls: [], bonus: 0, money: (v) => `$${v.toFixed(2)}`, convertedAmountText: (v) => `≈ L ${Math.round(v * 26.7)}` };
  assert.match(chooseCallFeedback(call, options), /\$1\.20/);
  assert.equal(chooseCallFeedback(call, { ...options, omitNormal: true }), '');
  const better = chooseCallFeedback({ ...call, id: 'c2', pay: '2.00' }, { ...options, previousCalls: [call], omitNormal: true });
  assert.match(better, /\$2\.00/);
  const long = chooseCallFeedback({ ...call, durationMin: 45 }, { ...options, omitNormal: true });
  assert.match(long, /45/);
  const higher = chooseCallFeedback(call, { ...options, bonus: () => 0.3, omitNormal: true });
  assert.match(higher, /\$0\.30/);
  assert.match(chooseCallFeedback(call, { ...options, onlyNormal: true }), /\$1\.20/);
  assert.equal(chooseCallFeedback({ ...call, id: 'c3', pay: '2.00' }, { ...options, previousCalls: [call], onlyNormal: true }), '');
  assert.equal(callFeedbackAmount(call, () => 0.3), 1.5);
  assert.equal(callFeedbackAmount(call), 1.2);
  assert.equal(callFeedbackAmount(null), 0);
});

test('Celebración al colgar: reinforcement.js la juega antes del aviso, solo con «Celebrar llamadas» activo, y deja el lector de pantalla enterado', () => {
  assert.match(reinforcement, /import \{ playCallCelebration \} from '\.\/call-celebration\.js';/);
  assert.match(reinforcement, /const celebrated = reinforcementFeedbackEnabled\(\) && !reinforcementFeedbackSilenced\(\) && dayKey === currentGameDayKey\(\)/);
  assert.match(reinforcement, /dayKey, afterUsd: stats\.earnings, gainUsd: callFeedbackAmount\(call, higherRateBonusAmount\),/);
  assert.match(reinforcement, /omitNormal: celebrated/);
  assert.match(reinforcement, /else if \(celebrated\) announceGameStatus\(chooseCallFeedback\(call, feedbackOptions\)\)/);
});

test('Celebración al colgar: si una ventana tapa la animación se corta y vuelve el aviso de texto; con ella a la vista no sale «Llamada guardada»', () => {
  const celebration = readFileSync(new URL('../js/call-celebration.js', import.meta.url), 'utf8');
  const calls = readFileSync(new URL('../js/calls.js', import.meta.url), 'utf8');
  assert.match(celebration, /if \(document\.querySelector\('\.modal-overlay\.open'\)\) \{ cancelForModal\(run\); return; \}/);
  assert.match(celebration, /run\.onCancel\?\.\(\)/);
  assert.match(reinforcement, /onCancel: \(\) => \{ const normal = chooseCallFeedback\(call, \{ \.\.\.feedbackOptions, onlyNormal: true \}\)/);
  assert.match(calls, /const celebrated = onReinforcementCallSaved\(candidate, 'live'\) === true;/);
  assert.match(calls, /if \(!callFeedbackSilenced\(\) && !celebrated\) toast\(ui`Llamada guardada/);
});

test('Celebración al colgar: cada fila de «Ver Finanzas» lleva el id de su registro y la app conecta la celebración con sus textos', () => {
  assert.match(finance, /el\.dataset\.finRowId = String\(list\[index\]\.row\.id\)/);
  assert.match(finance, /export function financePreviewRowView\(rowId, assignedOverride\)/);
  assert.match(finance, /function financePreviewRowHtml\(\{ row, isMeta \}, assignedOverride\)/);
  assert.match(main, /import \{ configureCallCelebration \} from '\.\/call-celebration\.js';/);
  assert.match(main, /configureCallCelebration\(\{/);
  assert.match(main, /financeRowView: financePreviewRowView,/);
  assert.match(main, /canPlayFor: \(dayKey\) => !!dayKey && isViewingToday\(\) && getActiveDayKey\(\) === dayKey,/);
});
