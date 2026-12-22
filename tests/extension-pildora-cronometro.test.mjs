import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setAppState, setAppSettings, setAppCalls } from '../js/app-context.js';
import { getPropioBridgePlan } from '../js/bridge-plan.js';
import { validateBridgePlan } from '../js/propio-bridge-rules.js';
import { validateAutomationStatus } from '../js/automation-status.js';
import { acwPillModel } from '../extension/propio-bridge/acw-pill.js';

const at = (day, hh, mm = 0, ss = 0) => new Date(2026, 10, day, hh, mm, ss).getTime(); // 16-nov-2026 es lunes
const iso = ms => new Date(ms).toISOString();
const text = (now, { nextStartAt, ...over }) => acwPillModel({ ...validateAutomationStatus({
  version: 1, reportedAt: iso(now), observedAt: iso(now), recording: true, paused: false, portal: 'authenticated', call: 'idle',
  options: { first: true, spacing: true, break: false, lunch: false, timed: false, minutes: 2 }, ...over,
}, now), nextStartAt }, now)?.text;

test('la píldora cuenta en vivo lo que falta para empezar el turno', () => {
  const now = at(16, 4, 47, 15), over = { reason: 'before-shift', startAt: iso(at(16, 6)) };
  assert.equal(text(now, over), 'Turno empieza 06:00 · faltan 1:12:45');
  assert.equal(text(now + 1000, over), 'Turno empieza 06:00 · faltan 1:12:44');
  assert.equal(text(now, { ...over, options: { first: false, spacing: true, break: false, lunch: false, timed: false, minutes: 2 } }),
    'Esperando inicio de turno · faltan 1:12:45');
});

test('turno terminado: la píldora dice cuándo es el próximo y cuánto falta', () => {
  const ended = next => ({ reason: 'shift-ended', nextStartAt: next && iso(next) });
  assert.equal(text(at(16, 15, 37, 50), ended(at(17, 6))), 'Fuera de turno · mañana 06:00 · faltan 14:22:10');
  assert.equal(text(at(20, 16), ended(at(23, 6))), 'Fuera de turno · lun 06:00 · faltan 62:00:00');
  assert.equal(text(at(16, 1), ended(at(16, 6))), 'Fuera de turno · hoy 06:00 · faltan 5:00:00');
  assert.equal(text(at(16, 15), ended(null)), 'Fuera de turno');
  assert.equal(text(at(17, 7), ended(at(17, 6))), 'Fuera de turno');
});

test('el plan trae el próximo turno saltando los días libres, y llega hasta la píldora', t => {
  const plan = (now, state = {}, settings = {}) => {
    setAppState({ shiftStartedAt: null, shiftEndedAt: null, activeCall: null, activePause: null, pauseHistory: [], lastCallEndedAt: null, events: [], ...state });
    setAppSettings({ freelancer: { enabled: false }, lateArrivalMode: 'anchor', ...settings });
    setAppCalls([]);
    t.mock.timers.reset(); t.mock.timers.enable({ apis: ['Date'], now });
    return getPropioBridgePlan();
  };
  const monday = plan(at(16, 18));
  assert.equal(monday.nextStartAt, iso(at(17, 7)));
  assert.equal(plan(at(16, 18), { dayNotes: { '11/17/2026': { forcedStatus: 'off' } } }).nextStartAt, iso(at(18, 7)));
  const beforeSunday = plan(at(21, 18), { dayNotes: { '11/21/2026': { forcedStatus: 'work' } } });
  assert.equal(beforeSunday.nextStartAt, iso(at(23, 7)));
  assert.equal(plan(at(16, 18), { shiftStartedAt: iso(at(16, 8)) }, { freelancer: { enabled: true } }).nextStartAt, null);

  const now = at(16, 18), valid = validateBridgePlan(monday, now);
  assert.equal(valid.nextStartAt, iso(at(17, 7)));
  assert.equal(validateBridgePlan({ ...monday, nextStartAt: 'x' }, now).nextStartAt, null);
  assert.match(readFileSync(new URL('../extension/propio-bridge/bridge-worker.js', import.meta.url), 'utf8'), /nextStartAt: state\.preparation\.plan\?\.nextStartAt/);
  assert.match(readFileSync(new URL('../extension/propio-bridge/tracker-content.js', import.meta.url), 'utf8'), /plan\.nextStartAt = /);
});
