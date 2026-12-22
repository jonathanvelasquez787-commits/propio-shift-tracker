import test from 'node:test';
import assert from 'node:assert/strict';
import { createBridgeWorker, badgeFor } from '../extension/propio-bridge/bridge-worker.js';
import { PORTAL_ORIGIN, TRACKER_ORIGIN } from '../js/propio-bridge-rules.js';

const start = Date.parse('2026-10-15T14:00:00Z'), scope = 'a'.repeat(64);
function fixture(offset = 600000) {
  let clock = start + offset, serial = 0, targets = [scope], plan = {}, result = { status: 'ok' };
  const coordinationOwner = '11111111-1111-4111-8111-111111111111';
  const storage = { 'bridge-v1': { schema: 1, coordinationOwner } }, events = [];
  const iso = value => new Date(value).toISOString();
  const api = { runtime: { id: 'day-fixture', getURL: path => 'chrome-extension://day-fixture/' + path },
    storage: { local: { get: async key => ({ [key]: structuredClone(storage[key]) }), set: async value => Object.assign(storage, structuredClone(value)) } },
    tabs: { query: async options => options.url.startsWith(TRACKER_ORIGIN) ? targets.map((_, index) => ({ id: index + 10 })) : [{ id: 1 }],
      sendMessage: async (id, packet) => {
        if (packet.kind === 'identify-tracker') return { accountScope: targets[id - 10], plan: {
          startAt: iso(start), endAt: iso(start + 8 * 3600000), scheduledPauses: [], hasCall: true,
          lastCallEndedAt: iso(start), acw: { startedAt: iso(start), observedAt: iso(clock) },
          automationLease: { version: 1, owner: coordinationOwner, grantedAt: iso(clock), expiresAt: iso(clock + 25000) }, ...plan } };
        events.push(packet); return result;
      } } };
  const create = () => createBridgeWorker(api, { now: () => clock, randomId: () => 'day-case-event-' + String(++serial).padStart(12, '0') });
  let worker = create();
  const popup = { id: api.runtime.id, url: api.runtime.getURL('panel.html') };
  const portal = { id: api.runtime.id, url: PORTAL_ORIGIN + '/portal', tab: { id: 1 }, frameId: 0 };
  const documentId = 'day-case-document-1234';
  const send = packet => worker.message(packet, popup);
  const observe = (extra = {}, sender = portal) => worker.message({ kind: 'portal-observation', session: 'authenticated', call: 'idle',
    offline: true, documentId, observedAt: iso(clock), ...extra }, sender);
  return { storage, events, iso, send, observe, portal, documentId, now: () => clock,
    plan: update => { plan = update; }, advance: amount => { clock += amount; }, targets: values => { targets = values; },
    ack: value => { result = value; }, restart: () => { worker = create(); },
    confirm: (commandId, sender = portal) => worker.message({ kind: 'confirm-automation-action', commandId, documentId }, sender),
    native: (action, sender = portal, doc = documentId) => worker.message({ kind: 'portal-manual-availability', action, documentId: doc }, sender),
    async enable() { await send({ kind: 'pair' }); await send({ kind: 'mode', mode: 'auto' }); await send({ kind: 'spacing', enabled: true, minutes: 3 }); } };
}

test('disabled Break and Lunch return cannot be bypassed by elapsed ACW or a first-call initiator', async () => {
  for (const type of ['break', 'lunch']) for (const hasCall of [false, true]) {
    const f = fixture();
    f.plan({ hasCall, lastPause: { type, startedAt: f.iso(start + 60000), endedAt: f.iso(start + 120000) } });
    await f.enable(); await f.send({ kind: 'prepare-first', enabled: true });
    const response = await f.observe(); assert.equal(response.prepare, false);
    assert.equal(response.stopCalls, false); assert.equal(f.storage['bridge-v1'].preparation.waitReason, 'pause-return-off');
    await f.observe({ call: 'connected', offline: false, signal: 'accepted' });
    f.advance(60000); await f.observe({ signal: 'disconnected' });
    f.plan({ hasCall: true, lastCallEndedAt: f.iso(f.now()), lastPause: { type, startedAt: f.iso(start + 60000), endedAt: f.iso(start + 120000) },
      acw: { startedAt: f.iso(f.now()), observedAt: f.iso(f.now()) } });
    assert.equal((await f.observe()).prepare, false);
    f.advance(180001);
    f.plan({ hasCall: true, lastCallEndedAt: f.iso(f.now() - 180001), lastPause: { type, startedAt: f.iso(start + 60000), endedAt: f.iso(start + 120000) } });
    assert.equal((await f.observe()).prepare, true, 'a real call after the pause starts ordinary spacing again');
  }
});

