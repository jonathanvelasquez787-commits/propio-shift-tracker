import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { offerWorkerSessionAfterLogin } from '../js/worker-login-offer.js';

function chromeWith({ status, signin = { ok: true }, statusThrows = false, signinThrows = false }) {
  const sent = [];
  return { sent, runtime: { sendMessage: async packet => {
    sent.push(packet.kind);
    if (packet.kind === 'status') { if (statusThrows) throw new Error('sin worker'); return status; }
    if (packet.kind === 'worker-session-signin') { if (signinThrows) throw new Error('cerrado'); return signin; }
    return null;
  } } };
}
const paired = workerState => ({ paired: true, workerSession: { state: workerState } });

test('dos sesiones: vinculada y worker sin sesion -> abre la ventana del worker una sola vez', async () => {
  const api = chromeWith({ status: paired('none') });
  assert.deepEqual(await offerWorkerSessionAfterLogin(api), { offered: true, connected: true });
  assert.deepEqual(api.sent, ['status', 'worker-session-signin']);
});

test('dos sesiones: sesion del worker vencida tambien la ofrece; conectada u offline no', async () => {
  const expired = chromeWith({ status: paired('expired') });
  assert.equal((await offerWorkerSessionAfterLogin(expired)).offered, true);
  for (const state of ['ok', 'offline', 'wrong-account']) {
    const api = chromeWith({ status: paired(state) });
    assert.deepEqual(await offerWorkerSessionAfterLogin(api), { offered: false, reason: 'already-connected' });
    assert.deepEqual(api.sent, ['status']);
  }
});

test('dos sesiones: sin vinculo con la extension no se abre nada', async () => {
  const api = chromeWith({ status: { paired: false, workerSession: { state: 'none' } } });
  assert.deepEqual(await offerWorkerSessionAfterLogin(api), { offered: false, reason: 'not-paired' });
  assert.deepEqual(api.sent, ['status']);
});

test('dos sesiones: si cancela o elige otra cuenta, no lanza error y queda el boton de respaldo', async () => {
  for (const reason of ['login-cancelled', 'wrong-account', 'login-network', 'busy']) {
    const api = chromeWith({ status: paired('none'), signin: { ok: false, reason } });
    assert.deepEqual(await offerWorkerSessionAfterLogin(api), { offered: true, connected: false, reason });
  }
});

test('dos sesiones: sin extension o con errores de mensajeria nunca rompe la entrada a la app', async () => {
  assert.deepEqual(await offerWorkerSessionAfterLogin({}), { offered: false, reason: 'no-extension' });
  assert.deepEqual(await offerWorkerSessionAfterLogin(chromeWith({ status: null })), { offered: false, reason: 'no-status' });
  assert.deepEqual(await offerWorkerSessionAfterLogin(chromeWith({ status: { ok: false } })), { offered: false, reason: 'no-status' });
  assert.deepEqual(await offerWorkerSessionAfterLogin(chromeWith({ status: null, statusThrows: true })), { offered: false, reason: 'error' });
  assert.deepEqual(await offerWorkerSessionAfterLogin(chromeWith({ status: paired('none'), signinThrows: true })), { offered: false, reason: 'error' });
});

test('dos sesiones: boot.js lo pide una sola vez, despues de entrar y antes de recargar', () => {
  const boot = fs.readFileSync(new URL('../js/boot.js', import.meta.url), 'utf8');
  assert.equal((boot.match(/offerWorkerSessionAfterLogin\(\)/g) || []).length, 1);
  const a = boot.indexOf('await signInWithGoogleInExtension()'), b = boot.indexOf('await offerWorkerSessionAfterLogin()'), c = boot.indexOf('window.location.reload()', b);
  assert.ok(a > 0 && b > a && c > b);
});

test('dos sesiones: el cuadro explica por que Google pide la cuenta, solo cuando se puede conectar', () => {
  const box = fs.readFileSync(new URL('../js/extension-box.js', import.meta.url), 'utf8');
  assert.match(box, /extBoxWorkerWhy/);
  assert.match(box, /workerWhy\.hidden = !ws\.canConnect/);
});
