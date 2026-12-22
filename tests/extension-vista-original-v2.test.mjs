import test from 'node:test';
import assert from 'node:assert/strict';
import { initExtensionBox } from '../js/extension-box.js';

const AVISO = 'Solo funciona en el Portal V1.';
const NOTA = 'Muestra el diseño de siempre cuando Propio lo permite.';
const LAYOUT_KEY = 'propio-original-layout-v1';

function node(tag) {
  const listeners = {};
  return {
    tag, id: '', className: '', textContent: '', hidden: false, children: [], dataset: {}, style: {},
    classList: { add() {}, toggle() {} },
    append(...items) { this.children.push(...items); }, replaceChildren(...items) { this.children = items; },
    setAttribute() {}, getAttribute() { return null; }, removeAttribute() {},
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    async fire(type) { for (const fn of listeners[type] || []) await fn(); },
    getBoundingClientRect() { return { bottom: 0 }; },
  };
}

// Abre el cuadro con el portal indicado; devuelve el interruptor, su nota y lo que se guardó.
async function cuadro(t, { portal, enabled = false }) {
  // Lo que «Qué hará la extensión ahora» le pide a la ventana del navegador.
  const restore = [];
  let box = null;
  t.after(() => { box?.stop(); restore.forEach(undo => undo()); });
  for (const [name, value] of Object.entries({ addEventListener() {}, removeEventListener() {}, MutationObserver: class { observe() {} disconnect() {} } })) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    restore.push(() => { if (before) Object.defineProperty(globalThis, name, before); else delete globalThis[name]; });
  }
  const made = [], anchor = { parentNode: { insertBefore() {} } };
  const doc = {
    hidden: false, activeElement: null, body: node('body'),
    createElement(tag) { const n = node(tag); made.push(n); return n; },
    createTextNode: () => node('#text'),
    getElementById: id => id === 'higherRateHeaderBtn' ? anchor : made.find(n => n.id === id) || null,
  };
  const saved = [], now = { portal };
  const chromeApi = {
    runtime: { sendMessage: async () => ({ ok: true, portalVersion: now.portal }), getManifest: () => ({ version: '1.0.0' }) },
    storage: { local: {
      get: async () => ({ [LAYOUT_KEY]: { enabled, revision: 'r1' } }),
      set: async value => { if (value[LAYOUT_KEY]) saved.push(value[LAYOUT_KEY].enabled); },
    } },
  };
  box = initExtensionBox(doc, chromeApi, { protocol: 'chrome-extension:', search: '' });
  const settle = async () => { await box.refresh(); await new Promise(resolve => setTimeout(resolve, 0)); };
  await settle();
  const input = doc.getElementById('extBoxOriginalLayout');
  const note = made.find(n => n.tag === 'label' && n.children.some(c => c.children?.includes(input))).children[0].children[1];
  const touch = async () => { input.checked = !input.checked; await input.fire('change'); };
  return { input, note, saved, touch, settle, now };
}

test('vista original: en el Portal V2 el toque no la cambia y sale el aviso', async t => {
  const c = await cuadro(t, { portal: 'v2' });
  assert.equal(c.note.textContent, NOTA);
  await c.touch();
  assert.equal(c.input.checked, false);
  assert.equal(c.note.textContent, AVISO);
  assert.equal(c.note.className, 'is-warn');
  assert.deepEqual(c.saved, []);
  await c.settle();
  assert.equal(c.note.textContent, AVISO);
});

test('vista original: si ya estaba encendida, en el Portal V2 se ve el aviso y se conserva', async t => {
  const c = await cuadro(t, { portal: 'v2', enabled: true });
  assert.equal(c.input.checked, true);
  assert.equal(c.note.textContent, AVISO);
  await c.touch();
  assert.equal(c.input.checked, true);
  assert.deepEqual(c.saved, []);
});

test('vista original: en el Portal V1 se guarda como siempre', async t => {
  const c = await cuadro(t, { portal: 'v1' });
  await c.touch();
  assert.deepEqual(c.saved, [true]);
  assert.notEqual(c.note.textContent, AVISO);
});

test('vista original: sin portal abierto se guarda como siempre', async t => {
  const c = await cuadro(t, { portal: null });
  await c.touch();
  assert.deepEqual(c.saved, [true]);
  assert.notEqual(c.note.textContent, AVISO);
});

test('vista original: al volver al Portal V1 el aviso se quita', async t => {
  const c = await cuadro(t, { portal: 'v2' });
  await c.touch();
  c.now.portal = 'v1';
  await c.settle();
  assert.equal(c.note.textContent, NOTA);
  assert.equal(c.note.className, '');
});
