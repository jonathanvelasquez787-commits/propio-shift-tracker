import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { installV2DarkMode, v2DarkCss } from '../extension/propio-bridge/v2-dark-mode.js';

const V2 = 'https://interpreters-v2.propio-ls.com';
const read = file => fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8');

function page(origin, stored) {
  const attributes = new Set(), styles = new Set(), listeners = new Set();
  const document = {
    documentElement: { setAttribute: n => attributes.add(n), removeAttribute: n => attributes.delete(n) },
    head: { append: el => { styles.add(el); el.isConnected = true; } },
    createElement: () => { const el = { isConnected: false, remove: () => { styles.delete(el); el.isConnected = false; } }; return el; }
  };
  const window = { location: { origin }, addEventListener() {} };
  window.top = window;
  const api = { storage: { local: { get: async () => stored },
    onChanged: { addListener: f => listeners.add(f), removeListener: f => listeners.delete(f) } } };
  const change = enabled => listeners.forEach(f => f({ 'propio-dark-mode-v1': { newValue: { enabled } } }, 'local'));
  return { api, window, document, attributes, styles, change };
}

test('el modo oscuro de la V2 sigue el mismo interruptor y al apagarlo no deja nada', async () => {
  const p = page(V2, { 'propio-dark-mode-v1': { enabled: true } });
  installV2DarkMode(p.api, p);
  await Promise.resolve(); await Promise.resolve();
  assert.equal(p.attributes.has('data-pst-dark'), true);
  assert.equal([...p.styles][0].textContent, v2DarkCss);
  p.change(false);
  assert.equal(p.attributes.has('data-pst-dark'), false);
  assert.equal(p.styles.size, 0);
  p.change(true); p.change(true);
  assert.equal(p.styles.size, 1);
});

test('solo actúa en la V2, todo cuelga del interruptor y el script de la V2 lo instala', async () => {
  const p = page('https://interpreters.propio-ls.com', { 'propio-dark-mode-v1': { enabled: true } });
  assert.equal(installV2DarkMode(p.api, p), undefined);
  for (const line of v2DarkCss.split('\n')) assert.match(line, /^html\[data-pst-dark\]/);
  assert.match(v2DarkCss, /--surface-color-neutral-card:#202226/);
  assert.match(v2DarkCss, /--text-color-title:#f4f5f6/);
  assert.match(read('extension/propio-bridge/v2-portal-content.js'), /installV2DarkMode\(chrome, \{ window, document \}\)/);
});
