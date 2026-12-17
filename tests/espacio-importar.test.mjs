import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { roomFor, callsRoomNeeds, replaceRoomNeeds, hasRoomForCalls } from '../js/storage-room.js';
import { initMochiImport } from '../js/mochi-import.js';
import { confirmReplacement } from '../js/backup-recovery.js';
import { ui as realUi, translateText as realTranslate } from '../js/i18n.js';

const NO_ROOM = 'No hay espacio suficiente para importar. No se cambió nada.';
const EN_NO_ROOM = 'Not enough space to import. Nothing was changed.';

function limitedStorage(limitChars) {
  const values = new Map();
  const size = () => [...values.entries()].reduce((sum, [key, value]) => sum + key.length + value.length, 0);
  return { values,
    getItem: key => (values.has(key) ? values.get(key) : null),
    removeItem: key => { values.delete(key); },
    setItem(key, value) {
      const next = size() - (values.has(key) ? key.length + values.get(key).length : 0) + key.length + String(value).length;
      if (next > limitChars) throw new DOMException('lleno', 'QuotaExceededError');
      values.set(key, String(value));
    } };
}
const navWith = (quota, usage) => ({ storage: { estimate: async () => ({ quota, usage }) } });

test('sin espacio en localStorage o en el disco se avisa antes de importar y no se cambia nada', async () => {
  const storage = limitedStorage(1000);
  storage.setItem('estado', 'x'.repeat(900));
  assert.equal(await roomFor({ localBytes: 500 }, { storage, nav: navWith(1e9, 0) }), false);
  assert.equal(await roomFor({ localBytes: 50 }, { storage, nav: navWith(1e9, 0) }), true);
  // la clave de prueba no se queda guardada ni cambia lo que ya había
  assert.deepEqual([...storage.values.keys()], ['estado']);
  assert.equal(storage.getItem('estado').length, 900);
  assert.equal(await roomFor({ diskBytes: 5e6 }, { storage, nav: navWith(10e6, 8e6) }), false);
  assert.equal(await roomFor({ diskBytes: 1e6 }, { storage, nav: navWith(10e6, 8e6) }), true);
});

test('lo que el navegador no sabe medir no bloquea y un error raro tampoco', async () => {
  assert.equal(await roomFor({ diskBytes: 9e15 }, { storage: limitedStorage(10), nav: {} }), true);
  assert.equal(await roomFor({ diskBytes: 9e15 }, { storage: limitedStorage(10), nav: { storage: { estimate: async () => { throw new Error('no'); } } } }), true);
  assert.equal(await roomFor({ diskBytes: 9e15 }, { storage: limitedStorage(10), nav: navWith(0, 0) }), true);
  const broken = { setItem() { throw new DOMException('negado', 'SecurityError'); }, removeItem() {} };
  assert.equal(await roomFor({ localBytes: 10 }, { storage: broken, nav: {} }), true);
});

test('las cuentas de espacio cuentan las llamadas en IndexedDB o en localStorage', () => {
  const rows = Array.from({ length: 2350 }, (_, i) => ({ id: `m${i}`, pay: '0.60', startISO: '2026-11-02T13:00:00.000Z' }));
  const bytes = JSON.stringify(rows).length;
  assert.deepEqual(callsRoomNeeds(rows, { callsInLocalStorage: false }), { localBytes: 65536, diskBytes: bytes * 2 + 1048576 });
  assert.deepEqual(callsRoomNeeds(rows, { callsInLocalStorage: true }), { localBytes: bytes + 65536, diskBytes: 0 });
  const incoming = { state: { a: 'x'.repeat(1000) }, calls: rows, settings: {} };
  const current = { state: { a: 'x'.repeat(200) }, calls: rows.slice(0, 10), settings: {} };
  const inDb = replaceRoomNeeds(incoming, current, { callsInLocalStorage: false });
  assert.equal(inDb.localBytes, 800 + 65536, 'solo cuenta cuánto crecen state y ajustes en localStorage');
  assert.ok(inDb.diskBytes > bytes * 1.5, 'en disco entra el paquete nuevo y la copia de lo de ahora');
  assert.ok(replaceRoomNeeds(incoming, current, { callsInLocalStorage: true }).localBytes > bytes - 10 * 700);
});

