import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateAutomationStatus } from '../js/automation-status.js';
import { acwPillModel, installAcwPill, acwPillKey, acwPillPosKey, acwPillClamp, acwPillDockedPos, readChipStyle, applyChipStyle } from '../extension/propio-bridge/acw-pill.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const NOW = Date.parse('2026-11-23T15:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const snap = (over = {}) => validateAutomationStatus({
  version: 1, reportedAt: iso(NOW), observedAt: iso(NOW), reason: 'spacing', recording: true, paused: false, portal: 'authenticated', call: 'idle',
  review: false, devicePassive: false, coordinationConfirmed: true, scheduleVerified: true, waitUntil: iso(NOW + 108000), acwObservedAt: iso(NOW),
  options: { first: true, spacing: true, break: false, lunch: false, timed: false, minutes: 3 }, ...over,
}, NOW);

test('pildora de ACW: la cuenta regresiva dice cuanto falta para ponerte disponible', () => {
  assert.deepEqual(acwPillModel(snap(), NOW), { tone: 'go', text: 'Disponible en 01:48' });
  assert.equal(acwPillModel(snap(), NOW + 8000)?.text, 'Disponible en 01:40');
});

test('pildora de ACW: cada motivo de espera tiene su texto', () => {
  assert.equal(acwPillModel(snap({ reason: 'pause', pauseType: 'break' }), NOW)?.text, 'Esperando fin de Break');
  assert.equal(acwPillModel(snap({ reason: 'pause', pauseType: 'lunch' }), NOW)?.text, 'Esperando fin de Lunch');
  assert.equal(acwPillModel(snap({ reason: 'acw-pending', waitUntil: null }), NOW)?.text, 'Esperando al Tracker');
  assert.equal(acwPillModel(snap({ reason: 'acw-update', waitUntil: null }), NOW)?.text, 'Actualiza el Tracker');
  assert.equal(acwPillModel(snap({ paused: true }), NOW)?.text, 'Pausada por ti');
  assert.equal(acwPillModel(snap({ reason: 'starting', waitUntil: null }), NOW)?.text, 'Poniéndote disponible…');
});

test('pildora de ACW: nunca se esconde, en cada situacion dice algo corto (solo calla mientras no llega ningun dato)', () => {
  const text = (over, at = NOW) => acwPillModel(snap(over), at)?.text;
  assert.equal(text({ call: 'connected' }), 'En llamada');
  assert.equal(text({ call: 'incoming' }), 'Llamada entrante');
  assert.equal(text({ reason: 'available', waitUntil: null }), 'Disponible');
  assert.equal(text({ recording: false }), 'Registro apagado');
  assert.equal(text({ devicePassive: true }), 'Solo registro en esta PC');
  assert.equal(text({ coordinationConfirmed: false }), 'Otra PC activa');
  assert.equal(text({ portal: 'unknown' }), 'Esperando tu sesión');
  assert.equal(text({ review: true }), 'Revisa el Tracker');
  assert.equal(text({}, NOW + 60000), 'Sin datos recientes');
  assert.equal(text({ reason: 'shift-ended', waitUntil: null }), 'Fuera de turno');
  assert.equal(text({ reason: 'offline-control', waitUntil: null }), 'Esperando el botón de Propio');
  assert.equal(text({ reason: 'retry', waitUntil: null }), 'Reintentando…');
  assert.equal(text({ reason: 'pause-return-off', waitUntil: null }), 'Regreso manual');
  assert.equal(text({ reason: 'first-done', waitUntil: null }), 'Primera llamada lista');
  assert.equal(text({ reason: 'multiple-portals', waitUntil: null }), 'Varias pestañas de Propio');
  assert.equal(text({ reason: 'portal-state', waitUntil: null }), 'Revisando Propio');
  assert.equal(text({ reason: 'off', waitUntil: null }), 'Disponibilidad apagada');
  assert.equal(acwPillModel(null, NOW), null);
});

