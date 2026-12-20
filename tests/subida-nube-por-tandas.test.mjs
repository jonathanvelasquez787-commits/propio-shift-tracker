import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { ui, translateText, translateMarkup, displayLocale } from '../js/i18n.js';
import { applySavedColors } from '../js/appearance-colors.js';
import { LANGUAGE_PREFERENCE_KEY, PENDING_LOGIN_LANGUAGE_KEY, normalizeLanguage, readLanguagePreference, saveLanguagePreference, readPendingLoginLanguage, clearPendingLoginLanguage } from '../js/language-preference.js';

// Subida a la nube tras importar un CSV grande: preparar los lotes de ~187,000 llamadas (la huella de cada una y su tamaño)
// eran dos recorridos seguidos que congelaban la pantalla ≈3.5 s. Ahora hacen las MISMAS cuentas pero sueltan el hilo cada
// ≈50 ms. Estas pruebas cuidan las dos mitades: que de verdad suelte el hilo, y que lo subido sea idéntico (huellas, lotes,
// orden, errores, y qué queda pendiente si algo cambia mientras tanto). El tiempo es un reloj falso: cada huella o medida
// «cuesta» un poco, así la prueba no depende de lo rápida que sea la máquina.

const KEYS = { state: 'propio_shift_tracker_state_es_v4', calls: 'propio_shift_tracker_calls_es_v4', settings: 'propio_shift_tracker_settings_es_v1' };
const syncSource = fs.readFileSync(new URL('../js/sync.js', import.meta.url), 'utf8')
  .replace(/^import .*;\r?$/gm, '')
  .replace(/\bexport (?=(?:async )?(?:function|const))/g, '')
  .replace(/^export \{ DATA_SCHEMA_VERSION \};\r?$/gm, '');

function fakeStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return { getItem: key => (values.has(key) ? values.get(key) : null), setItem: (key, value) => { values.set(key, String(value)); },
    removeItem: key => { values.delete(key); }, key: i => [...values.keys()][i] ?? null, get length() { return values.size; } };
}

const makeCalls = (n, from = 0) => Array.from({ length: n }, (_, i) => ({ id: `c${from + i}`, callDate: '12/15/2026', durationMin: 10 + i, pay: '0.60', zeta: 1, alfa: 2 }));

function fakeCallStore(initial) {
  let calls = initial;
  const store = { mode: 'idb', changes: 0, count: () => calls.length,
    snapshotCalls: () => calls.map(call => ({ ...call })),
    set(next) { calls = next; store.changes++; },
    changeCount: () => store.changes,
    setHooks() {}, whenIdle: () => Promise.resolve(), stage() { return true; } };
  return store;
}

function world({ calls = makeCalls(5), cost = 0.02, hidden = null, scheduler = false } = {}) {
  const clock = { t: 0 };
  class FakeDate extends Date { static now() { return clock.t; } }
  const storage = fakeStorage({ [KEYS.state]: '{"shiftStartedAt":null}', [KEYS.calls]: '[]', [KEYS.settings]: '{"theme":"light"}' });
  const store = fakeCallStore(calls);
  const w = { clock, store, rpcs: [], yields: [], onYield: null, onRpc: null };
  const client = { rpc: async (name, params) => {
    w.rpcs.push({ name, params: JSON.parse(JSON.stringify(params)) });
    if (w.onRpc) w.onRpc();
    return { data: { updated_at: `2026-12-20T10:00:0${w.rpcs.length}Z` }, error: null };
  } };
  const globals = { ui, translateText, translateMarkup, displayLocale, applySavedColors,
    LANGUAGE_PREFERENCE_KEY, PENDING_LOGIN_LANGUAGE_KEY, normalizeLanguage, readLanguagePreference, saveLanguagePreference, readPendingLoginLanguage, clearPendingLoginLanguage,
    activeCallStore: () => store, callStoreBroken: () => false,
    Date: FakeDate, Math, JSON, Map, Set, Promise, Error, navigator: { userAgent: 'Audit', platform: 'Audit' },
    DATA_SCHEMA_VERSION: 2, SUPABASE_URL: 'https://audit.invalid', SUPABASE_ANON_KEY: 'audit',
    window: { localStorage: storage, sessionStorage: fakeStorage() },
    // Soltar el hilo = un mensaje de MessageChannel que llega en OTRA vuelta (de verdad cede al resto del programa).
    // Los temporizadores de reintento de sync.js no corren.
    MessageChannel: class { constructor() {
      this.port1 = { close() {}, onmessage: null };
      this.port2 = { postMessage: () => { w.yields.push(clock.t); if (w.onYield) w.onYield(); setTimeout(() => this.port1.onmessage(), 0); } };
    } },
    setTimeout: () => 1, clearTimeout() {}, getSupabase: () => client, __tick: () => { clock.t += cost; } };
  if (scheduler) globals.scheduler = { yield: () => { w.yields.push(clock.t); w.viaScheduler = (w.viaScheduler || 0) + 1; return new Promise(resolve => setTimeout(resolve, 0)); } };
  if (hidden !== null) globals.document = { hidden };
  const context = vm.createContext(globals);
  vm.runInContext(syncSource, context);
  w.context = context;
  w.run = code => vm.runInContext(code, context);
  // Cada huella (stableJson) y cada medida de tamaño (jsonbBytes) gastan un poco de reloj falso.
  w.run('{ const hash = stableJson, bytes = jsonbBytes; stableJson = value => { __tick(); return hash(value); }; jsonbBytes = value => { __tick(); return bytes(value); }; }');
  w.run("writeMeta({ userId: 'u1', lastSyncedUpdatedAt: 'T0', dirty: true }); cloudCallHashes = new Map(); cloudCallOwner = 'u1'; cloudCallRevision = 'T0';");
  w.pushed = () => w.rpcs.at(-1).params;
  return w;
}

