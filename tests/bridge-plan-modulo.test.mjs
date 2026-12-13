import test from 'node:test';
import assert from 'node:assert/strict';
import { setAppState, setAppSettings, setAppCalls } from '../js/app-context.js';
import { getPropioBridgePlan, getWorkSessionStatus, configureBridgePlan, todayCallDateKey } from '../js/bridge-plan.js';
import { validateBridgePlan } from '../js/propio-bridge-rules.js';
import { createAutomationStatus } from '../js/automation-status.js';

// El worker de la extension carga aqui sus propios datos (sin pantalla ni textos traducidos) y calcula el plan.
const at = (day, hh, mm = 0) => new Date(2026, 10, day, hh, mm, 0, 0);
function load({ state = {}, settings = {}, calls = [], now }) {
  setAppState({ shiftStartedAt: null, shiftEndedAt: null, activeCall: null, activePause: null, pauseHistory: [], lastCallEndedAt: null, events: [], ...state });
  setAppSettings({ freelancer: { enabled: false }, lateArrivalMode: 'anchor', ...settings });
  setAppCalls(calls);
  test.mock.timers.enable({ apis: ['Date'], now: now.getTime() });
}
const done = () => { test.mock.timers.reset(); configureBridgePlan({ isCurrent: () => true }); };

test('el modulo del plan se importa y calcula sin pantalla ni sistema de idiomas', () => {
  load({ now: at(16, 10) }); // lunes 16-nov-2026, 10:00
  try {
    const plan = getPropioBridgePlan();
    assert.ok(plan, 'un dia de trabajo normal tiene plan');
    assert.equal(new Date(plan.startAt).getHours(), 7);
    assert.ok(Date.parse(plan.endAt) > Date.parse(plan.startAt));
    assert.ok(Array.isArray(plan.scheduledPauses));
    assert.equal(plan.hasCall, false);
    assert.equal(plan.ended, false);
    assert.ok(validateBridgePlan({ ...plan, acwVerified: true }, Date.now()), 'el plan pasa la validacion del worker');
  } finally { done(); }
});

test('el ACW del plan arranca en el fin de la ultima llamada y se renueva al instante', () => {
  const callEnd = at(16, 9, 40);
  load({ now: at(16, 9, 41), state: { shiftStartedAt: at(16, 7).toISOString(), lastCallEndedAt: callEnd.toISOString() },
    calls: [{ id: 'c1', startISO: at(16, 9, 30).toISOString(), endISO: callEnd.toISOString() }] });
  try {
    const plan = getPropioBridgePlan();
    assert.equal(plan.acw.startedAt, callEnd.toISOString());
    assert.equal(plan.acw.observedAt, at(16, 9, 41).toISOString());
    assert.equal(plan.hasCall, true);
    assert.equal(plan.lastCallEndedAt, callEnd.toISOString());
  } finally { done(); }
});

test('dia libre y modo freelancer sin turno no tienen plan; freelancer con turno usa el turno real', () => {
  load({ now: at(22, 10) }); // domingo
  try { assert.equal(getPropioBridgePlan(), null); } finally { done(); }
  load({ now: at(16, 10), settings: { freelancer: { enabled: true } } });
  try { assert.equal(getPropioBridgePlan(), null); } finally { done(); }
  load({ now: at(16, 10), settings: { freelancer: { enabled: true } }, state: { shiftStartedAt: at(16, 8).toISOString() } });
  try {
    const plan = getPropioBridgePlan();
    assert.equal(plan.startAt, at(16, 8).toISOString());
    assert.equal(Date.parse(plan.endAt) - Date.parse(plan.startAt), 86400000);
    assert.deepEqual(plan.scheduledPauses, []);
  } finally { done(); }
});

test('el guardia de pestana al dia y el estado del turno siguen funcionando fuera de la app', () => {
  load({ now: at(16, 10), state: { shiftStartedAt: at(16, 6, 55).toISOString() } });
  try {
    assert.equal(getWorkSessionStatus().manual, false);
    configureBridgePlan({ isCurrent: () => false });
    assert.equal(getPropioBridgePlan(), null);
    assert.equal(getWorkSessionStatus(), null);
    assert.equal(todayCallDateKey(at(16, 10)), '11/16/2026');
  } finally { done(); }
});