test('pildora de ACW: antes del turno dice a que hora empieza, o el aviso manual si no hay inicio automatico', () => {
  const start = iso(NOW + 3600000), d = new Date(start);
  const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  assert.equal(acwPillModel(snap({ reason: 'before-shift', waitUntil: null, startAt: start }), NOW)?.text, `Turno empieza ${hhmm} · faltan 1:00:00`);
  assert.equal(acwPillModel(snap({ reason: 'before-shift', waitUntil: null, startAt: start, options: { first: false, spacing: true, break: false, lunch: false, timed: false, minutes: 3 } }), NOW)?.text, 'Esperando inicio de turno · faltan 1:00:00');
  assert.equal(acwPillModel(snap({ reason: 'before-shift', waitUntil: null, startAt: start, options: { first: false, spacing: false, break: false, lunch: false, timed: false, minutes: 3 } }), NOW)?.text, 'Disponibilidad apagada');
});

function fakeDom(darkAttr = false) {
  const made = [];
  const mk = () => ({ style: {}, textContent: '', attrs: {}, children: [], isConnected: true, handlers: {}, addEventListener(k, f) { this.handlers[k] = f; }, setPointerCapture() {},
    setAttribute(k, v) { this.attrs[k] = v; }, append(...c) { this.children.push(...c); }, remove() { this.isConnected = false; },
    attachShadow() { const root = { append: (...c) => { this.shadowKids = c; } }; return root; } });
  const document = { body: { append: (e) => made.push(e) }, documentElement: { hasAttribute: () => darkAttr }, createElement: () => mk() };
  return { document, made };
}
function fakeApi(stored, reply) {
  const listeners = []; const sent = [];
  const api = { sent, listeners, saved: [], runtime: { sendMessage: async (m) => { sent.push(m); return reply(); } },
    storage: { local: { get: async () => stored, set: async (v) => { api.saved.push(v); } }, onChanged: { addListener: (f) => listeners.push(f), removeListener: () => {} } } };
  return api;
}
const win = { top: null, location: { origin: 'https://interpreters.propio-ls.com', pathname: '/portal/home' }, addEventListener() {} };
win.top = win;

test('pildora de ACW: se dibuja con la cuenta regresiva y desaparece al apagar el interruptor', async () => {
  const { document, made } = fakeDom(); let t = NOW; const ticks = [];
  const api = fakeApi({}, () => ({ ok: true, status: snap() }));
  const handle = installAcwPill(api, { window: win, document, setTimer: (f) => { ticks.push(f); return 1; }, clearTimer() {}, now: () => t });
  await new Promise(r => setTimeout(r, 5));
  ticks[0](); await new Promise(r => setTimeout(r, 5)); ticks[0]();
  assert.equal(api.sent[0].kind, 'acw-pill');
  const pill = made[0].shadowKids[0];
  assert.equal(pill.textContent, 'Disponible en 01:48');
  t += 5000; ticks[0]();
  assert.equal(pill.textContent, 'Disponible en 01:43');
  api.listeners[0]({ [acwPillKey]: { newValue: { enabled: false } } }, 'local');
  assert.equal(made[0].isConnected, false);
  handle.stop();
});

test('pildora de ACW: apagada de entrada no pregunta al worker ni se dibuja', async () => {
  const { document, made } = fakeDom(); const ticks = [];
  const api = fakeApi({ [acwPillKey]: { enabled: false } }, () => ({ ok: true, status: snap() }));
  installAcwPill(api, { window: win, document, setTimer: (f) => { ticks.push(f); return 1; }, clearTimer() {}, now: () => NOW });
  await new Promise(r => setTimeout(r, 5)); ticks[0]();
  assert.equal(api.sent.length, 0); assert.equal(made.length, 0);
});

test('pildora de ACW: el worker solo contesta a la pagina de Propio y el cuadro tiene su interruptor', () => {
  const worker = read('extension/propio-bridge/bridge-worker.js');
  const i = worker.indexOf("packet?.kind === 'acw-pill'");
  const body = worker.slice(i, i + 500);
  assert.ok(body.includes('sender.frameId !== 0') && body.includes('!fromPortal(sender)'));
  assert.ok(read('extension/propio-bridge/original-portal-entry.js').includes('installAcwPill(chrome'));
  const box = read('js/extension-box.js');
  assert.match(box, /'extBoxAcwPill', 'Píldora de ACW en Propio'/);
  assert.ok(box.includes(`ACW_PILL_KEY = '${acwPillKey}'`));
  assert.match(box, /\[ACW_PILL_KEY\]: \{ enabled \}/);
});

