import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { ui, translateText, translateMarkup, displayLocale } from '../js/i18n.js';
import { applySavedColors } from '../js/appearance-colors.js';
import { LANGUAGE_PREFERENCE_KEY, PENDING_LOGIN_LANGUAGE_KEY, normalizeLanguage, readLanguagePreference, saveLanguagePreference, readPendingLoginLanguage, clearPendingLoginLanguage } from '../js/language-preference.js';

const KEYS = { state: 'propio_shift_tracker_state_es_v4', calls: 'propio_shift_tracker_calls_es_v4', settings: 'propio_shift_tracker_settings_es_v1' };
// 4.2.6: importar un CSV grande guarda por trozos y cada trozo marcaba «sucio»: la subida a la nube arrancaba DOS veces a
// mitad de la importación (≈4 s de congelamiento cada una en el sandbox con 187,200 filas). Mientras dura la importación la
// subida espera y, al terminar, sube UNA sola vez. Estas pruebas cuidan: que espere, que NUNCA se quede esperando
// (contador, 10 min, subida final del traspaso de sesión) y que la app la ponga y la quite siempre (finally).

const HOLD = Symbol.for('propio.syncHold');
const syncSource = fs.readFileSync(new URL('../js/sync.js', import.meta.url), 'utf8')
  .replace(/^import .*;\r?$/gm, '')
  .replace(/\bexport (?=(?:async )?(?:function|const))/g, '')
  .replace(/^export \{ DATA_SCHEMA_VERSION \};\r?$/gm, '');
const appSource = fs.readFileSync(new URL('../js/app-main.js', import.meta.url), 'utf8');

function fakeStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return { getItem: key => (values.has(key) ? values.get(key) : null), setItem(key, value) { values.set(key, String(value)); },
    removeItem: key => { values.delete(key); }, key: i => [...values.keys()][i] ?? null, get length() { return values.size; } };
}
const makeCalls = n => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, callDate: '12/15/2026', durationMin: 10 + i, pay: '0.60' }));

function world() {
  const calls = makeCalls(20);
  const store = { mode: 'idb', reads: 0, changes: 0, count: () => calls.length, snapshotCalls() { store.reads++; return calls.map(call => ({ ...call })); },
    changeCount: () => store.changes, setHooks() {}, whenIdle: () => Promise.resolve(), stage() { return true; } };
  const storage = fakeStorage({ [KEYS.state]: '{"shiftStartedAt":null}', [KEYS.calls]: '[]', [KEYS.settings]: '{"theme":"light"}' });
  class FakeStorage { setItem(key, value) { storage.setItem(key, value); } }
  const local = new FakeStorage(); Object.assign(local, { getItem: storage.getItem, removeItem: storage.removeItem });
  const listeners = {}, timers = [], rpcs = [];
  const window = { localStorage: local, sessionStorage: fakeStorage(),
    addEventListener: (type, fn) => { (listeners[type] ||= []).push(fn); },
    dispatchEvent: event => { (listeners[event.type] || []).forEach(fn => fn(event)); return true; } };
  const client = { rpc: async (name, params) => { rpcs.push({ name, params: JSON.parse(JSON.stringify(params)) }); return { data: { updated_at: `2026-12-20T10:00:0${rpcs.length}Z` }, error: null }; } };
  const context = vm.createContext({ ui, translateText, translateMarkup, displayLocale, applySavedColors,
    LANGUAGE_PREFERENCE_KEY, PENDING_LOGIN_LANGUAGE_KEY, normalizeLanguage, readLanguagePreference, saveLanguagePreference, readPendingLoginLanguage, clearPendingLoginLanguage,
    activeCallStore: () => store, callStoreBroken: () => false, Storage: FakeStorage, CustomEvent: class { constructor(type) { this.type = type; } },
    Date, Math, JSON, Map, Set, Promise, Error, Symbol, navigator: { userAgent: 'Audit', platform: 'Audit' },
    DATA_SCHEMA_VERSION: 2, SUPABASE_URL: 'https://audit.invalid', SUPABASE_ANON_KEY: 'audit',
    window, setTimeout: (fn, ms) => { timers.push(ms); return timers.length; }, clearTimeout() {}, getSupabase: () => client });
  vm.runInContext(syncSource, context);
  const run = code => vm.runInContext(code, context);
  run("writeMeta({ userId: 'u1', lastSyncedUpdatedAt: 'T0', dirty: true }); cloudCallHashes = new Map(); cloudCallOwner = 'u1'; cloudCallRevision = 'T0';");
  return { window, run, rpcs, timers, storage };
}

test('con la importación en curso la subida espera; al terminar sube TODO en una sola subida', async () => {
  const w = world();
  w.run('holdSync()');
  for (let i = 0; i < 5; i++) assert.equal((await w.run('pushSnapshot()')).skipped, true);
  assert.equal(w.rpcs.length, 0, 'no se subió nada mientras duraba');
  w.run('releaseSync()');
  const done = await w.run('pushSnapshot()');
  assert.equal(done.ok, true);
  assert.equal(w.rpcs.length, 1, 'una sola subida');
  assert.equal(w.rpcs[0].params.p_call_upserts.length, 20, 'con todas las llamadas');
});

test('al soltar la pausa se programa la subida solo si había algo sin subir', () => {
  const w = world();
  w.run('patchLocalStorage()');
  w.run('holdSync()');
  w.window.localStorage.setItem(KEYS.settings, '{"theme":"dark"}');
  const before = w.timers.length;
  w.run('releaseSync()');
  assert.ok(w.timers.slice(before).includes(250), 'se programó la subida (espera normal de 250 ms)');
  w.run('writeMeta({ dirty: false })');
  w.run('holdSync()');
  const quiet = w.timers.length;
  w.run('releaseSync()');
  assert.equal(w.timers.length, quiet, 'sin cambios pendientes no se programa nada');
});

test('la pausa nunca se queda pegada: contador, tope de 10 minutos y subida final del traspaso', async () => {
  const w = world();
  w.run('holdSync()'); w.run('holdSync()'); w.run('releaseSync()');
  assert.equal((await w.run('pushSnapshot()')).skipped, true, 'con una pausa todavía puesta sigue esperando');
  w.run('releaseSync()'); w.run('releaseSync()');
  assert.equal(w.window[HOLD].n, 0, 'soltar de más no deja el contador negativo');

  w.run('holdSync()');
  w.window[HOLD].since = Date.now() - 11 * 60 * 1000;
  assert.equal((await w.run('pushSnapshot()')).ok, true, 'pasados 10 minutos se ignora');

  const w2 = world();
  w2.run('holdSync()');
  assert.equal((await w2.run('pushSnapshot({ final: true })')).ok, true, 'la subida final de un traspaso de sesión no espera');
});

test('la app pone la pausa antes de importar y la quita SIEMPRE (finally)', () => {
  const m = appSource.match(/commit: async \(rows, onProgress\) => \{([\s\S]*?)\n      \},/);
  assert.ok(m, 'commit de initMochiImport');
  const code = m[1];
  assert.ok(code.indexOf('holdSync()') >= 0 && code.indexOf('holdSync()') < code.indexOf('runImportSteps'), 'primero la pausa, luego importar');
  assert.match(code, /try \{[^]*runImportSteps\(\{ prepared: rows \}, onProgress\)[^]*\} finally \{ releaseSync\(\); \}/);
  assert.match(appSource, /import \{ holdSync, releaseSync,[^}]*\} from '\.\/sync\.js';/);
});