test('enabled pause return wins over a short ACW but cannot skip a different scheduled pause', async () => {
  for (const type of ['break', 'lunch']) {
    const f = fixture(); await f.enable();
    await f.send({ kind: 'resume-options', break: true, lunch: true, mode: 'manual' });
    const pause = { type, startedAt: f.iso(start + 300000), endedAt: f.iso(f.now()) };
    f.plan({ lastPause: pause, acw: { startedAt: pause.endedAt, observedAt: pause.endedAt } });
    assert.equal((await f.observe()).prepare, true, 'no extra cooldown after an enabled return');
    f.advance(16000);
    f.plan({ lastPause: pause, scheduledPauses: [{ type: type === 'break' ? 'lunch' : 'break', startedAt: f.iso(start + 600000), endedAt: f.iso(start + 1200000) }] });
    assert.equal((await f.observe()).prepare, false);
    assert.equal(f.storage['bridge-v1'].preparation.waitReason, 'pause');
  }
});

test('explicitly ending a matching pause early overrides that scheduled block only', async () => {
  const f = fixture(); await f.enable();
  await f.send({ kind: 'resume-options', break: true, lunch: false, mode: 'manual' });
  f.plan({ lastPause: { type: 'break', startedAt: f.iso(start + 300000), endedAt: f.iso(start + 540000) },
    scheduledPauses: [{ type: 'break', startedAt: f.iso(start + 300000), endedAt: f.iso(start + 1200000) }] });
  assert.equal((await f.observe()).prepare, true);
  const other = fixture(); await other.enable();
  await other.send({ kind: 'resume-options', break: true, lunch: false, mode: 'manual' });
  other.plan({ lastPause: { type: 'break', startedAt: other.iso(start), endedAt: other.iso(start + 60000) },
    scheduledPauses: [{ type: 'break', startedAt: other.iso(start + 300000), endedAt: other.iso(start + 1200000) }] });
  assert.equal((await other.observe()).prepare, false, 'an older unrelated break does not override this block');
});

test('manual Stop pauses availability across reload and worker restart without stopping call recording', async () => {
  const f = fixture(); await f.enable();
  await f.observe({ offline: false, available: true });
  assert.equal((await f.native('stop')).ok, true);
  f.restart(); f.advance(20000);
  assert.equal((await f.observe({ documentId: 'reloaded-day-document-1234' })).prepare, false);
  assert.equal(f.storage['bridge-v1'].preparation.waitReason, 'manual-paused');
  assert.equal(f.storage['bridge-v1'].mode, 'auto');
  await f.observe({ call: 'connected', offline: false, signal: 'accepted' }); f.advance(60000);
  await f.observe({ signal: 'disconnected' });
  assert.equal(f.events.filter(packet => packet.event.type === 'call-end').length, 1);
  f.advance(180001); assert.equal((await f.observe()).prepare, false);
  assert.equal((await f.native('start')).ok, true);
  assert.equal((await f.observe()).prepare, true);
});

test('explicit popup pause preserves all preferences and blocks timed pause completion until resumed', async () => {
  const f = fixture(); await f.enable();
  await f.send({ kind: 'resume-options', break: true, lunch: true, mode: 'timed' });
  f.plan({ pause: { type: 'break', startedAt: f.iso(start), endsAt: f.iso(start + 300000) } });
  assert.equal((await f.send({ kind: 'pause-availability', paused: true })).ok, true);
  await f.observe(); assert.equal(f.events.some(packet => packet.event.type === 'pause-end'), false);
  f.restart(); assert.equal(f.storage['bridge-v1'].preparation.spacing.minutes, 3);
  await f.send({ kind: 'pause-availability', paused: false }); await f.observe();
  assert.equal(f.events.filter(packet => packet.event.type === 'pause-end').length, 0, 'a restarted worker confirms its lease before closing a pause');
  await f.observe();
  assert.equal(f.events.filter(packet => packet.event.type === 'pause-end').length, 1);
});