test('pildora de ACW: se arrastra, no se sale de la pantalla y la posicion se guarda', async () => {
  assert.deepEqual(acwPillClamp({ right: 20, bottom: 20 }, { width: 1000, height: 800 }, { width: 150, height: 40 }), { right: 20, bottom: 20 });
  assert.deepEqual(acwPillClamp({ right: -50, bottom: 9999 }, { width: 1000, height: 800 }, { width: 150, height: 40 }), { right: 4, bottom: 756 });
  assert.deepEqual(acwPillClamp(null, { width: 1000, height: 800 }, { width: 150, height: 40 }), { right: 20, bottom: 20 });
  const { document, made } = fakeDom(); const ticks = [];
  const api = fakeApi({}, () => ({ ok: true, status: snap() }));
  const w = Object.assign({}, win, { innerWidth: 1000, innerHeight: 800 }); w.top = w;
  installAcwPill(api, { window: w, document, setTimer: (f) => { ticks.push(f); return 1; }, clearTimer() {}, now: () => NOW });
  await new Promise(r => setTimeout(r, 5)); ticks[0](); await new Promise(r => setTimeout(r, 5)); ticks[0]();
  const pill = made[0].shadowKids[0];
  pill.handlers.pointerdown({ button: 0, clientX: 900, clientY: 700, pointerId: 1, preventDefault() {} });
  pill.handlers.pointermove({ clientX: 800, clientY: 600 });
  assert.equal(pill.style.right, '120px'); assert.equal(pill.style.bottom, '120px');
  ticks[0]();
  assert.equal(pill.style.right, '120px');
  pill.handlers.pointerup({});
  assert.deepEqual(api.saved, [{ [acwPillPosKey]: { right: 120, bottom: 120 } }]);
});

test('pildora de ACW: al abrir Propio vuelve a la posicion guardada', async () => {
  const { document, made } = fakeDom(); const ticks = [];
  const api = fakeApi({ [acwPillPosKey]: { right: 300, bottom: 150 } }, () => ({ ok: true, status: snap() }));
  const w = Object.assign({}, win, { innerWidth: 1000, innerHeight: 800 }); w.top = w;
  installAcwPill(api, { window: w, document, setTimer: (f) => { ticks.push(f); return 1; }, clearTimer() {}, now: () => NOW });
  await new Promise(r => setTimeout(r, 5)); ticks[0](); await new Promise(r => setTimeout(r, 5)); ticks[0]();
  const pill = made[0].shadowKids[0];
  assert.equal(pill.style.right, '300px'); assert.equal(pill.style.bottom, '150px');
});