function fakeElement() {
  const handlers = {};
  return { handlers, hidden: false, disabled: false, textContent: '', value: '', files: null,
    classList: { toggle() {}, add() {}, remove() {} },
    addEventListener(type, fn) { handlers[type] = fn; },
    click() { return handlers.click?.(); } };
}
function mochiScreen({ room, commit }) {
  const ids = ['mochiCsvFile', 'mochiPick', 'mochiPickBtn', 'mochiPreview', 'mochiActions', 'mochiImportBtn', 'mochiCancelBtn', 'mochiFileName', 'mochiCount', 'mochiRange', 'mochiTotals', 'mochiSkips', 'mochiReplaced', 'mochiBonus'];
  const els = Object.fromEntries(ids.map(id => [id, fakeElement()]));
  const doc = { getElementById: id => els[id] || null, querySelector: () => fakeElement() };
  const toasts = [], commits = [];
  const plan = { accepted: [{ call: { callDate: '12/01/2026', durationMin: 10, pay: '0.60' } }, { call: { callDate: '12/02/2026', durationMin: 12, pay: '0.60' } }],
    skippedDuplicates: [], skippedOverlaps: [], futureRows: [], diagnostics: [] };
  initMochiImport(doc, {
    parse: () => ({ missing: [], rows: [{ id: 'r1' }, { id: 'r2' }] }), plan: () => plan,
    commit: rows => { commits.push(rows); return commit ? commit(rows) : true; },
    ...(room ? { room } : {}), money: value => `$${value}`, toast: text => toasts.push(text) });
  const choose = async () => {
    els.mochiCsvFile.files = [{ name: 'mochi.csv', size: 20, arrayBuffer: async () => new TextEncoder().encode('x').buffer }];
    await els.mochiCsvFile.handlers.change();
  };
  return { els, toasts, commits, choose };
}

test('el CSV de Mochi no empieza si no hay espacio: avisa, no guarda y deja la vista previa', async () => {
  const seen = [];
  const screen = mochiScreen({ room: async rows => { seen.push(rows.length); return false; } });
  await screen.choose();
  const label = realUi`Importar ${2} llamadas`;
  assert.equal(screen.els.mochiImportBtn.textContent, label);
  await screen.els.mochiImportBtn.click();
  assert.deepEqual(seen, [2]);
  assert.deepEqual(screen.commits, [], 'no se intentó guardar nada');
  assert.deepEqual(screen.toasts, [realTranslate(NO_ROOM)]);
  assert.equal(screen.els.mochiImportBtn.textContent, label);
  assert.equal(screen.els.mochiImportBtn.disabled, false);
  assert.equal(screen.els.mochiCancelBtn.disabled, false);
  assert.equal(screen.els.mochiPreview.hidden, false, 'el archivo sigue en la vista previa');
});

test('el CSV de Mochi con espacio, o sin poder medirlo, importa como siempre', async () => {
  for (const room of [async () => true, undefined, async () => { throw new Error('no se pudo medir'); }]) {
    const screen = mochiScreen({ room });
    await screen.choose();
    await screen.els.mochiImportBtn.click();
    assert.equal(screen.commits.length, 1);
    assert.deepEqual(screen.toasts, []);
    assert.equal(screen.els.mochiPreview.hidden, true, 'al terminar vuelve a elegir archivo');
  }
});

globalThis.document = { getElementById: () => null };
const clone = value => JSON.parse(JSON.stringify(value));
const ui = (parts, ...values) => parts.reduce((out, part, i) => out + part + (values[i] ?? ''), '');

function replaceHarness({ room, preserve }) {
  let data = { state: { events: [], pauseHistory: [], game: { xp: 1 } }, calls: [{ id: 'old' }], settings: { rate: 1 } };
  const h = { messages: [], order: [], copies: [] };
  const context = { ui, translateText: text => text, escapeHtml: String, data: () => data, account: () => 'a', canPersistLocalChanges: () => true,
    appConfirm: (_message, callback) => { h.confirm = callback; },
    preserve: before => { h.order.push('copia'); return preserve ? preserve(before, h) : h.copies.push(clone(before)); },
    restore: before => { data = before; }, toast: text => h.messages.push(text), ...(room ? { room } : {}) };
  h.data = () => data;
  h.open = () => confirmReplacement(context, 'import', () => { h.order.push('cambio'); data = { ...data, calls: [{ id: 'new' }] }; return true; },
    { incoming: { state: { events: [] }, calls: [{ id: 'new' }], settings: {} } });
  return h;
}