test('a manual Stop in Propio lasts the rest of that shift day only, while a popup pause stays until resumed', async () => {
  const day = 86400000, nextDay = { startAt: new Date(start + day).toISOString(), endAt: new Date(start + day + 8 * 3600000).toISOString(), hasCall: false };
  const f = fixture(); await f.enable();
  await f.observe({ offline: false, available: true });
  assert.equal((await f.native('stop')).ok, true);
  f.advance(3600000); await f.observe();
  assert.equal(f.storage['bridge-v1'].preparation.availabilityPaused, true, 'the same shift day keeps the manual Stop');
  f.advance(day); f.plan(nextDay); await f.observe();
  assert.equal(f.storage['bridge-v1'].preparation.availabilityPaused, false, 'a plan for a later day clears the manual Stop');
  assert.equal(f.storage['bridge-v1'].preparation.manualStopDay, null);
  assert.notEqual(f.storage['bridge-v1'].preparation.waitReason, 'manual-paused');
  f.plan({});
  assert.equal((await f.send({ kind: 'pause-availability', paused: true })).ok, true);
  f.advance(day); f.plan({ startAt: new Date(start + 2 * day).toISOString(), endAt: new Date(start + 2 * day + 8 * 3600000).toISOString(), hasCall: false });
  await f.observe();
  assert.equal(f.storage['bridge-v1'].preparation.availabilityPaused, true, 'the popup pause is explicit and waits for Resume');
});

test('a manual Start Calls inside a planned Break or Lunch skips that block only', async () => {
  const f = fixture(); await f.enable();
  const slot = { type: 'break', startedAt: f.iso(start + 300000), endedAt: f.iso(start + 1800000) };
  const later = { type: 'lunch', startedAt: f.iso(start + 7200000), endedAt: f.iso(start + 10800000) };
  f.plan({ scheduledPauses: [slot, later] });
  assert.equal((await f.observe()).prepare, false);
  assert.equal(f.storage['bridge-v1'].preparation.waitReason, 'pause', 'without a choice the planned block is waited for');
  assert.equal((await f.native('start')).ok, true);
  assert.equal((await f.observe()).prepare, true, 'the user chose to take calls, so the planned block no longer holds availability');
  assert.equal(f.storage['bridge-v1'].preparation.skippedPauses.length, 1);
  assert.equal(f.storage['bridge-v1'].preparation.plan.scheduledPauses.length, 1);
  f.restart(); f.advance(7200000 - 600000 + 60000); f.plan({ scheduledPauses: [slot, later] });
  assert.equal((await f.observe()).prepare, false);
  assert.equal(f.storage['bridge-v1'].preparation.waitReason, 'pause', 'the next planned block is still waited for');
  const g = fixture(); await g.enable(); g.plan({ scheduledPauses: [{ ...slot, startedAt: g.iso(start + 3600000), endedAt: g.iso(start + 4500000) }] });
  await g.observe(); assert.equal((await g.native('start')).ok, true);
  assert.deepEqual(g.storage['bridge-v1'].preparation.skippedPauses, [], 'a Start outside any planned block skips nothing');
});

test('a Break that ended while the worker was away still resumes calls within the late margin', async () => {
  for (const [late, expected] of [[20 * 60000, true], [40 * 60000, false]]) {
    const f = fixture(3600000); await f.enable();
    await f.send({ kind: 'resume-options', break: true, lunch: true, mode: 'manual' });
    const pause = { type: 'break', startedAt: f.iso(start + 300000), endedAt: f.iso(f.now() - late) };
    f.plan({ lastPause: pause, acw: { startedAt: pause.endedAt, observedAt: pause.endedAt } });
    assert.equal((await f.observe()).prepare, expected, `a Break that ended ${late / 60000} minutes ago`);
  }
});

test('manual availability messages require this authenticated top-level portal document', async () => {
  const f = fixture(); await f.enable(); await f.observe({ call: 'incoming', offline: false });
  for (const sender of [{ ...f.portal, frameId: 1 }, { ...f.portal, url: TRACKER_ORIGIN }, { ...f.portal, id: 'foreign-id' }]) {
    assert.equal(await f.native('stop', sender), null);
  }
  assert.equal((await f.native('stop', f.portal, 'wrong-document-1234')).ok, false);
  f.advance(15001); assert.equal((await f.native('stop')).ok, false);
  assert.equal(f.storage['bridge-v1'].preparation.availabilityPaused, false);
});