// El cálculo de siempre (un solo recorrido sin soltar el hilo), como referencia para comparar.
const REFERENCE = `
function refBatches(upserts, deletes) {
  const batches = []; let batch = { upserts: [], deletes: [] }, bytes = 2;
  for (const call of upserts) {
    const size = jsonbBytes(call) + 2;
    if (size > 4 * 1024 * 1024) throw new Error('CALL_TOO_LARGE');
    if (bytes + size > 4 * 1024 * 1024) { batches.push(batch); batch = { upserts: [], deletes: [] }; bytes = 2; }
    batch.upserts.push(call); bytes += size;
  }
  for (const id of deletes) {
    const size = jsonbBytes(id) + 2;
    if (bytes + size > 4 * 1024 * 1024) { batches.push(batch); batch = { upserts: [], deletes: [] }; bytes = 2; }
    batch.deletes.push(id); bytes += size;
  }
  if (batch.upserts.length || batch.deletes.length || !batches.length) batches.push(batch);
  return batches;
}
const shape = batches => batches.map(b => ({ up: b.upserts.map(c => c.id), del: b.deletes }));
`;

test('con muchas llamadas la preparación de la subida suelta el hilo cada ≈50 ms y sube todo igual', async () => {
  const w = world({ calls: makeCalls(12000) });
  let immediateRan = false, ranBeforeFirstSend = null;
  setImmediate(() => { immediateRan = true; });
  w.onRpc = () => { if (ranBeforeFirstSend === null) ranBeforeFirstSend = immediateRan; };
  const result = await w.run('pushSnapshot()');
  assert.equal(result.ok, true);
  assert.ok(w.yields.length >= 8, `soltó el hilo ${w.yields.length} veces (con 12,000 llamadas y 0.02 ms por cuenta salen ≈9)`);
  assert.equal(ranBeforeFirstSend, true, 'otra tarea del programa corrió ANTES del primer envío (la pantalla no quedó congelada)');
  const slices = w.yields.map((t, i) => t - (i ? w.yields[i - 1] : 0));
  assert.ok(Math.max(...slices) < 60, `ninguna tanda pasó de ≈50 ms de trabajo seguido (la mayor: ${Math.max(...slices).toFixed(1)})`);
  // Lo subido es TODO, cada llamada una vez y en su orden original.
  const sent = w.rpcs.flatMap(r => r.params.p_call_upserts.map(call => call.id));
  assert.deepEqual(sent, makeCalls(12000).map(call => call.id));
  assert.equal(w.rpcs.at(-1).params.p_settings.theme, 'light', 'el ajuste viaja en el último envío, como siempre');
  // Y la tabla de lo que la nube ya tiene queda completa.
  assert.equal(w.run('cloudCallHashes.size'), 12000);
});

test('las huellas, los lotes y su orden son idénticos al cálculo directo (cambios, altas, bajas y lotes casi llenos)', async () => {
  const w = world();
  w.run(REFERENCE);
  const before = [...makeCalls(2500), ...Array.from({ length: 30 }, (_, i) => ({ id: `big${i}`, detail: 'x'.repeat(300000) }))];
  w.context.__before = before;
  w.run('cloudCallHashes = callDelta(__before).current');
  // Ahora: 300 cambiadas, 400 nuevas, 25 pesadas nuevas, 12 que ya no están, y las pesadas viejas iguales.
  const now = [...makeCalls(2500).map((call, i) => (i % 8 === 0 ? { ...call, durationMin: 999 } : call)), ...makeCalls(400, 5000),
    ...Array.from({ length: 18 }, (_, i) => ({ id: `big${i}`, detail: 'x'.repeat(300000) })),
    ...Array.from({ length: 25 }, (_, i) => ({ id: `new${i}`, detail: 'y'.repeat(600000) }))];
  w.context.__now = now;
  const direct = JSON.parse(w.run('(() => { const d = callDelta(__now); return JSON.stringify({ current: [...d.current], up: d.upserts.map(c => c.id), del: d.deletes, batches: shape(refBatches(d.upserts, d.deletes)) }); })()'));
  const yieldsBefore = w.yields.length;
  const sliced = JSON.parse(await w.run(`(async () => { const slicer = makeSlicer(); const d = await runSlices(callDeltaSteps(__now, slicer), slicer); const b = await syncBatches(d, null, slicer); return JSON.stringify({ current: [...d.current], up: d.upserts.map(c => c.id), del: d.deletes, batches: shape(b) }); })()`));
  assert.ok(w.yields.length > yieldsBefore, 'la versión por tandas sí soltó el hilo (si no, esto no probaría nada)');
  assert.ok(direct.batches.length >= 3 && direct.del.length === 12, 'hay varios lotes y bajas de verdad');
  assert.deepEqual(sliced.current, direct.current, 'las mismas huellas, en el mismo orden');
  assert.deepEqual(sliced.up, direct.up);
  assert.deepEqual(sliced.del, direct.del);
  assert.deepEqual(sliced.batches, direct.batches, 'los mismos lotes con las mismas llamadas en el mismo orden');
});