test('restaurar un respaldo sin espacio avisa antes de copiar o cambiar nada', async () => {
  const h = replaceHarness({ room: async () => false });
  const before = clone(h.data());
  h.open();
  assert.equal(await h.confirm(), false);
  assert.deepEqual(h.messages, [NO_ROOM]);
  assert.deepEqual(h.order, [], 'ni siquiera se hizo la copia');
  assert.deepEqual(h.data(), before);
});

test('restaurar un respaldo con la copia asíncrona espera a que se guarde antes de cambiar', async () => {
  let release;
  const h = replaceHarness({ room: async () => true, preserve: () => new Promise(resolve => { release = () => { h.order.push('copia lista'); resolve('id'); }; }) });
  h.open();
  const pending = h.confirm();
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(h.order, ['copia'], 'el cambio espera');
  assert.equal(h.data().calls[0].id, 'old');
  release();
  assert.equal(await pending, true);
  assert.deepEqual(h.order, ['copia', 'copia lista', 'cambio']);
  assert.equal(h.data().calls[0].id, 'new');
});

test('si la copia asíncrona falla no se cambia nada y se dice por qué', async () => {
  const h = replaceHarness({ room: async () => true, preserve: () => Promise.reject(new Error('No hay espacio para conservar la copia anterior.')) });
  const before = clone(h.data());
  h.open();
  assert.equal(await h.confirm(), false);
  assert.deepEqual(h.order, ['copia']);
  assert.deepEqual(h.messages, ['No hay espacio para conservar la copia anterior.']);
  assert.deepEqual(h.data(), before);
});

test('si los datos cambian mientras se guarda la copia no se reemplaza nada', async () => {
  let release;
  const h = replaceHarness({ room: async () => true, preserve: () => new Promise(resolve => { release = () => resolve('id'); }) });
  h.open();
  const pending = h.confirm();
  await new Promise(resolve => setTimeout(resolve, 5));
  h.data().calls.push({ id: 'otra' });
  release();
  assert.equal(await pending, false);
  assert.deepEqual(h.order, ['copia']);
  assert.match(h.messages.at(-1), /datos cambiaron/);
});

test('sin medidor de espacio restaurar y reiniciar siguen siendo síncronos', () => {
  const h = replaceHarness({});
  h.open();
  assert.equal(h.confirm(), true);
  assert.deepEqual(h.order, ['copia', 'cambio']);
});

test('el aviso de espacio está en español e inglés y lo usan el Importar de Mochi y la restauración', () => {
  const es = JSON.parse(fs.readFileSync(new URL('../locales/es.json', import.meta.url), 'utf8'));
  const en = JSON.parse(fs.readFileSync(new URL('../locales/en.json', import.meta.url), 'utf8'));
  const key = Object.keys(es).find(k => es[k] === NO_ROOM);
  assert.ok(key, 'el texto en español está extraído');
  assert.equal(en[key], EN_NO_ROOM);
  for (const file of ['mochi-import.js', 'backup-recovery.js']) {
    assert.ok(fs.readFileSync(new URL(`../js/${file}`, import.meta.url), 'utf8').includes(`translateText('${NO_ROOM}')`), file);
  }
  const main = fs.readFileSync(new URL('../js/app-main.js', import.meta.url), 'utf8');
  assert.ok(main.includes('room: rows => hasRoomForCalls(rows,') && main.includes('room: (incoming, current) => hasRoomToReplace(incoming, current,'));
});

test('hasRoomForCalls mide con las cuentas de las llamadas nuevas', async () => {
  const rows = [{ id: 'a' }];
  assert.equal(await hasRoomForCalls(rows, { callsInLocalStorage: false }, { storage: limitedStorage(100000), nav: navWith(2e6, 0) }), true);
  assert.equal(await hasRoomForCalls(rows, { callsInLocalStorage: false }, { storage: limitedStorage(100000), nav: navWith(2e6, 1.5e6) }), false);
});