test('pildora de ACW: copia tamano y color de las pildoras Calls / Minutes / Pay de Propio', () => {
  const page = { background: 'rgb(0, 188, 212)', parent: null };
  const mk = (text, styles, parent, box) => ({ children: [], textContent: text, parentElement: parent, styles, getBoundingClientRect: () => box || { height: 0 } });
  const body = mk('', { backgroundColor: 'rgb(0, 188, 212)' }, null);
  const bar = mk('', { backgroundColor: 'rgb(0, 188, 212)' }, body);
  const chip = mk('Calls: 0', {
    backgroundColor: 'rgba(0, 0, 0, 0.25)', color: 'rgb(10, 20, 30)', fontFamily: 'Poppins', fontSize: '13px', fontWeight: '500', letterSpacing: 'normal',
    borderTopLeftRadius: '14px', borderTopWidth: '0px', borderTopStyle: 'none', borderTopColor: 'rgb(0,0,0)',
    paddingTop: '4px', paddingRight: '12px', paddingBottom: '4px', paddingLeft: '12px' }, bar, { height: 28 });
  const wrapper = mk('Calls: 0 Minutes: 0', { backgroundColor: 'rgb(9, 9, 9)' }, body);
  const document = { body, querySelectorAll: () => [wrapper, bar, chip, mk('Minutes: 0', chip.styles, bar, { height: 28 })] };
  const window = { getComputedStyle: node => node.styles };
  const got = readChipStyle(window, document);
  assert.equal(got.background, 'rgb(0, 141, 159)', 'mezcla el fondo translucido con el fondo de la barra');
  assert.equal(got.height, '28px'); assert.equal(got.borderRadius, '14px'); assert.equal(got.border, 'none'); assert.deepEqual(got.padding, ['4px', '12px', '4px', '12px']);
  const pill = { style: {} }; applyChipStyle(pill, got);
  assert.equal(pill.style.padding, '4px 22px 4px 22px', 'un poco mas ancha que la pildora de Propio');
  assert.equal(pill.style.height, '28px'); assert.equal(pill.style.color, 'rgb(10, 20, 30)'); assert.equal(pill.style.boxShadow, 'none');
  assert.equal(readChipStyle(window, { body, querySelectorAll: () => [bar] }), null, 'sin pildoras de referencia usa los colores de siempre');
});

test('pildora de ACW: encuentra el fondo en el ::before, entiende color(srgb) y no toma la barra completa', () => {
  const mk = (text, styles, parent, box, pseudo) => ({ children: [], textContent: text, parentElement: parent, styles, pseudo, getBoundingClientRect: () => box });
  const body = mk('', { backgroundColor: 'rgb(255, 255, 255)' }, null, { height: 800, width: 1000 });
  const bar = mk('', { backgroundColor: 'rgb(0, 188, 212)' }, body, { height: 60, width: 900 });
  const chip = mk('Pay: $0.00', { backgroundColor: 'rgba(0, 0, 0, 0)', color: 'rgb(1, 2, 3)', fontFamily: 'x', fontSize: '13px', fontWeight: '500', letterSpacing: 'normal',
    borderTopLeftRadius: '12px', borderTopWidth: '0px', borderTopStyle: 'none', paddingTop: '2px', paddingRight: '8px', paddingBottom: '2px', paddingLeft: '8px' }, bar, { height: 26, width: 90 },
    { backgroundColor: 'color(srgb 0 0 0 / 0.2)' });
  const window = { getComputedStyle: (node, pseudo) => (pseudo === '::before' ? node.pseudo || { backgroundColor: 'rgba(0, 0, 0, 0)' } : node.styles) };
  const got = readChipStyle(window, { body, querySelectorAll: () => [chip] });
  assert.equal(got.background, 'rgb(0, 150, 170)');
  assert.equal(got.height, '26px');
  const onlyBar = mk('Calls: 0', { backgroundColor: 'rgb(9, 9, 9)' }, body, { height: 60, width: 900 });
  assert.equal(readChipStyle(window, { body, querySelectorAll: () => [onlyBar] }), null, 'una barra grande no cuenta como pildora');
});

const barChip = () => ({ textContent: 'Calls: 0', children: [], parentElement: null, isConnected: true,
  getBoundingClientRect: () => ({ left: 200, right: 280, top: 30, bottom: 60, width: 80, height: 30 }),
  styles: { backgroundColor: 'rgb(0, 150, 170)', color: 'rgb(0, 0, 0)', fontFamily: 'Poppins', fontSize: '14px', fontWeight: '500', letterSpacing: 'normal',
    borderTopLeftRadius: '15px', borderTopWidth: '0px', borderTopStyle: 'none', paddingTop: '4px', paddingRight: '10px', paddingBottom: '4px', paddingLeft: '10px' } });
