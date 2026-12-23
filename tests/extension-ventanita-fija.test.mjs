import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';

const read = path => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const manifest = JSON.parse(read('extension/propio-bridge/manifest.json'));

test('ventanita fija: Chrome mide una pagina quieta y la app va en un marco del mismo tamaño', () => {
  assert.equal(manifest.action.default_popup, 'ventanita.html');
  const page = read('extension/propio-bridge/ventanita.html');
  assert.match(page, /<iframe src="panel\.html\?popup=1"[^>]*\bautofocus\b/);
  assert.match(page, /html,body\{margin:0;width:515px;height:600px;overflow:hidden/);
  assert.match(page, /iframe\{display:block;width:515px;height:600px;border:0\}/);
  // Nada que cambie de tamaño: sin scripts ni reglas que dependan del ancho.
  assert.doesNotMatch(page, /<script|<link|@media[^{]*width|animation|transition/);
  assert.match(read('scripts/build-extension.mjs'), /'ventanita\.html'/);
});

function runBridge({ protocol, origin, framed }) {
  const listeners = [];
  const window = { postMessage() {}, addEventListener: name => listeners.push(name), removeEventListener() {} };
  window.top = framed ? {} : window;
  vm.runInNewContext(read('extension/propio-bridge/tracker-content.js'), {
    window, location: { protocol, origin }, document: { addEventListener() {}, removeEventListener() {} },
    chrome: { runtime: { id: 'x', sendMessage: async () => null, onMessage: { addListener() {}, removeListener() {} } } },
    setInterval: () => 1, clearInterval() {}, setTimeout: () => 1, clearTimeout() {},
  });
  return listeners.includes('message');
}

test('ventanita fija: el puente corre dentro del marco de la extension y en ningun marco de la web', () => {
  const extension = { protocol: 'chrome-extension:', origin: 'chrome-extension://x' };
  const web = { protocol: 'https:', origin: 'https://propio-shift-tracker.vercel.app' };
  assert.equal(runBridge({ ...extension, framed: true }), true);
  assert.equal(runBridge({ ...extension, framed: false }), true);
  assert.equal(runBridge({ ...web, framed: false }), true);
  assert.equal(runBridge({ ...web, framed: true }), false);
});

function runGuard({ framed }) {
  const closed = [];
  const window = { location: { search: '', origin: 'chrome-extension://x' }, close: () => closed.push('marco') };
  window.top = framed ? { close: () => closed.push('ventanita') } : window;
  vm.runInNewContext(read('extension/propio-bridge/panel-guard.js'), { window, URL, URLSearchParams });
  window.close();
  return closed;
}

test('ventanita fija: cerrar desde la app cierra la ventanita entera y no solo el marco', () => {
  assert.deepEqual(runGuard({ framed: true }), ['ventanita']);
  assert.deepEqual(runGuard({ framed: false }), ['marco']);
});
