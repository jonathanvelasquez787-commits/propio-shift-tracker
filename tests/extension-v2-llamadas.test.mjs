import test from 'node:test';
import assert from 'node:assert/strict';
import { readV2Call, createV2CallFollower } from '../extension/propio-bridge/v2-call-reader.js';

const JOB = '/job/abc123/audio';
const view = { getComputedStyle: () => ({ visibility: 'visible', display: 'block' }) };
function element(text, { label = null, hidden = false, free = false, buttons = [] } = {}) {
  return {
    textContent: text, hidden, ownerDocument: { defaultView: view },
    getAttribute: name => name === 'aria-label' ? label : null,
    closest: selector => free && selector.startsWith('textarea') ? {} : null,
    getClientRects: () => [{}],
    querySelectorAll: () => buttons,
  };
}
function page({ status, dialogs = [], texts = [], buttons = [] }) {
  const rows = status ? [element(status, { label: status })] : [];
  return { querySelectorAll: selector => selector.startsWith('[role="status"]') ? rows :
    selector.startsWith('[role="dialog"]') ? dialogs : selector.startsWith('h1') ? texts : buttons };
}
const answers = () => [element('Reject'), element('Accept')];

test('V2 reader classifies the incoming dialog for phone and video', () => {
  for (const title of ['Incoming phone call', 'Incoming video call (Spanish)', 'LEPDD - Incoming phone call (Spanish)']) {
    const dialogs = [element(`${title} 12 seconds remaining`, { buttons: answers() })];
    assert.equal(readV2Call(page({ status: 'Online', dialogs }), '/portal'), 'incoming', title);
  }
  const other = [element('Continue with microphone and camera', { buttons: answers() })];
  assert.equal(readV2Call(page({ status: 'Offline', dialogs: other }), '/portal'), 'idle');
});

test('V2 reader finds the incoming title glued to the text around it', () => {
  const dialogs = [element('This is a legal callIncoming phone call12 seconds remainingRejectAccept', { buttons: answers() })];
  assert.equal(readV2Call(page({ status: 'Online', dialogs }), '/portal'), 'incoming');
});

test('V2 reader needs the job route and a live call to report connected', () => {
  assert.equal(readV2Call(page({ status: 'On a call' }), JOB), 'connected');
  assert.equal(readV2Call(page({ buttons: [element('End call')] }), JOB), 'connected');
  assert.equal(readV2Call(page({ status: 'On a call' }), '/portal'), 'unknown');
  assert.equal(readV2Call(page({}), JOB), 'unknown');
  assert.equal(readV2Call(page({}), '/login'), 'unknown');
});

test('V2 reader ends on Call ended, Wrapping up and the resting states', () => {
  const ended = page({ status: 'On a call', texts: [element('Call ended')], buttons: [element('End call')] });
  assert.equal(readV2Call(ended, JOB), 'idle');
  assert.equal(readV2Call(page({ texts: [element('Wrapping up…')] }), '/portal'), 'idle');
  for (const status of ['Wrap up', 'Online', 'Offline']) assert.equal(readV2Call(page({ status }), '/portal'), 'idle', status);
});

test('V2 reader ignores Call ended written in notes or hidden', () => {
  for (const options of [{ free: true }, { hidden: true }]) {
    const current = page({ status: 'On a call', texts: [element('Call ended', options)] });
    assert.equal(readV2Call(current, JOB), 'connected');
  }
});

function follower() {
  let time = 0;
  const calls = createV2CallFollower({ now: () => time });
  const hold = (call, path = '/portal', ms = 750) => {
    const first = calls.push(call, path); time += ms;
    return first || calls.push(call, path);
  };
  return { calls, hold };
}

test('V2 follower emits one signal per confirmed change', () => {
  const { calls, hold } = follower();
  assert.equal(hold('idle'), null);
  assert.equal(hold('incoming'), 'incoming');
  assert.equal(hold('connected', JOB), 'accepted');
  assert.equal(calls.push('connected', JOB), null);
  assert.equal(hold('idle', JOB), 'disconnected');
  assert.equal(hold('idle'), null);
});

test('V2 follower ignores changes shorter than 750 ms and unknown samples', () => {
  const { hold } = follower();
  hold('idle');
  assert.equal(hold('connected', JOB, 749), null);
  assert.equal(hold('idle'), null);
  assert.equal(hold('connected', JOB), 'accepted');
  assert.equal(hold('unknown', JOB), null);
  assert.equal(hold('connected', JOB), null);
});

test('V2 follower never accepts an ended job again and reports a missed call once', () => {
  const { hold } = follower();
  hold('idle'); hold('connected', JOB); hold('idle', JOB);
  assert.equal(hold('connected', JOB), null);
  assert.equal(hold('idle'), null);
  assert.equal(hold('incoming'), 'incoming');
  assert.equal(hold('idle'), null);
  assert.equal(hold('connected', '/job/next/audio'), 'accepted');
});

test('V2 follower does not invent an accept after a reload or a reset', () => {
  const { calls, hold } = follower();
  assert.equal(hold('connected', JOB), null);
  assert.equal(hold('idle', JOB), 'disconnected');
  calls.reset();
  assert.equal(hold('connected', '/job/next/audio'), null);
});