async function dockedPill(stored) {
  const { document, made } = fakeDom(); const ticks = [], chip = barChip();
  document.querySelectorAll = () => [chip];
  const api = fakeApi(stored, () => ({ ok: true, status: snap() }));
  const w = Object.assign({}, win, { innerWidth: 1000, innerHeight: 800, getComputedStyle: node => node.styles }); w.top = w;
  installAcwPill(api, { window: w, document, setTimer: (f) => { ticks.push(f); return 1; }, clearTimer() {}, now: () => NOW });
  await new Promise(r => setTimeout(r, 5)); ticks[0](); await new Promise(r => setTimeout(r, 5)); ticks[0]();
  return { pill: made[0].shadowKids[0], api, ticks };
}

test('pildora de ACW: con la vista original su lugar por defecto es a la izquierda de la pildora Calls, a su misma altura', async () => {
  assert.deepEqual(acwPillDockedPos({ left: 200, bottom: 60, height: 30 }, { width: 1000, height: 800 }, { height: 30 }), { right: 810, bottom: 740 });
  const { pill } = await dockedPill({ 'propio-original-layout-v1': { enabled: true, revision: 'abcdefghijklmnop' } });
  assert.equal(pill.style.right, '810px'); assert.equal(pill.style.bottom, '755px'); // la pildora falsa no tiene alto: se centra sobre los 30 px de Calls
});

test('pildora de ACW: sin vista original se queda en la esquina; si ya la moviste, respeta tu lugar; doble clic la devuelve', async () => {
  assert.equal((await dockedPill({})).pill.style.right, '20px');
  const moved = await dockedPill({ 'propio-original-layout-v1': { enabled: true }, [acwPillPosKey]: { right: 300, bottom: 150 } });
  assert.equal(moved.pill.style.right, '300px'); assert.equal(moved.pill.style.bottom, '150px');
  let removed = null; moved.api.storage.local.remove = async (k) => { removed = k; };
  moved.pill.handlers.dblclick();
  assert.equal(removed, acwPillPosKey);
  assert.equal(moved.pill.style.right, '810px', 'tras el doble clic vuelve junto a Calls');
});

test('pildora de ACW: si a la izquierda de Calls no hay espacio, no la tapa y se queda en la esquina', async () => {
  const { document, made } = fakeDom(); const ticks = [], chip = barChip();
  chip.getBoundingClientRect = () => ({ left: 8, right: 88, top: 30, bottom: 60, width: 80, height: 30 });
  document.querySelectorAll = () => [chip];
  const api = fakeApi({ 'propio-original-layout-v1': { enabled: true } }, () => ({ ok: true, status: snap() }));
  const w = Object.assign({}, win, { innerWidth: 1000, innerHeight: 800, getComputedStyle: node => node.styles }); w.top = w;
  installAcwPill(api, { window: w, document, setTimer: (f) => { ticks.push(f); return 1; }, clearTimer() {}, now: () => NOW });
  await new Promise(r => setTimeout(r, 5)); ticks[0](); await new Promise(r => setTimeout(r, 5)); ticks[0]();
  const pill = made[0].shadowKids[0];
  assert.equal(pill.style.right, '20px'); assert.equal(pill.style.bottom, '20px');
});

test('pildora de ACW: en la V2 se dibuja y no sale en el login', async () => {
  const location = { origin: 'https://interpreters-v2.propio-ls.com', pathname: '/portal' };
  const v2 = { location, addEventListener() {} }; v2.top = v2;
  const { document, made } = fakeDom(); const ticks = []; let reason = 'offline-control';
  const api = fakeApi({}, () => ({ ok: true, status: snap({ reason, waitUntil: null }) }));
  const handle = installAcwPill(api, { window: v2, document, setTimer: (f) => { ticks.push(f); return 1; }, clearTimer() {}, now: () => NOW });
  assert.ok(handle, 'se instala en la V2');
  await new Promise(r => setTimeout(r, 5)); ticks[0]();
  assert.equal(made[0].shadowKids[0].textContent, 'Esperando el botón de Propio');
  location.pathname = '/login'; ticks[0]();
  assert.equal(made[0].isConnected, false);
  assert.equal(acwPillModel(snap({ reason: 'start-failing', waitUntil: null }), NOW).text, 'Propio no responde');
  assert.ok(read('extension/propio-bridge/v2-portal-content.js').includes('installAcwPill(chrome'));
  handle.stop();
});
