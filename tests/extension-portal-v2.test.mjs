import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBridgeWorker } from '../extension/propio-bridge/bridge-worker.js';
import { PORTAL_ORIGIN, TRACKER_ORIGIN } from '../js/propio-bridge-rules.js';

const V2 = 'https://interpreters-v2.propio-ls.com';
const root = new URL('../', import.meta.url);
// Import dinámico: sin el archivo nuevo fallan solo las pruebas que lo usan.
const observerModule = () => import('../extension/propio-bridge/v2-portal-observer.js');

// DOM mínimo: etiqueta y [atributo="valor"] con descendientes. Anota cualquier clic.
function node(tag, attrs = {}, ...children) {
  const element = { tag, attrs, parentElement: null, children: [], clicks: 0,
    getAttribute: name => attrs[name] ?? null, click() { element.clicks++; },
    get textContent() { return [attrs.text || '', ...element.children.map(child => child.textContent)].join(''); },
    all() { return element.children.flatMap(child => [child, ...child.all()]); },
    querySelectorAll(selector) {
      const parts = selector.match(/(?:\[[^\]]*\]|[^\s\[])+/g);
      const matches = (item, part) => {
        const name = part.match(/^[a-z]+/)?.[0];
        return (!name || item.tag === name) && [...part.matchAll(/\[([\w-]+)="([^"]*)"\]/g)].every(([, key, value]) => item.attrs[key] === value);
      };
      return element.all().filter(item => {
        let current = item.parentElement, index = parts.length - 2;
        if (!matches(item, parts.at(-1))) return false;
        for (; current && index >= 0; current = current.parentElement) if (matches(current, parts[index])) index--;
        return index < 0;
      });
    } };
  for (const child of children) { child.parentElement = element; element.children.push(child); }
  return element;
}
function page({ greeting = true, status = 'Offline' } = {}) {
  const span = text => node('span', { text });
  return node('body', {},
    node('header', {}, node('div', {}, ...(greeting ? [span('Welcome back,'), span('Nombre Apellido'), span('(12345)')] : [])),
      node('div', { role: 'status' }, node('div', { role: 'grid', 'aria-label': 'Interpreter status' }, node('div', { role: 'row', 'aria-label': status }))),
      node('button', { text: 'Go online' })));
}

test('V2: la sesión se reconoce por la ruta y el saludo en tres partes', async () => {
  const { readV2Observation } = await observerModule();
  const session = (path, options) => readV2Observation(page(options), path).session;
  assert.equal(session('/login'), 'logged-out');
  assert.equal(session('/portal'), 'authenticated');
  assert.equal(session('/settings'), 'authenticated');
  assert.equal(session('/job/abc-123/audio', { greeting: false }), 'authenticated');
  assert.equal(session('/portal', { greeting: false }), 'unknown');
  assert.equal(session('/'), 'unknown');
  assert.equal(session('/otra'), 'unknown');
});

test('V2: offline es verdadero solo con el estado Offline', async () => {
  const { readV2Observation } = await observerModule();
  assert.equal(readV2Observation(page(), '/portal').offline, true);
  for (const status of ['Online', 'On a call', 'Wrap up']) assert.equal(readV2Observation(page({ status }), '/portal').offline, false, status);
  assert.equal(readV2Observation(node('body'), '/portal').offline, false, 'sin estado a la vista no se asume Offline');
  assert.equal(readV2Observation(page(), '/job/abc/audio').offline, false);
});

test('V2: el observador espera estabilidad, manda solo clasificaciones fijas y no hace clic', async () => {
  const { createV2Observer } = await observerModule();
  let clock = 1000, document = page({ status: 'Online' });
  const sent = [], location = { pathname: '/portal' };
  const observer = createV2Observer({ document: { querySelectorAll: selector => document.querySelectorAll(selector) }, location,
    documentId: 'v2-document-abcdef', send: async packet => { sent.push(packet); return { ok: true }; }, now: () => clock });
  const at = async ms => { clock = 1000 + ms; await observer.sample(); };
  await at(0); await at(500); assert.equal(sent.length, 0);
  await at(750); assert.equal(sent.length, 1);
  assert.deepEqual(Object.keys(sent[0]).sort(), ['call', 'documentId', 'kind', 'observedAt', 'offline', 'session']);
  assert.equal(sent[0].kind, 'portal-observation'); assert.equal(sent[0].call, 'unknown'); assert.equal(sent[0].offline, false);
  document = page(); await at(1000); assert.equal(sent.at(-1).offline, false, 'Offline recién aparecido todavía no libera');
  await at(1750); assert.equal(sent.at(-1).offline, true);
  document = page({ status: 'Online' }); await at(1800); assert.equal(sent.at(-1).offline, false, 'en línea avisa enseguida');
  location.pathname = '/login'; const before = sent.length;
  await at(2000); assert.equal(sent.length, before);
  await at(2750); assert.equal(sent.at(-1).session, 'logged-out');
  assert.doesNotMatch(JSON.stringify(sent), /Nombre|Apellido|12345|Go online/);
  assert.equal(document.all().reduce((sum, item) => sum + item.clicks, 0), 0);
});

test('V2: manifest y armado agregan solo su content script aislado, sin CSS', () => {
  const output = mkdtempSync(join(tmpdir(), 'pst-v2-'));
  try {
    const result = spawnSync(process.execPath, ['scripts/build-extension.mjs', output], { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const manifest = JSON.parse(readFileSync(join(output, 'manifest.json'), 'utf8'));
    assert.ok(manifest.host_permissions.includes(`${V2}/*`));
    const scripts = manifest.content_scripts.filter(item => item.matches.some(match => match.startsWith(V2)));
    assert.deepEqual(scripts, [{ matches: [`${V2}/*`], js: ['v2-portal-content.js'], run_at: 'document_idle' }]);
    assert.equal(existsSync(join(output, 'v2-portal-content.js')), true);
    // El archivo armado corre en el V2 y en ningún otro origen.
    const run = origin => {
      const seen = { intervals: 0, listeners: 0 };
      const window = { location: { origin, pathname: '/login' }, addEventListener() {}, removeEventListener() {} }; window.top = window;
      vm.runInNewContext(readFileSync(join(output, 'v2-portal-content.js'), 'utf8'), { window, location: { origin, pathname: '/login' },
        document: { querySelectorAll: () => [], addEventListener() {}, removeEventListener() {} }, crypto: { randomUUID: () => 'v2-document-abcdef' },
        chrome: { runtime: { id: 'x', sendMessage: async () => ({}), onMessage: { addListener: () => seen.listeners++, removeListener() {} } },
          storage: { local: { get: async () => ({}), set: async () => {} }, onChanged: { addListener() {}, removeListener() {} } } },
        setInterval: () => { seen.intervals++; return 1; }, clearInterval() {} });
      return seen;
    };
    // Dos relojes: el observador y la píldora de ACW.
    assert.deepEqual(run(V2), { intervals: 2, listeners: 1 });
    assert.deepEqual(run(PORTAL_ORIGIN), { intervals: 0, listeners: 0 });
  } finally { rmSync(output, { recursive: true, force: true }); }
});

const scope = 'b'.repeat(64), start = Date.parse('2026-12-21T14:00:00Z');
function fixture() {
  let clock = start + 600000, serial = 0, plan = {}, broken = false, collect = () => null;
  const coordinationOwner = '22222222-2222-4222-8222-222222222222';
  const storage = { 'bridge-v1': { schema: 1, coordinationOwner } }, delivered = [], sampled = [], urls = new Map();
  const iso = value => new Date(value).toISOString();
  const api = { runtime: { id: 'v2-extension', getURL: path => 'chrome-extension://v2-extension/' + path },
    storage: { local: { get: async key => ({ [key]: structuredClone(storage[key]) }), set: async value => Object.assign(storage, structuredClone(value)) } },
    tabs: { query: async ({ url }) => {
      // «Traer de Propio» pide los dos portales en una sola consulta.
      if (Array.isArray(url)) return [...urls].filter(([, open]) => url.some(pattern => open.startsWith(pattern.slice(0, -1)))).map(([id, open]) => ({ id, url: open }));
      if (url.startsWith(TRACKER_ORIGIN)) return [{ id: 100 }];
      if (url.startsWith('chrome-extension:')) return [];
      if (broken) throw new Error('tabs unavailable');
      return [...urls].filter(([, open]) => open.startsWith(url.slice(0, -1))).map(([id, open]) => ({ id, url: open }));
    }, get: async id => ({ id, url: urls.get(id) }),
    sendMessage: async (id, packet) => {
      if (packet.kind === 'identify-tracker') return { accountScope: scope, plan: { startAt: iso(start), endAt: iso(start + 8 * 3600000), scheduledPauses: [], hasCall: false,
        automationLease: { version: 1, owner: coordinationOwner, grantedAt: iso(clock), expiresAt: iso(clock + 25000) }, ...plan } };
      if (packet.kind === 'sample-portal') { sampled.push(id); return { ok: true }; }
      if (packet.kind === 'collect-history') return collect(id, packet);
      delivered.push(packet.event); return { status: 'ok' };
    } } };
  const worker = createBridgeWorker(api, { now: () => clock, randomId: () => 'v2-event-' + String(++serial).padStart(12, '0') });
  const popup = { id: 'v2-extension', url: api.runtime.getURL('panel.html') };
  const documentId = (portal, id) => `document-${portal}-${id}-abcdef`;
  const sender = id => ({ id: 'v2-extension', frameId: 0, tab: { id }, url: urls.get(id) });
  const observe = (portal, id, session = 'authenticated', { path, ...extra } = {}) => {
    urls.set(id, (portal === 'v2' ? V2 : PORTAL_ORIGIN) + (path || (session === 'logged-out' ? '/login' : '/portal')));
    return worker.message({ kind: 'portal-observation', documentId: documentId(portal, id), observedAt: iso(clock), session,
      call: portal === 'v2' || session !== 'authenticated' ? 'unknown' : 'idle', offline: true, ...extra }, sender(id));
  };
  const send = packet => worker.message(packet, popup);
  const state = () => storage['bridge-v1'];
  return { worker, send, observe, state, delivered, sampled, urls, iso, documentId, sender, storage,
    plan: value => { plan = value; }, onCollect: fn => { collect = fn; }, advance: ms => { clock += ms; }, breakTabs: () => { broken = true; }, now: () => clock,
    shift: () => delivered.map(event => event.type).filter(type => type.startsWith('session-')),
    // Salida del V1 con el botón: aviso del clic y llegada a la página pública.
    async signOut(id) {
      assert.equal((await worker.message({ kind: 'portal-sign-out', documentId: documentId('v1', id) }, sender(id))).ok, true);
      urls.set(id, 'https://propio.com/');
      await worker.navigationCommitted({ tabId: id, frameId: 0, url: 'https://propio.com/', transitionType: 'link' });
    },
    async enable() {
      assert.equal((await send({ kind: 'pair' })).ok, true); assert.equal((await send({ kind: 'mode', mode: 'auto' })).ok, true);
      assert.equal((await send({ kind: 'prepare-first', enabled: true })).ok, true);
    } };
}

test('turno: entrar por el V2 lo inicia una sola vez y salir lo cierra', async () => {
  const f = fixture(); await f.enable();
  await f.observe('v2', 2); await f.observe('v2', 2);
  assert.deepEqual(f.shift(), ['session-start']);
  assert.equal(f.state().tabs[2].portal, 'v2');
  await f.observe('v2', 2, 'logged-out');
  assert.deepEqual(f.shift(), ['session-start', 'session-end']);
});

test('turno: el login del V2 con el V1 adentro no cierra, y salir del V1 con el V2 adentro tampoco', async () => {
  const f = fixture(); await f.enable();
  await f.observe('v1', 1);
  await f.observe('v2', 2, 'logged-out');
  assert.deepEqual(f.shift(), ['session-start']);
  await f.observe('v2', 2);
  await f.observe('v1', 1, 'logged-out', { path: '/Login' });
  assert.deepEqual(f.shift(), ['session-start']);
  await f.observe('v2', 2, 'logged-out');
  f.advance(61000); await f.observe('v2', 2, 'logged-out');
  assert.deepEqual(f.shift(), ['session-start', 'session-end'], 'al salir del último se cierra una sola vez');
});

test('turno: la salida del V1 con el botón respeta al V2 y después el V2 cierra', async () => {
  const f = fixture(); await f.enable();
  await f.observe('v1', 1); await f.observe('v2', 2);
  await f.signOut(1);
  assert.deepEqual(f.shift(), ['session-start']);
  assert.equal(f.state().tabs[1].session, 'logged-out');
  assert.equal(f.state().tabs[1].signOutPending, undefined);
  await f.observe('v2', 2, 'logged-out');
  assert.deepEqual(f.shift(), ['session-start', 'session-end']);
});

test('turno: una vista sin reconocer (recarga) sigue sosteniendo la sesión', async () => {
  const f = fixture(); await f.enable();
  await f.observe('v1', 1); await f.observe('v1', 1, 'unknown');
  await f.observe('v2', 2, 'logged-out');
  assert.equal(f.state().tabs[2].portal, 'v2');
  assert.deepEqual(f.shift(), ['session-start']);
});

test('turno: una pestaña que ya se fue a otra web no sostiene la sesión', async () => {
  const f = fixture(); await f.enable();
  await f.observe('v1', 1); await f.observe('v2', 2);
  assert.equal(f.state().tabs[2].portal, 'v2');
  f.urls.set(2, 'https://propio.com/');
  await f.observe('v1', 1, 'logged-out');
  assert.deepEqual(f.shift(), ['session-start', 'session-end']);
});

test('turno: si no se pueden consultar las pestañas no se cierra a ciegas', async () => {
  const f = fixture(); await f.enable();
  await f.observe('v1', 1); await f.observe('v2', 2);
  f.breakTabs();
  await f.observe('v1', 1, 'logged-out');
  assert.deepEqual(f.shift(), ['session-start']);
});

test('turno: tras cerrar, entrar en el /login del V2 que ya estaba abierto empieza otro', async () => {
  const f = fixture(); await f.enable();
  await f.observe('v2', 2, 'logged-out'); await f.observe('v1', 1);
  await f.observe('v1', 1, 'logged-out');
  f.advance(61000); await f.observe('v2', 2);
  assert.deepEqual(f.shift(), ['session-start', 'session-end', 'session-start']);
});

test('turno: dos pestañas del V1, salir de una deja el turno abierto', async () => {
  const f = fixture(); await f.enable();
  await f.observe('v1', 1); await f.observe('v1', 3);
  await f.signOut(1);
  assert.deepEqual(f.shift(), ['session-start']);
  await f.signOut(3);
  assert.deepEqual(f.shift(), ['session-start', 'session-end']);
});

test('turno: con una sola pestaña del V1 salir cierra como antes', async () => {
  const f = fixture(); await f.enable();
  await f.observe('v1', 1); await f.signOut(1);
  assert.deepEqual(f.shift(), ['session-start', 'session-end']);
});

test('disponibilidad: V2 en línea o en llamada no deja pulsar Start en el V1', async () => {
  for (const path of ['/portal', '/job/abc/audio']) {
    const f = fixture(); await f.enable();
    await f.observe('v2', 2, 'authenticated', { offline: false, path });
    const reply = await f.observe('v1', 1);
    assert.equal(reply.prepare, false, path);
    assert.equal(f.state().preparation.waitReason, 'multiple-portals');
  }
});

test('disponibilidad: V2 Offline junto al V1 no lo bloquea', async () => {
  const f = fixture(); await f.enable();
  await f.observe('v2', 2);
  assert.equal(f.state().tabs[2].offline, true);
  const reply = await f.observe('v1', 1);
  assert.equal(reply.prepare, true);
  assert.equal((await f.worker.message({ kind: 'confirm-automation-action', commandId: reply.commandId, documentId: f.documentId('v1', 1) }, f.sender(1))).ok, true);
});

test('disponibilidad: si el V2 pasa a Online antes de confirmar, no se confirma el clic', async () => {
  const f = fixture(); await f.enable();
  await f.observe('v2', 2);
  const reply = await f.observe('v1', 1);
  assert.equal(reply.prepare, true);
  await f.observe('v2', 2, 'authenticated', { offline: false });
  assert.equal((await f.worker.message({ kind: 'confirm-automation-action', commandId: reply.commandId, documentId: f.documentId('v1', 1) }, f.sender(1))).ok, false);
  assert.equal(f.state().preparation.waitReason, 'multiple-portals');
});

test('disponibilidad: un V2 que ya se fue del portal no bloquea', async () => {
  const f = fixture(); await f.enable();
  await f.observe('v2', 2, 'authenticated', { offline: false });
  assert.equal(f.state().tabs[2].portal, 'v2');
  f.urls.set(2, 'https://propio.com/');
  assert.equal((await f.observe('v1', 1)).prepare, true);
});

test('disponibilidad: el Stop del V1 sigue funcionando con el V2 en línea', async () => {
  const f = fixture(); await f.enable();
  await f.send({ kind: 'spacing', enabled: true, minutes: 3 });
  f.plan({ hasCall: true, lastCallEndedAt: f.iso(start), acw: { startedAt: f.iso(f.now()), observedAt: f.iso(f.now()) } });
  await f.observe('v2', 2, 'authenticated', { offline: false });
  const reply = await f.observe('v1', 1, 'authenticated', { offline: false, available: true });
  assert.equal(reply.stopCalls, true);
  assert.equal((await f.worker.message({ kind: 'confirm-automation-action', commandId: reply.commandId, documentId: f.documentId('v1', 1) }, f.sender(1))).ok, true);
});

test('V2: su observación no pide ninguna acción', async () => {
  const f = fixture(); await f.enable();
  const reply = await f.observe('v2', 2);
  assert.deepEqual([reply.prepare, reply.stopCalls, reply.historyEnabled], [false, false, true], 'solo el permiso de leer el historial');
  assert.equal(f.state().preparation.command, undefined);
});

test('V2: el worker también le pide una lectura en segundo plano', async () => {
  const f = fixture(); await f.enable();
  await f.observe('v1', 1); await f.observe('v2', 2);
  await f.worker.refreshBackground();
  assert.deepEqual(f.sampled.sort(), [1, 2]);
});

test('los pedidos del V2 a la API del portal se siguen ignorando', async () => {
  const f = fixture(); await f.enable();
  const request = async (requestId, initiator, url) => {
    f.worker.beforeRequest({ requestId, tabId: 2, method: 'POST', type: 'xmlhttprequest', initiator, timeStamp: f.now(), url,
      requestBody: { raw: [{ bytes: new TextEncoder().encode(JSON.stringify({ status: 'AV', name: 'accepted-by-local' })).buffer }] } });
    await f.worker.completed({ requestId, statusCode: 200 });
  };
  await request('1', V2, `${PORTAL_ORIGIN}/api/Interpreter/UpdateInterpreterStatus`);
  assert.equal(f.state().diagnostic, undefined);
  await request('3', PORTAL_ORIGIN, 'https://eventgw.us1.twilio.com/v4/EndpointEvents');
  assert.equal(f.state().diagnostic.requests, 1, 'control: el V1 sí se cuenta');
  assert.equal(f.state().diagnostic.last.length, 1);
});

// Cada portal admite una sola sesión: al entrar en uno, el otro cae solo al login.
// Pasado el minuto la alarma no encuentra nada pendiente.
async function stillRunning(f, label) {
  f.advance(61000); await f.worker.heartbeat(); await f.worker.flush();
  assert.deepEqual(f.shift(), ['session-start'], label);
}
const kicked = (f, portal, id) => f.observe(portal, id, 'logged-out', portal === 'v1' ? { path: '/Login' } : {});

test('cambio de portal: el viejo cae al login antes de reconocer el nuevo y el turno no se parte', async () => {
  for (const loading of [false, true]) {
    const f = fixture(); await f.enable();
    await f.observe('v1', 1); await f.observe('v2', 2, 'logged-out');
    if (loading) await f.observe('v2', 2, 'unknown');
    await kicked(f, 'v1', 1);
    f.advance(3000); await f.observe('v2', 2);
    await stillRunning(f, String(loading));
  }
});

test('cambio de portal: del nuevo al viejo tampoco se parte', async () => {
  const f = fixture(); await f.enable();
  await f.observe('v2', 2); await kicked(f, 'v1', 1);
  await kicked(f, 'v2', 2); await kicked(f, 'v2', 2);
  f.advance(3000); await f.observe('v1', 1);
  await stillRunning(f);
});

test('cambio de portal en la misma pestaña: el turno no se parte', async () => {
  const f = fixture(); await f.enable();
  await f.observe('v1', 1); await kicked(f, 'v2', 1);
  f.advance(1000); await kicked(f, 'v2', 1);
  f.advance(20000); await f.observe('v2', 1);
  await stillRunning(f);
});

test('cambio de portal: si nadie entra, el turno se cierra con la hora de la salida', async () => {
  for (const how of ['observación', 'alarma', 'pestaña cerrada']) {
    const f = fixture(); await f.enable();
    await f.observe('v1', 1); await f.observe('v2', 2, 'logged-out');
    const left = f.iso(f.now());
    await kicked(f, 'v1', 1);
    if (how === 'pestaña cerrada') { f.urls.delete(2); await f.worker.tabRemoved(2); }
    else {
      f.advance(61000);
      if (how === 'alarma') { await f.worker.heartbeat(); await f.worker.flush(); }
      else await kicked(f, 'v2', 2);
    }
    assert.deepEqual(f.shift(), ['session-start', 'session-end'], how);
    assert.equal(f.delivered.find(event => event.type === 'session-end').at, left, how);
  }
});

test('cambio de portal: entrar mucho después cierra el turno viejo y empieza otro', async () => {
  const f = fixture(); await f.enable();
  await f.observe('v1', 1); await f.observe('v2', 2, 'logged-out');
  await kicked(f, 'v1', 1);
  f.advance(2 * 3600000); await f.observe('v2', 2);
  assert.deepEqual(f.shift(), ['session-start', 'session-end', 'session-start']);
});

test('cambio de portal: una salida de hace días no manda un evento vencido ni frena la grabación', async () => {
  const f = fixture(); await f.enable();
  await f.observe('v1', 1); await f.observe('v2', 2, 'logged-out');
  await kicked(f, 'v1', 1);
  f.advance(48 * 3600000); await f.observe('v2', 2);
  assert.deepEqual(f.shift(), ['session-start', 'session-start']);
  assert.equal(f.state().mode, 'auto');
});

test('turno: cerrar mientras el V2 todavía carga no le impide empezar el siguiente', async () => {
  const f = fixture(); await f.enable();
  await f.observe('v1', 1); await f.observe('v2', 2, 'logged-out'); await f.observe('v2', 2, 'unknown');
  await f.signOut(1);
  await f.observe('v2', 2);
  assert.deepEqual(f.shift(), ['session-start', 'session-end', 'session-start']);
});

test('V2: el observador manda la llamada y repite la señal hasta que el worker la recibe', async () => {
  const { createV2Observer } = await observerModule();
  const view = { getComputedStyle: () => ({ visibility: 'visible', display: 'block' }) };
  const seen = (name, label) => ({ textContent: name, hidden: false, ownerDocument: { defaultView: view }, closest: () => null,
    getClientRects: () => [{}], getAttribute: key => key === 'aria-label' ? label ?? null : null });
  let status = 'Online', clock = 1000, ok = false;
  const document = { querySelectorAll: selector => selector.startsWith('[role="status"] [aria-label') ? [seen(status, status)] : [] };
  const location = { pathname: '/portal' }, sent = [];
  const observer = createV2Observer({ document, location, documentId: 'v2-document-abcdef', now: () => clock,
    send: async packet => { sent.push(packet); return { ok }; } });
  const run = async () => { for (let i = 0; i < 2; i++) { await observer.sample(); clock += 750; } };
  location.pathname = '/job/zzq77/audio'; status = 'Online'; location.pathname = '/portal'; await run();
  assert.equal(sent.at(-1).call, 'idle');
  location.pathname = '/job/zzq77/audio'; status = 'On a call'; await run();
  assert.equal(sent.at(-1).call, 'connected'); assert.equal(sent.at(-1).signal, 'accepted');
  await observer.sample(); assert.equal(sent.at(-1).signal, 'accepted', 'sin respuesta se repite');
  ok = true; await observer.sample(); await observer.sample(); assert.equal(sent.at(-1).signal, undefined);
  assert.doesNotMatch(JSON.stringify(sent), /zzq77/);
});

test('V2: un aviso de Twilio abre y cierra la llamada y lo que se ve en la página no la duplica', async () => {
  const f = fixture(); await f.enable();
  await f.observe('v2', 2, 'authenticated', { call: 'idle' });
  const twilio = async (requestId, name) => {
    f.worker.beforeRequest({ requestId, tabId: 2, method: 'POST', type: 'xmlhttprequest', initiator: V2, timeStamp: f.now(),
      url: 'https://eventgw.us1.twilio.com/v4/EndpointEvents', requestBody: { raw: [{ bytes: new TextEncoder().encode(JSON.stringify({ name })).buffer }] } });
    await f.worker.completed({ requestId, statusCode: 200 });
  };
  const calls = () => f.delivered.map(event => event.type).filter(type => type.startsWith('call-'));
  await twilio('1', 'accepted-by-local');
  await f.worker.flush();
  assert.deepEqual(calls(), ['call-start'], 'Twilio solo ya abre la llamada');
  f.advance(2000); await f.observe('v2', 2, 'authenticated', { path: '/job/a/audio', call: 'connected', signal: 'accepted' });
  f.advance(60000); await twilio('2', 'disconnected-by-local');
  f.advance(1000); await f.observe('v2', 2, 'authenticated', { call: 'idle', signal: 'disconnected' });
  await f.worker.flush();
  assert.deepEqual(calls(), ['call-start', 'call-end']);
});

test('V2: el latido no corta una llamada de una pestaña del V2', async () => {
  const f = fixture(); await f.enable();
  await f.observe('v2', 2, 'authenticated', { path: '/job/a/audio', call: 'connected', signal: 'accepted' });
  f.advance(10000); await f.observe('v2', 2, 'authenticated', { path: '/job/a/audio', call: 'connected' });
  await f.worker.heartbeat(); await f.worker.flush();
  assert.ok(f.state().tabs[2].active);
  assert.equal(f.delivered.filter(event => event.type === 'call-end').length, 0);
});

test('V2: la señal de fin no se pierde si en ese momento no se reconoce la sesión', async () => {
  const { createV2Observer } = await observerModule();
  const view = { getComputedStyle: () => ({ visibility: 'visible', display: 'block' }) };
  const row = label => ({ textContent: label, hidden: false, ownerDocument: { defaultView: view }, closest: () => null,
    getClientRects: () => [{}], getAttribute: key => key === 'aria-label' ? label : null });
  const hello = ['Welcome back,', 'Nombre', '(12345)'].map(textContent => ({ textContent }));
  hello[0].parentElement = { children: hello };
  let status = 'Online', greeting = true, clock = 1000;
  const document = { querySelectorAll: selector => selector === 'span' ? (greeting ? [hello[0]] : []) :
    selector.startsWith('[role="status"] [aria-label') ? [row(status)] : [] };
  const location = { pathname: '/portal' }, sent = [];
  const observer = createV2Observer({ document, location, documentId: 'v2-document-abcdef', now: () => clock,
    send: async packet => { sent.push(packet); return { ok: true }; } });
  const run = async () => { for (let i = 0; i < 3; i++) { await observer.sample(); clock += 750; } };
  await run();
  location.pathname = '/job/a/audio'; status = 'On a call'; await run();
  location.pathname = '/portal'; status = 'Wrap up'; greeting = false; await run();
  assert.equal(sent.at(-1).session, 'unknown'); assert.equal(sent.at(-1).signal, 'disconnected');
  greeting = true; await run();
  const usable = sent.filter(packet => packet.session === 'authenticated' && packet.signal === 'disconnected');
  assert.equal(usable.length, 1, 'llega una vez con la sesión reconocida');
});

const portalShown = async f => (await f.send({ kind: 'status' })).portalVersion;

test('aviso: status dice en qué portal hay sesión, o ninguno', async () => {
  const f = fixture(); await f.enable();
  assert.equal(await portalShown(f), null);
  await f.observe('v1', 1); assert.equal(await portalShown(f), 'v1');
  await f.observe('v1', 1, 'logged-out', { path: '/Login' }); assert.equal(await portalShown(f), null);
  await f.observe('v2', 2); assert.equal(await portalShown(f), 'v2');
  await f.observe('v2', 2, 'unknown'); assert.equal(await portalShown(f), 'v2', 'una recarga no lo borra');
  f.urls.set(2, 'https://propio.com/'); assert.equal(await portalShown(f), null, 'la pestaña se fue a otra web');
});

test('aviso: si los dos parecen tener sesión manda el que entró último', async () => {
  const f = fixture(); await f.enable();
  await f.observe('v1', 1); f.advance(1000);
  await f.observe('v2', 2); assert.equal(await portalShown(f), 'v2');
  f.advance(1000); await f.observe('v1', 1); assert.equal(await portalShown(f), 'v2', 'la pestaña vieja todavía no se enteró');
  await f.observe('v1', 1, 'logged-out', { path: '/Login' }); f.advance(1000);
  await f.observe('v1', 1); assert.equal(await portalShown(f), 'v1');
});

test('aviso: una pestaña que dejó de dar lecturas no cuenta', async () => {
  const f = fixture(); await f.enable();
  await f.observe('v2', 2);
  f.advance(90000); assert.equal(await portalShown(f), 'v2', 'en segundo plano las lecturas llegan espaciadas');
  f.advance(31000); assert.equal(await portalShown(f), null);
});

test('aviso: la píldora se pinta junto a la versión solo con el cuadro abierto', async () => {
  let open = false, answer = { portalVersion: 'v2' }, pill = null, tick;
  const sent = [], inserted = [], clicks = [], styles = [];
  const version = { parentNode: { insertBefore(element, next) { assert.equal(next, version); inserted.push(element); pill = element; } } };
  const document = { hidden: false, head: { appendChild: style => styles.push(style) }, createElement: () => ({ style: {}, dataset: {} }), addEventListener: (type, fn) => clicks.push([type, fn]),
    getElementById: id => ({ extBoxVersion: version, extStatusBox: { hidden: !open }, extBoxPortal: pill })[id] || null };
  vm.runInNewContext(readFileSync(new URL('extension/propio-bridge/panel-guard.js', root), 'utf8'), {
    window: { location: { search: '', origin: 'chrome-extension://v2-extension' } }, URL, URLSearchParams, document,
    chrome: { runtime: { sendMessage: async packet => { sent.push(packet.kind); if (answer instanceof Error) throw answer; return answer; } } },
    setInterval: fn => { tick = fn; return 1; }, setTimeout: fn => fn() });
  assert.equal(typeof tick, 'function', 'se revisa sola');
  assert.match(styles[0].textContent, /@media \(max-width:429px\).*flex-basis:100%/, 'en un panel angosto pasan debajo del título');
  await tick(); assert.equal(sent.length, 0, 'cerrado no pregunta'); assert.equal(pill, null);
  open = true; await tick();
  assert.equal(pill.id, 'extBoxPortal'); assert.equal(pill.textContent, 'Portal V2');
  assert.equal(pill.dataset.portal, 'v2'); assert.equal(pill.style.cssText, undefined, 'el aspecto sale de la hoja, con los colores de la app');
  for (const rule of ['v1]::before{background:var(--cyan)}', 'v2]::before{background:var(--good)}', 'none]::before{box-shadow:inset 0 0 0 1px var(--muted)}'])
    assert.ok(styles[0].textContent.includes(`#extBoxPortal[data-portal=${rule}`), rule);
  // El panel no carga tokens.css: cada color tiene que existir en app-core.css o el punto sale transparente.
  const core = readFileSync(new URL('css/app-core.css', root), 'utf8');
  for (const [, name] of styles[0].textContent.matchAll(/var\((--[a-z-]+)\)/g)) assert.ok(new RegExp(`\\s${name}\\s*:`).test(core), `${name} no existe en el panel`);
  answer = { portalVersion: 'v1' }; await tick();
  assert.equal(pill.textContent, 'Portal V1'); assert.equal(pill.dataset.portal, 'v1');
  answer = { portalVersion: null }; await tick();
  assert.equal(pill.textContent, 'Sin portal'); assert.equal(pill.dataset.portal, 'none');
  answer = { ok: false }; await tick(); assert.equal(pill.textContent, 'Sin portal', 'sin el dato no cambia');
  answer = new Error('worker'); await tick(); assert.equal(pill.textContent, 'Sin portal');
  answer = { portalVersion: 'v2' };
  const [type, onClick] = clicks[0]; assert.equal(type, 'click'); onClick(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(pill.textContent, 'Portal V2', 'al pulsar se actualiza sin esperar');
  assert.equal(inserted.length, 1);
  assert.deepEqual([...new Set(sent)], ['status']);
});

// Página con botones "visibles" y selectores con comas, para probar los clics.
function live(body) {
  for (const item of [body, ...body.all()]) {
    const one = item.querySelectorAll.bind(item);
    item.querySelectorAll = selector => selector.split(/,(?=\[|[a-z])/).flatMap(one);
    Object.assign(item, { closest: () => null, getClientRects: () => [1],
      ownerDocument: { defaultView: { getComputedStyle: () => ({ visibility: 'visible', display: 'block' }) } } });
  }
  return body;
}
const find = (body, text) => body.all().find(item => item.attrs.text === text);
function ringingDialog(...labels) {
  return node('div', { role: 'dialog' }, node('h2', { text: 'Incoming phone call' }), ...labels.map(text => node('button', { text })));
}
async function watcher(reply, collector) {
  const { createV2Observer } = await observerModule();
  const w = { clock: 1000, sent: [], body: null, listener: null };
  w.observer = createV2Observer({ location: { pathname: '/portal' }, documentId: 'v2-document-abcdef', now: () => w.clock,
    trustedClick: event => event.trusted, ...(collector ? { collector } : {}),
    document: { querySelectorAll: selector => w.body.querySelectorAll(selector), addEventListener: (type, listener) => { w.listener = listener; } },
    send: async packet => { w.sent.push(packet); return reply(packet); } });
  w.sample = async ms => { w.clock += ms; await w.observer.sample(); };
  w.press = (text, trusted) => w.listener({ trusted, target: { closest: () => find(w.body, text) } });
  return w;
}
const until = new Date(10_000_000).toISOString();

test('V2: con permiso del worker pulsa Go online, el Continue del cuadro y Go offline, nunca Accept ni Reject', async () => {
  let order = 'prepare';
  const w = await watcher(packet => packet.kind === 'portal-observation'
    ? { ok: true, [order]: true, commandId: 'command-1', authorizationUntil: until } : { ok: true, authorizationUntil: until });
  w.body = live(page());
  await w.sample(0); await w.sample(750);
  assert.equal(find(w.body, 'Go online').clicks, 1);
  const dialog = () => live(node('body', {}, ...page().children,
    node('div', { role: 'dialog' }, ...['Accept', 'Reject', 'Continue without camera', 'Continue with camera'].map(text => node('button', { text })))));
  w.body = dialog(); order = 'nada'; await w.sample(1000);
  assert.deepEqual(['Accept', 'Reject', 'Continue without camera', 'Continue with camera'].map(text => find(w.body, text).clicks), [0, 0, 0, 1]);
  const online = live(page({ status: 'Online' }));
  online.all().find(item => item.attrs.text === 'Go online').attrs.text = 'Go offline';
  w.body = online; order = 'stopCalls'; await w.sample(1000);
  assert.equal(find(w.body, 'Go offline').clicks, 1);
});

test('V2: lo que pulsa a mano pausa o reanuda y tras una llamada perdida no se vuelve a poner Online', async () => {
  const w = await watcher(() => ({ ok: true }));
  const manual = () => w.sent.filter(packet => packet.kind === 'portal-manual-availability').map(packet => packet.action);
  w.body = live(page()); await w.sample(0); await w.sample(750); await w.sample(750);
  w.press('Go online', false); assert.deepEqual(manual(), [], 'un clic de la extensión no cuenta');
  w.press('Go online', true); await Promise.resolve(); assert.deepEqual(manual(), ['start']);
  w.body = live(node('body', {}, ...page({ status: 'Online' }).children, ringingDialog('Accept', 'Reject')));
  await w.sample(1000); await w.sample(1000);
  w.body = live(page()); await w.sample(1000);
  assert.equal(w.sent.at(-1).canStart, undefined);
  await w.sample(1000);
  assert.deepEqual(manual(), ['start', 'stop']);
});

test('disponibilidad: el V2 pide Go online, se confirma y respeta la pausa manual', async () => {
  const f = fixture(); await f.enable();
  const offline = { call: 'idle', offline: true, canStart: true };
  const reply = await f.observe('v2', 2, 'authenticated', offline);
  assert.equal(reply.prepare, true);
  const confirm = { kind: 'confirm-automation-action', commandId: reply.commandId, documentId: f.documentId('v2', 2) };
  assert.equal((await f.worker.message(confirm, f.sender(2))).ok, true);
  assert.equal((await f.worker.message({ kind: 'portal-manual-availability', action: 'stop', documentId: f.documentId('v2', 2) }, f.sender(2))).ok, true);
  f.advance(16000);
  assert.equal((await f.observe('v2', 2, 'authenticated', offline)).prepare, false);
  assert.equal(f.state().preparation.waitReason, 'manual-paused');
  await f.observe('v1', 1, 'logged-out');
  assert.equal(f.state().preparation.waitReason, 'manual-paused', 'el login del V1 no pisa lo del V2');
  });

function historyPage(rows) {
  const row = cells => node('tr', {}, ...cells.map(text => node('td', { text })));
  return node('body', {}, node('table', { 'aria-label': 'Data table' },
    node('thead', {}, node('tr', {}, ...['Job Type', 'Call Date', 'Call start', 'Duration↕', 'Pay↕'].map(text => node('th', { text })))),
    node('tbody', {}, ...rows.map(row))));
}

test('V2 historial: lee la tabla, pasa la hora central a la de la PC y omite lo que no cuenta', async () => {
  const { readV2History } = await import('../extension/propio-bridge/v2-history-reader.js');
  const previous = process.env.TZ;
  process.env.TZ = 'America/Tegucigalpa';
  try {
    const found = readV2History(historyPage([
      ['Interpretation', '12/09/2026', '6:39 PM', '5 min', '$0.60'],
      ['Interpretation', '07/01/2026', '12:30 AM', '62 min', '$7.44'],
      ['Translation', '12/09/2026', '5:00 PM', '5 min', '$0.60'],
      ['Interpretation', '12/09/2026', '4:00 PM', '0 min', '$0.00'],
      ['Interpretation', '12/09/2026', 'sin hora', '5 min', '$0.60'],
      ['No data available yet'],
    ]), Date.parse('2026-12-21T18:00:00Z'));
    assert.deepEqual([found.count, found.invalid], [3, 1]);
    assert.deepEqual(found.records.map(r => [r.customerId, r.callDate, r.callStart, r.durationMin, r.pay, r.billable, r.dropped]), [
      ['V2', '12/09/2026', '6:39 PM', 5, '$0.60', 'Yes', 'No'],
      // En julio la hora central va una hora adelante de Honduras: cambia hasta el día.
      ['V2', '06/30/2026', '11:30 PM', 62, '$7.44', 'Yes', 'No'],
    ]);
    assert.equal(readV2History(node('body')), null);
  } finally {
    if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous;
  }
});

test('V2 historial: el observador manda las filas solo con permiso, una vez y sin hacer clic', async () => {
  const { createV2Observer } = await observerModule();
  const table = historyPage([['Interpretation', '12/09/2026', '6:39 PM', '5 min', '$0.60']]);
  const session = page({ status: 'Online' });
  const document = { querySelectorAll: selector => selector.startsWith('table') ? table.querySelectorAll(selector) : session.querySelectorAll(selector) };
  let clock = Date.parse('2026-12-21T18:00:00Z'), allowed = false;
  const sent = [];
  const observer = createV2Observer({ document, location: { pathname: '/portal' }, documentId: 'v2-document-abcdef', now: () => clock,
    send: async packet => { sent.push(packet); return { ok: true, historyEnabled: allowed }; } });
  const run = async times => { for (let i = 0; i < times; i++) { await observer.sample(); clock += 1000; } };
  const history = () => sent.filter(packet => packet.kind === 'portal-history');
  await run(5);
  assert.equal(history().length, 0, 'sin permiso no se lee');
  allowed = true;
  await run(5);
  assert.equal(history().length, 1);
  assert.deepEqual([history()[0].coverage, history()[0].count, history()[0].records[0].customerId], ['page', 1, 'V2']);
  assert.equal([...table.all(), ...session.all()].reduce((sum, item) => sum + item.clicks, 0), 0);
});

test('V2 historial: el worker entrega a la app las filas que vienen del V2', async () => {
  const f = fixture(); await f.enable();
  const answer = await f.observe('v2', 2);
  assert.equal(answer.historyEnabled, true);
  const day = new Date(f.now() - 86400000), two = n => String(n).padStart(2, '0');
  const record = { customerId: 'V2', callDate: `${two(day.getMonth() + 1)}/${two(day.getDate())}/${day.getFullYear()}`, callStart: '9:00 AM',
    durationMin: 5, billable: 'Yes', dropped: 'No', pay: '$0.60' };
  const result = await f.worker.message({ kind: 'portal-history', documentId: f.documentId('v2', 2), count: 1, invalid: 0, coverage: 'page', records: [record] }, f.sender(2));
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(f.delivered.filter(event => event.type === 'history-records').map(event => event.records), [[record]]);
});

test('V2 Traer: el worker pasa del V1 sin historial a la pestaña del V2', async () => {
  const f = fixture(); await f.enable();
  await f.observe('v1', 1, 'logged-out'); await f.observe('v2', 2);
  const day = new Date(f.now() - 86400000), two = n => String(n).padStart(2, '0');
  const date = `${two(day.getMonth() + 1)}/${two(day.getDate())}/${day.getFullYear()}`;
  const record = { customerId: 'V2', callDate: date, callStart: '9:00 AM', durationMin: 5, billable: 'Yes', dropped: 'No', pay: '$0.60' };
  const asked = [];
  f.onCollect((id, packet) => { asked.push([id, packet.from, packet.to]); return id === 2 ? { ok: true, records: [record], invalid: 0, total: 1, shown: [date, date] } : { ok: false, reason: 'no-history' }; });
  const result = await f.send({ kind: 'fetch-propio-history', from: date, to: date });
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(result.records, [record]);
  assert.deepEqual(asked.at(-1), [2, date, date]);
});

test('V2 Traer: mientras usa el calendario la disponibilidad no pulsa nada', async () => {
  let release;
  const w = await watcher(packet => packet.kind === 'portal-observation'
    ? { ok: true, prepare: true, commandId: 'command-1', authorizationUntil: until } : { ok: true, authorizationUntil: until },
  () => new Promise(resolve => { release = resolve; }));
  w.body = live(page());
  let running = w.observer.collect({});
  await w.sample(0); await w.sample(750);
  assert.equal(find(w.body, 'Go online').clicks, 0, 'no pulsa Go online durante Traer');
  assert.equal(w.sent.some(packet => packet.kind === 'confirm-automation-action'), false);
  release({ ok: true }); await running;
  await w.sample(1000);
  assert.equal(find(w.body, 'Go online').clicks, 1);
  const dialog = () => live(node('body', {}, ...page().children, node('div', { role: 'dialog' }, node('button', { text: 'Continue with camera' }))));
  running = w.observer.collect({});
  w.body = dialog(); await w.sample(1000);
  assert.equal(find(w.body, 'Continue with camera').clicks, 0, 'ni el Continue del cuadro');
  release({ ok: true }); await running;
  assert.deepEqual(await w.observer.collect({}), { ok: false, reason: 'portal-busy' }, 'con el cuadro a medias Traer espera');
  await w.sample(1000);
  assert.equal(find(w.body, 'Continue with camera').clicks, 1);
});

test('pildora de ACW: el worker tambien contesta a la pagina de la V2 y a ninguna otra', async () => {
  const f = fixture(); await f.enable(); await f.observe('v2', 2);
  assert.equal((await f.worker.message({ kind: 'acw-pill' }, f.sender(2)))?.ok, true);
  f.urls.set(3, 'https://example.com/');
  assert.equal(await f.worker.message({ kind: 'acw-pill' }, f.sender(3)), null);
});