test('pausing availability cancels an undelivered timed pause closure while preserving call events', async () => {
  const f = fixture(); await f.enable();
  await f.send({ kind: 'resume-options', break: true, lunch: true, mode: 'timed' });
  f.plan({ pause: { type: 'break', startedAt: f.iso(start), endsAt: f.iso(start + 300000) } });
  f.ack({ status: 'blocked' }); await f.observe(); await f.observe();
  assert.equal(f.storage['bridge-v1'].queue.filter(item => item.event.type === 'pause-end').length, 1);
  await f.send({ kind: 'pause-availability', paused: true });
  assert.equal(f.storage['bridge-v1'].queue.some(item => item.event.type === 'pause-end'), false);
  assert.equal(f.storage['bridge-v1'].queue.some(item => item.event.type === 'session-start'), true);
});

test('closing or switching the tracker discards cached readiness even with an empty delivery queue', async () => {
  for (const targets of [[], ['b'.repeat(64)], [scope, scope]]) {
    const f = fixture(); await f.enable(); await f.observe({ offline: false, available: true });
    assert.equal(f.storage['bridge-v1'].queue.length, 0);
    f.targets(targets); f.advance(16000);
    const response = await f.observe(); assert.equal(response.prepare, false); assert.equal(response.stopCalls, false);
    assert.equal(f.storage['bridge-v1'].preparation.plan, null);
    f.targets([scope]); assert.equal((await f.observe()).prepare, true);
  }
});

test('changing cooldown minutes uses the same ACW and disabling it performs no availability action', async () => {
  const f = fixture(120000); await f.enable();
  await f.send({ kind: 'spacing', enabled: true, minutes: 5 });
  assert.equal((await f.observe({ offline: false, available: true })).stopCalls, true);
  assert.equal(f.storage['bridge-v1'].preparation.spacing.waitUntil, f.iso(start + 300000));
  f.advance(60000); await f.send({ kind: 'spacing', enabled: true, minutes: 2 });
  assert.equal((await f.observe()).prepare, true);
  await f.send({ kind: 'spacing', enabled: false, minutes: 2 }); f.advance(16000);
  assert.deepEqual(await f.observe(), { ok: true, prepare: false, stopCalls: false, historyEnabled: true });
});

test('rejected offers do not restart elapsed ACW and accepted calls are never interrupted', async () => {
  const f = fixture(); await f.enable(); assert.equal((await f.observe()).prepare, true);
  assert.equal((await f.observe({ call: 'incoming', signal: 'incoming', offline: false, available: true })).stopCalls, false);
  await f.observe({ signal: 'rejected' }); f.advance(16000);
  assert.equal((await f.observe()).prepare, true);
  await f.observe({ call: 'connected', signal: 'accepted', offline: false });
  f.advance(20000);
  const response = await f.observe({ call: 'connected', offline: false, available: true });
  assert.equal(response.prepare, false); assert.equal(response.stopCalls, false);
});

test('resume after suspension checks the current shift, pauses and clock before one action', async () => {
  for (const offset of [-3600000, 9 * 3600000]) {
    const f = fixture(); await f.enable(); await f.observe({ offline: false, available: true });
    f.advance(offset); f.restart();
    const reply = await f.observe(); assert.equal(reply.prepare, false); assert.equal(reply.stopCalls, false);
  }
  const f = fixture(); await f.enable(); f.advance(3600000); f.restart();
  assert.equal((await f.observe()).prepare, true);
  assert.equal((await f.observe()).prepare, false, 'no catch-up batch after suspension');
});

test('future ACW snapshots cannot advance availability after the PC clock moves backward', async () => {
  const f = fixture(); await f.enable();
  f.plan({ acw: { startedAt: f.iso(start), observedAt: f.iso(f.now() + 500) } });
  const reply = await f.observe({ offline: false, available: true });
  assert.equal(reply.prepare, false); assert.equal(reply.stopCalls, true);
});

test('a real early call consumes first-call preparation but never overrides the planned shift boundary', async () => {
  const f = fixture(-600000); await f.enable(); await f.send({ kind: 'prepare-first', enabled: true });
  f.plan({ hasCall: true, lastCallEndedAt: null });
  await f.observe({ call: 'connected', offline: false, signal: 'accepted' });
  f.advance(60000); assert.equal((await f.observe({ signal: 'disconnected' })).prepare, false);
  const ended = f.iso(f.now());
  f.advance(540000); f.plan({ hasCall: true, acw: { startedAt: ended, observedAt: f.iso(f.now()) } });
  assert.equal((await f.observe()).prepare, true);
  assert.equal(f.storage['bridge-v1'].preparation.doneFor, f.iso(start));
});