test('un break o lunch ya tomado antes de la hora planeada ya no se espera, aunque no se toque con el horario', () => {
  const pause = (type, from, to) => ({ id: `${type}-${from}`, type, startedAt: at(16, ...from).toISOString(), endedAt: at(16, ...to).toISOString() });
  const starts = plan => plan.scheduledPauses.map(slot => `${slot.type} ${new Date(slot.startedAt).getHours()}:${String(new Date(slot.startedAt).getMinutes()).padStart(2, '0')}`);
  const shift = { shiftStartedAt: at(16, 7).toISOString() };
  // Horario por defecto: Break 9:10, Break 11:40, Lunch 13:05.
  load({ now: at(16, 11, 45), state: shift });
  try { assert.deepEqual(starts(getPropioBridgePlan()), ['break 9:10', 'break 11:40', 'lunch 13:05']); } finally { done(); }
  // Break de 11:10 a 11:35 (termina antes de las 11:40): cuenta como el Break 2 y no como el Break 1.
  load({ now: at(16, 11, 45), state: { ...shift, pauseHistory: [pause('break', [11, 10], [11, 35])] } });
  try {
    const plan = getPropioBridgePlan();
    assert.deepEqual(starts(plan), ['break 9:10', 'lunch 13:05']);
    const status = createAutomationStatus({ mode: 'auto', queue: [], coordinationConfirmed: true, attention: null, session: { startedAt: at(16, 7).toISOString() },
      tabs: { 1: { seenAt: new Date().toISOString(), session: 'authenticated', call: 'idle', documentId: 'portal-document-12345' } },
      preparation: { waitReason: 'first-done', availabilityPaused: false, devicePassive: false, enabled: true, spacing: { enabled: false, minutes: 3, waitUntil: null },
        resume: { break: true, lunch: true, mode: 'timed' }, pendingPause: null, plan } }, Date.now());
    assert.equal(status.pauseType, null, 'la pildora ya no espera un break que se tomo antes');
  } finally { done(); }
  // Un solo break no se come dos planeados: el de 9:00 a 9:20 es del Break 1 y el Break 2 sigue pendiente.
  load({ now: at(16, 11, 45), state: { ...shift, pauseHistory: [pause('break', [9, 0], [9, 20])] } });
  try { assert.deepEqual(starts(getPropioBridgePlan()), ['break 11:40', 'lunch 13:05']); } finally { done(); }
  // Otro tipo de pausa no libera el break, y el Lunch tomado justo antes de las 13:05 si cuenta.
  load({ now: at(16, 13, 10), state: { ...shift, pauseHistory: [pause('lunch', [12, 30], [13, 5]), pause('break', [11, 40], [12, 0])] } });
  try { assert.deepEqual(starts(getPropioBridgePlan()), ['break 9:10']); } finally { done(); }
  load({ now: at(16, 11, 45), state: { ...shift, pauseHistory: [pause('lunch', [11, 10], [11, 35])] } });
  try { assert.deepEqual(starts(getPropioBridgePlan()), ['break 9:10', 'break 11:40']); } finally { done(); }
  // Una pausa de segundos (tocada por error) no libera el planeado; una de 5 minutos si.
  const brief = (type, from, ms) => ({ id: `${type}-brief`, type, startedAt: at(16, ...from).toISOString(), endedAt: new Date(at(16, ...from).getTime() + ms).toISOString() });
  load({ now: at(16, 12, 30), state: { ...shift, pauseHistory: [brief('lunch', [12, 0], 20000)] } });
  try { assert.deepEqual(starts(getPropioBridgePlan()), ['break 9:10', 'break 11:40', 'lunch 13:05']); } finally { done(); }
  load({ now: at(16, 12, 30), state: { ...shift, pauseHistory: [brief('lunch', [12, 0], 5 * 60000)] } });
  try { assert.deepEqual(starts(getPropioBridgePlan()), ['break 9:10', 'break 11:40']); } finally { done(); }
});

test('un turno que quedo abierto de un dia anterior no frena la disponibilidad de hoy', () => {
  const view = plan => plan && { startAt: plan.startAt, endAt: plan.endAt, scheduledPauses: plan.scheduledPauses, hasCall: plan.hasCall,
    ended: plan.ended, pause: plan.pause, lastPause: plan.lastPause, lastCallEndedAt: plan.lastCallEndedAt };
  const planFor = input => { load(input); try { return getPropioBridgePlan(); } finally { done(); } };
  const calls = [{ id: 'ayer', startISO: at(16, 9).toISOString(), endISO: at(16, 9, 10).toISOString() }];
  for (const lateArrivalMode of ['anchor', 'shift']) {
    const settings = { lateArrivalMode }, clean = planFor({ now: at(17, 10), settings, calls });
    for (const [hour, activePause] of [[7, null], [14, null], [7, { type: 'break', startedAt: at(16, 14, 30).toISOString() }]]) {
      const plan = planFor({ now: at(17, 10), settings, calls, state: { shiftStartedAt: at(16, hour).toISOString(), activePause } });
      assert.deepEqual(view(plan), view(clean), `${lateArrivalMode} ${hour} ${activePause?.type}`);
      assert.ok(validateBridgePlan({ ...plan, acwVerified: true }, at(17, 10).getTime()));
    }
  }
  // El turno viejo se abrio en un dia libre (domingo 22): el lunes vuelve a haber plan.
  const monday = planFor({ now: at(23, 10), state: { shiftStartedAt: at(22, 9).toISOString() } });
  assert.equal(monday.startAt, at(23, 7).toISOString());
  // Una pausa empezada hoy sigue contando aunque el turno sea viejo.
  const paused = planFor({ now: at(17, 10), state: { shiftStartedAt: at(16, 7).toISOString(), activePause: { type: 'break', startedAt: at(17, 9, 55).toISOString() } } });
  assert.equal(paused.pause.startedAt, at(17, 9, 55).toISOString());
  // Un turno que cruza la medianoche y aun esta en horario sigue siendo el de ayer.
  const night = { start: '22:00', end: '06:00', off: false, blocks: [] };
  const weeklySchedule = Object.fromEntries(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].map(day => [day, night]));
  const running = planFor({ now: at(17, 2), settings: { weeklySchedule }, state: { shiftStartedAt: at(16, 22).toISOString() } });
  assert.equal(running.startAt, at(16, 22).toISOString());
});