test('una llamada de más de 4 MiB se sigue rechazando antes de mandar nada', async () => {
  const w = world({ calls: [...makeCalls(1500), { id: 'enorme', detail: 'z'.repeat(4 * 1024 * 1024 + 10) }] });
  const result = await w.run('pushSnapshot()');
  assert.equal(result.error?.message, 'CALL_TOO_LARGE');
  assert.equal(w.rpcs.length, 0, 'no se mandó ningún lote');
  assert.equal(w.run('cloudCallHashes.size'), 0, 'y no se recuerda nada que la nube no tenga');
});

test('si las llamadas cambian mientras la subida suelta el hilo, queda pendiente y la siguiente subida las manda', async () => {
  const w = world({ calls: makeCalls(6000) });
  let edited = false;
  w.onYield = () => { if (!edited) { edited = true; w.store.set(makeCalls(6000).map(call => (call.id === 'c5999' ? { ...call, durationMin: 777 } : call))); } };
  const first = await w.run('pushSnapshot()');
  assert.equal(edited, true, 'hubo un respiro en medio de la preparación');
  assert.equal(first.ok, true);
  assert.equal(first.pending, true, 'el cambio hecho durante la preparación NO se da por subido');
  assert.equal(w.rpcs.flatMap(r => r.params.p_call_upserts).find(call => call.id === 'c5999').durationMin, 10 + 5999, 'subió lo que había al empezar');
  const second = await w.run('pushSnapshot()');
  assert.equal(second.ok, true);
  assert.equal(second.pending, false);
  assert.deepEqual(w.pushed().p_call_upserts.map(call => [call.id, call.durationMin]), [['c5999', 777]], 'la segunda sube solo esa');
});

test('una subida chica no cambia: no suelta el hilo antes de 1,024 elementos, ni en una pestaña oculta', async () => {
  const small = world({ calls: makeCalls(400), cost: 5 });
  assert.equal((await small.run('pushSnapshot()')).ok, true);
  assert.equal(small.yields.length, 0, '800 cuentas aunque cada una tarde 5 ms: ni un respiro');
  assert.equal(small.pushed().p_call_upserts.length, 400);

  // Y sigue siendo síncrono hasta el primer envío: sin promesas ni vueltas de más (otras pruebas de la nube cuentan con eso).
  const sync = world({ calls: makeCalls(50) });
  const pending = sync.run('pushSnapshot()');
  assert.equal(sync.rpcs.length, 1, 'el envío salió en la misma vuelta');
  assert.equal((await pending).ok, true);

  const hidden = world({ calls: makeCalls(6000), hidden: true });
  assert.equal((await hidden.run('pushSnapshot()')).ok, true);
  assert.equal(hidden.yields.length, 0, 'con la pestaña oculta nadie ve el congelamiento: sigue de corrido (los temporizadores ocultos se frenan)');
  assert.equal(hidden.pushed().p_call_upserts.length, 6000);

  const visible = world({ calls: makeCalls(6000), hidden: false });
  await visible.run('pushSnapshot()');
  assert.ok(visible.yields.length >= 3, 'visible sí suelta el hilo');
});

test('usa scheduler.yield si el navegador lo tiene, y sin ningún mecanismo de respiro sigue de corrido como siempre', async () => {
  const modern = world({ calls: makeCalls(6000), scheduler: true });
  assert.equal((await modern.run('pushSnapshot()')).ok, true);
  assert.ok(modern.viaScheduler >= 3 && modern.yields.length === modern.viaScheduler, 'todos los respiros fueron con scheduler.yield');

  const bare = world({ calls: makeCalls(6000) });
  bare.context.MessageChannel = undefined;
  const result = await bare.run('pushSnapshot()');
  assert.equal(result.ok, true);
  assert.equal(bare.yields.length, 0, 'sin scheduler ni MessageChannel no hay respiros (ni esperas que nunca terminan)');
  assert.deepEqual(bare.pushed().p_call_upserts.map(call => call.id), makeCalls(6000).map(call => call.id));
});