test('manual acceptance during cooldown creates one new wait after that call ends', async () => {
  const f = fixture(60000); await f.enable();
  assert.equal((await f.observe({ offline: false, available: true })).stopCalls, true);
  await f.observe({ call: 'connected', offline: false, signal: 'accepted' });
  f.advance(60000); await f.observe({ signal: 'disconnected' });
  const endedAt = f.iso(f.now());
  f.plan({ lastCallEndedAt: endedAt, acw: { startedAt: endedAt, observedAt: endedAt } });
  assert.equal((await f.observe()).prepare, false);
  assert.equal(f.storage['bridge-v1'].preparation.spacing.waitUntil, f.iso(f.now() + 180000));
  assert.equal(f.events.filter(packet => packet.event.type === 'call-end').length, 1);
});

test('closing and reopening the same scheduled shift does not repeat its first-call initiator', async () => {
  const f = fixture(); await f.enable(); await f.send({ kind: 'prepare-first', enabled: true });
  await f.send({ kind: 'spacing', enabled: false, minutes: 3 });
  f.plan({ hasCall: false }); assert.equal((await f.observe()).prepare, true);
  await f.observe({ call: 'connected', offline: false, signal: 'accepted' });
  await f.observe({ signal: 'disconnected' });
  f.plan({ ended: true }); assert.equal((await f.observe()).prepare, false);
  f.advance(20000); f.restart(); f.plan({ hasCall: false });
  assert.equal((await f.observe()).prepare, false);
});

test('overnight cooldown survives midnight and a late pause return still respects shift end', async () => {
  const f = fixture(10 * 3600000); await f.enable();
  const nightStart = start + 8 * 3600000, nightEnd = start + 16 * 3600000;
  f.plan({ startAt: f.iso(nightStart), endAt: f.iso(nightEnd), lastCallEndedAt: f.iso(nightStart) });
  assert.equal((await f.observe()).prepare, true);
  f.advance(6 * 3600000); await f.send({ kind: 'resume-options', break: true, lunch: true, mode: 'manual' });
  f.plan({ startAt: f.iso(nightStart), endAt: f.iso(nightEnd),
    lastPause: { type: 'lunch', startedAt: f.iso(nightEnd - 600000), endedAt: f.iso(nightEnd) } });
  assert.equal((await f.observe()).prepare, false);
  assert.equal(f.storage['bridge-v1'].preparation.waitReason, 'shift-ended');
});

test('official-history changes follow the visible ACW instead of an independent elapsed timer', async () => {
  const f = fixture(120000); await f.enable();
  await f.observe(); assert.equal(f.storage['bridge-v1'].preparation.spacing.waitUntil, f.iso(start + 180000));
  f.plan({ acw: { startedAt: f.iso(start + 60000), observedAt: f.iso(f.now()) } });
  assert.equal((await f.observe()).prepare, false);
  assert.equal(f.storage['bridge-v1'].preparation.spacing.waitUntil, f.iso(start + 240000));
  f.advance(120001);
  f.plan({ acw: { startedAt: f.iso(start + 60000), observedAt: f.iso(f.now()) } });
  assert.equal((await f.observe()).prepare, true);
});

const tries = f => f.storage['bridge-v1'].preparation.startTries;

test('Start Calls waits five minutes after five confirmed attempts that never make you available', async () => {
  const f = fixture(); await f.enable();
  const badge = () => badgeFor(f.storage['bridge-v1'], { now: f.now() });
  for (let i = 0; i < 5; i++) {
    const answer = await f.observe();
    assert.equal(answer.prepare, true, `attempt ${i + 1} is authorized`);
    assert.equal((await f.confirm(answer.commandId)).ok, true);
    f.advance(16000);
  }
  assert.equal((await f.observe()).prepare, false);
  assert.equal(f.storage['bridge-v1'].preparation.waitReason, 'start-failing');
  assert.equal(badge().text, '!');
  assert.match(badge().title, /Propio no respondió/);
  f.advance(240000);
  assert.equal((await f.observe()).prepare, false, 'still waiting inside the five minutes');
  f.advance(120000);
  assert.equal((await f.observe()).prepare, true, 'after the wait a fresh batch of attempts starts');
  assert.equal(badge().text, '');
});

test('unconfirmed attempts, a call or being available again do not count toward the Start Calls limit', async () => {
  const f = fixture(); await f.enable();
  for (let i = 0; i < 8; i++) { assert.equal((await f.observe()).prepare, true); f.advance(16000); }
  assert.equal(tries(f).count, 0, 'an authorization whose click was never confirmed is not an attempt');
  for (let i = 0; i < 4; i++) { const answer = await f.observe(); await f.confirm(answer.commandId); f.advance(16000); }
  assert.equal(tries(f).count, 4);
  await f.observe({ offline: false, available: true });
  assert.equal(tries(f).count, 0, 'being available again clears the count');
  for (let i = 0; i < 4; i++) { const answer = await f.observe(); await f.confirm(answer.commandId); f.advance(16000); }
  await f.observe({ call: 'connected', offline: false, signal: 'accepted' });
  assert.equal(tries(f).count, 0, 'a started call clears the count');
  for (let i = 0; i < 5; i++) { const answer = await f.observe({ call: 'idle' }); await f.confirm(answer.commandId); f.advance(16000); }
  assert.equal((await f.send({ kind: 'pause-availability', paused: true })).ok, true);
  await f.send({ kind: 'pause-availability', paused: false });
  assert.equal(tries(f).count, 0, 'resuming starts a fresh batch');
});

test('the Chrome icon warns only after the Start Calls control stays missing for three minutes', async () => {
  const f = fixture(); await f.enable();
  const badge = () => badgeFor(f.storage['bridge-v1'], { now: f.now() });
  const missing = () => f.observe({ offline: false, available: false });
  for (let i = 0; i < 8; i++) { await missing(); f.advance(20000); }
  assert.equal(f.storage['bridge-v1'].preparation.waitReason, 'offline-control');
  assert.equal(badge().text, '', 'two minutes forty seconds is still normal');
  for (let i = 0; i < 4; i++) { await missing(); f.advance(20000); }
  assert.equal(badge().text, '!');
  assert.match(badge().title, /botón para ponerte disponible/);
  f.advance(61000);
  assert.equal(badge().text, '', 'without new readings the warning does not outlive the portal');
  await missing();
  assert.equal(badge().text, '', 'a new episode starts counting from zero');
  for (let i = 0; i < 10; i++) { f.advance(20000); await missing(); }
  assert.equal(badge().text, '!');
  await f.observe();
  assert.equal(badge().text, '', 'finding the control again clears the warning');
});

test('discarding reviewed signals is refused during a live portal call and works again afterwards', async () => {
  const f = fixture(); await f.enable();
  await f.observe({ call: 'connected', offline: false, signal: 'accepted' });
  const before = structuredClone(f.storage['bridge-v1']);
  assert.deepEqual(await f.send({ kind: 'clear-reviewed' }), { ok: false, reason: 'active-portal-call' });
  const during = f.storage['bridge-v1'];
  assert.deepEqual([during.mode, during.queue, during.tabs, during.session], [before.mode, before.queue, before.tabs, before.session]);
  f.advance(60000); await f.observe({ signal: 'disconnected' });
  assert.equal(f.events.filter(packet => packet.event?.type === 'call-end').length, 1, 'the end of the call still reaches the tracker');
  assert.deepEqual(await f.send({ kind: 'clear-reviewed' }), { ok: true });
  assert.equal(f.storage['bridge-v1'].mode, 'observe');
});

test('a popup pause keeps lasting until resumed even when Stop Calls is also clicked in Propio', async () => {
  const day = 86400000, nextDay = { startAt: new Date(start + day).toISOString(), endAt: new Date(start + day + 8 * 3600000).toISOString(), hasCall: false };
  const f = fixture(); await f.enable();
  const prep = () => f.storage['bridge-v1'].preparation;
  await f.observe({ offline: false, available: true });
  assert.equal((await f.send({ kind: 'pause-availability', paused: true })).ok, true);
  assert.equal((await f.native('stop')).ok, true);
  assert.deepEqual([prep().availabilityPaused, prep().manualStopDay], [true, null], 'the Stop click does not turn the popup pause into a one-day pause');
  f.advance(day); f.plan(nextDay); await f.observe();
  assert.equal(prep().availabilityPaused, true, 'the popup pause survives the next shift day');
  assert.equal(prep().waitReason, 'manual-paused');
  assert.equal((await f.native('start')).ok, true);
  assert.equal(prep().availabilityPaused, false, 'a manual Start in Propio still ends the pause');
  const other = fixture(); await other.enable();
  await other.observe({ offline: false, available: true });
  await other.send({ kind: 'pause-availability', paused: true }); await other.native('stop');
  await other.send({ kind: 'pause-availability', paused: false });
  assert.deepEqual([other.storage['bridge-v1'].preparation.availabilityPaused, other.storage['bridge-v1'].preparation.manualStopDay], [false, null], 'Resume from the popup still works');
});
