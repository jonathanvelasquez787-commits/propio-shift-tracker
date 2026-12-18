import test from 'node:test';
import assert from 'node:assert/strict';
import { initEventStore, activeEventStore, eventStoreBroken, monthOfTimestamp, splitIntoMonths, joinMonths, parseEventMarker, UNDATED_MONTH } from '../js/event-store.js';

// IndexedDB mínima: cada transacción trabaja sobre una copia y solo se confirma si no falló (todo o nada).
function fakeIndexedDB() {
  const fake = { committed: { months: new Map(), meta: new Map() }, log: [], failWrites: false, corrupt: false, afterFirstCommit: null, transactions: 0 };
  const stores = new Set();
  const db = {
    objectStoreNames: { contains: name => stores.has(name) },
    createObjectStore: name => { stores.add(name); },
    close() {},
    onversionchange: null,
    transaction(_names, mode) {
      fake.transactions++;
      const writing = mode === 'readwrite';
      const failNow = writing && fake.failWrites;
      const draft = { months: new Map(fake.committed.months), meta: new Map(fake.committed.meta) };
      const ops = [];
      const tx = { oncomplete: null, onerror: null, onabort: null, error: null, aborted: false,
        abort() { tx.aborted = true; setTimeout(() => tx.onabort?.(), 0); },
        objectStore(name) {
          const data = draft[name];
          const run = (apply) => {
            const request = { result: undefined, error: null, onsuccess: null, onerror: null };
            queueMicrotask(() => {
              if (tx.aborted) return;
              try { request.result = apply(); request.onsuccess?.(); } catch (error) {
                request.error = error; tx.error = error; tx.aborted = true;
                request.onerror?.();
                setTimeout(() => tx.onabort?.(), 0);
              }
            });
            return request;
          };
          return {
            put: record => run(() => {
              if (failNow) throw new DOMException('sin espacio', 'QuotaExceededError');
              data.set(record.id, { ...record });
              ops.push(`put:${record.id}`);
            }),
            delete: id => run(() => { data.delete(id); ops.push(`delete:${id}`); }),
            clear: () => run(() => { data.clear(); ops.push('clear'); }),
            get: id => run(() => (data.has(id) ? { ...data.get(id) } : undefined)),
            getAll: () => run(() => [...data.values()].map(record => ({ ...record }))),
          };
        } };
      setTimeout(() => {
        if (tx.aborted) return;
        if (writing) {
          if (fake.corrupt) for (const [id, record] of draft.months) { draft.months.set(id, { ...record, json: `${record.json} ` }); break; }
          fake.committed.months = draft.months;
          fake.committed.meta = draft.meta;
          fake.log.push(ops);
        }
        tx.oncomplete?.();
        if (writing && fake.afterFirstCommit) { const hook = fake.afterFirstCommit; fake.afterFirstCommit = null; hook(); }
      }, 0);
      return tx;
    },
  };
  fake.idb = {
    open() {
      const request = { result: db, error: null, onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null };
      setTimeout(() => {
        if (!stores.size) { stores.add('months'); stores.add('meta'); request.onupgradeneeded?.(); }
        request.onsuccess?.();
      }, 0);
      return request;
    },
  };
  return fake;
}


// Eventos del más nuevo al más viejo (como setEvent) y pausas del más viejo al más nuevo (como endPause).
function makeData(months, perMonth) {
  const events = [];
  const pauseHistory = [];
  for (const month of months) {
    for (let i = 1; i <= perMonth; i++) {
      const dd = String(((i - 1) % 28) + 1).padStart(2, '0');
      const n = String(i).padStart(3, '0');
      const key = `${month.slice(5)}/${dd}/${month.slice(0, 4)}`;
      events.unshift({ id: `e-${month}-${n}`, ts: `${month}-${dd}T14:00:00.000Z`, type: 'shift', title: 'Turno iniciado', detail: '', meta: 'manual', shiftDayKey: key });
      pauseHistory.push({ id: `p-${month}-${n}`, type: 'break', startedAt: `${month}-${dd}T16:00:00.000Z`, endedAt: `${month}-${dd}T16:15:00.000Z`, shiftDayKey: key });
    }
  }
  return { events, pauseHistory };
}
const MONTH_LIST = ['2026-08', '2026-09', '2026-10', '2026-11', '2026-12'];
const lastPut = (fake) => fake.log[fake.log.length - 1];
const monthPuts = (ops) => ops.filter(op => op.startsWith('put:') && op !== 'put:state');

test('el mes sale de la fecha UTC y lo que no tiene fecha válida va al mes 1970-01', () => {
  assert.equal(monthOfTimestamp('2026-12-31T23:30:00.000Z'), '2026-12');
  assert.equal(monthOfTimestamp('2027-01-01T00:00:00.000Z'), '2027-01');
  assert.equal(monthOfTimestamp(Date.UTC(2026, 2, 5, 12)), '2026-03');
  for (const bad of [undefined, null, '', 'ayer', NaN, {}, '0001-01-01T00:00:00.000Z']) assert.equal(monthOfTimestamp(bad), UNDATED_MONTH);
  assert.match('2026-03', /^[0-9]{4}-(0[1-9]|1[0-2])$/);
});

test('repartir y juntar los meses devuelve los mismos eventos y pausas en el mismo orden', () => {
  const data = makeData(MONTH_LIST, 20);
  const months = splitIntoMonths(data.events, data.pauseHistory);
  assert.deepEqual(months.map(item => item.month), MONTH_LIST);
  assert.equal(months[0].events.length, 20);
  assert.deepEqual(joinMonths(months), data);
  const messy = { events: [...data.events, null, { id: 'sin-fecha', type: 'shift' }], pauseHistory: [...data.pauseHistory, { id: 'p-sin-fecha', type: 'lunch' }] };
  const back = joinMonths(splitIntoMonths(messy.events, messy.pauseHistory));
  assert.equal(back.events.length, messy.events.length);
  assert.equal(back.pauseHistory.length, messy.pauseHistory.length);
  assert.ok(back.events.includes(null) && back.events.some(e => e && e.id === 'sin-fecha'));
});

test('sin IndexedDB los turnos y pausas siguen en state como antes', async () => {
  const result = await initEventStore({ idb: null, marker: null, legacy: makeData(MONTH_LIST, 3) });
  assert.equal(result.mode, 'legacy');
  assert.equal(activeEventStore(), null);
  assert.equal(eventStoreBroken(), false);
  const withMarker = await initEventStore({ idb: null, marker: { idb: 1, rev: 'a', n: 2 } });
  assert.equal(withMarker.mode, 'broken');
  assert.equal(eventStoreBroken(), true);
});

test('al abrir la primera vez pasan a IndexedDB por mes, también más de 500 eventos', async () => {
  const fake = fakeIndexedDB();
  const data = makeData(MONTH_LIST, 125);
  assert.equal(data.events.length, 625);
  const result = await initEventStore({ idb: fake.idb, marker: null, legacy: data });
  assert.equal(result.mode, 'idb');
  assert.equal(result.migrated, true);
  assert.equal(result.n, 5);
  assert.equal(fake.committed.months.size, 5);
  assert.equal(activeEventStore(), result.store);
  assert.deepEqual(result.store.snapshot(), data);
  assert.ok(parseEventMarker({ idb: 1, rev: result.rev, n: result.n }));
});

test('guardar un evento nuevo escribe solo su mes', async () => {
  const fake = fakeIndexedDB();
  const data = makeData(MONTH_LIST, 10);
  const { store } = await initEventStore({ idb: fake.idb, legacy: data });
  const extra = { id: 'e-nuevo', ts: '2026-12-20T10:00:00.000Z', type: 'break', title: 'Break iniciado', detail: '', meta: 'manual' };
  store.stage({ events: [extra, ...data.events], pauseHistory: data.pauseHistory });
  await store.whenIdle();
  assert.deepEqual(monthPuts(lastPut(fake)), ['put:2026-12']);
  assert.ok(!lastPut(fake).some(op => op.startsWith('delete:') || op === 'clear'));
  store.stage({ events: [extra, ...data.events], pauseHistory: data.pauseHistory });
  await store.whenIdle();
  assert.equal(fake.log.length, 2, 'sin cambios no se escribe nada');
  assert.equal(store.snapshot().events.length, data.events.length + 1);
});

test('si se borran todos los eventos de un mes ese mes se borra', async () => {
  const fake = fakeIndexedDB();
  const data = makeData(MONTH_LIST, 5);
  const { store } = await initEventStore({ idb: fake.idb, legacy: data });
  store.stage({ events: data.events.filter(e => !e.id.startsWith('e-2026-10')), pauseHistory: data.pauseHistory.filter(p => !p.id.startsWith('p-2026-10')) });
  await store.whenIdle();
  assert.ok(lastPut(fake).includes('delete:2026-10'));
  assert.equal(fake.committed.months.size, 4);
  assert.equal(store.monthCount(), 4);
});

test('el marcador sale después de confirmar la escritura y cambia en cada guardado', async () => {
  const fake = fakeIndexedDB();
  const data = makeData(MONTH_LIST, 4);
  const { store, rev } = await initEventStore({ idb: fake.idb, legacy: data });
  const seen = [];
  store.setHooks({ writeMarker: text => seen.push({ marker: parseEventMarker(text), committed: fake.committed.months.size }) });
  store.stage({ events: data.events.slice(1), pauseHistory: data.pauseHistory });
  await store.whenIdle();
  store.stage({ events: data.events.slice(2), pauseHistory: data.pauseHistory });
  store.stage({ events: data.events.slice(3), pauseHistory: data.pauseHistory });
  await store.whenIdle();
  assert.equal(seen.length, 2, 'varios guardados seguidos dejan un solo marcador');
  assert.ok(seen[0].marker.rev !== rev && seen[1].marker.rev !== seen[0].marker.rev);
  assert.ok(seen.every(item => item.marker.n === 5 && item.committed === 5));
  assert.equal(store.rev(), seen[1].marker.rev);
});

test('al reabrir con el marcador salen los mismos eventos y pausas', async () => {
  const fake = fakeIndexedDB();
  const data = makeData(MONTH_LIST, 7);
  const first = await initEventStore({ idb: fake.idb, legacy: data });
  const again = await initEventStore({ idb: fake.idb, marker: { idb: 1, rev: first.rev, n: first.n } });
  assert.equal(again.mode, 'idb');
  assert.equal(again.markerStale, false);
  assert.deepEqual(again.store.snapshot(), data);
});

test('si el cierre llega entre lo escrito y el marcador se acepta lo escrito', async () => {
  const fake = fakeIndexedDB();
  const data = makeData(MONTH_LIST, 7);
  const first = await initEventStore({ idb: fake.idb, legacy: data });
  const newer = { events: data.events.slice(3), pauseHistory: data.pauseHistory };
  first.store.stage(newer);
  await first.store.whenIdle();
  const again = await initEventStore({ idb: fake.idb, marker: { idb: 1, rev: first.rev, n: first.n } });
  assert.equal(again.mode, 'idb');
  assert.equal(again.markerStale, true);
  assert.equal(again.rev, first.store.rev());
  assert.deepEqual(again.store.snapshot(), newer);
});

test('con marcador y base vacía no arranca y nunca devuelve cero eventos', async () => {
  const fake = fakeIndexedDB();
  const result = await initEventStore({ idb: fake.idb, marker: { idb: 1, rev: 'x', n: 3 } });
  assert.equal(result.mode, 'broken');
  assert.equal(result.store, undefined);
  assert.equal(activeEventStore(), null);
  assert.equal(eventStoreBroken(), true);
  // Base vaciada por otra cuenta pero con su propio registro: el marcador dice que hay meses, así que tampoco arranca en cero.
  const other = fakeIndexedDB();
  const first = await initEventStore({ idb: other.idb, legacy: makeData(MONTH_LIST, 3) });
  first.store.clear();
  await first.store.whenIdle();
  assert.equal(other.committed.months.size, 0);
  const emptied = await initEventStore({ idb: other.idb, marker: { idb: 1, rev: first.rev, n: first.n } });
  assert.equal(emptied.mode, 'broken');
  assert.equal(emptied.store, undefined);
  assert.equal(eventStoreBroken(), true);
});

test('un mes guardado con otra forma (por ejemplo {}) no arranca: nunca se lee como «sin historia»', async () => {
  const shapes = ['{}', '[]', 'null', '{\"month\":\"2026-08\",\"events\":[]}', '{\"month\":\"2026-09\",\"events\":[],\"pauseHistory\":[]}', '{\"month\":\"2026-08\",\"events\":{},\"pauseHistory\":[]}'];
  for (const json of shapes) {
    const fake = fakeIndexedDB();
    const first = await initEventStore({ idb: fake.idb, legacy: makeData(MONTH_LIST, 3) });
    const id = [...fake.committed.months.keys()][0];
    fake.committed.months.set(id, { id, json });
    const again = await initEventStore({ idb: fake.idb, marker: { idb: 1, rev: first.rev, n: first.n } });
    assert.equal(again.mode, 'broken', `forma ${json}`);
    assert.equal(again.store, undefined);
    assert.equal(eventStoreBroken(), true);
  }
});

test('una pestaña con los meses atrasados se reconoce por el marcador, y con guardados en curso no', async () => {
  const fake = fakeIndexedDB();
  const first = await initEventStore({ idb: fake.idb, legacy: makeData(MONTH_LIST, 4) });
  const tabA = first.store;
  const tabB = (await initEventStore({ idb: fake.idb, marker: { idb: 1, rev: first.rev, n: first.n } })).store;
  const marker = (store) => ({ idb: 1, rev: store.rev(), n: store.monthCount() });
  assert.equal(tabA.isBehind(marker(tabA)), false);
  assert.equal(tabB.isBehind(marker(tabB)), false);
  assert.equal(tabB.isBehind(null), false, 'sin marcador no hay con qué comparar');
  const next = makeData(MONTH_LIST, 5);
  tabA.stage(next);
  assert.equal(tabA.isBehind({ idb: 1, rev: 'anterior', n: 5 }), false, 'con un guardado en curso el marcador va detrás y no cuenta');
  await tabA.whenIdle();
  assert.equal(tabA.isBehind(marker(tabA)), false);
  assert.equal(tabB.isBehind(marker(tabA)), true, 'B sigue con los meses de antes: el marcador de A ya es otro');
  assert.equal(tabB.isBehind(marker(tabB)), false);
});

test('si el guardado falla avisa una vez y el siguiente guardado reescribe todo', async () => {
  const fake = fakeIndexedDB();
  const data = makeData(MONTH_LIST, 6);
  const { store } = await initEventStore({ idb: fake.idb, legacy: data });
  const failures = [];
  store.setHooks({ onFailure: error => failures.push(error) });
  fake.failWrites = true;
  const next = { events: data.events.slice(1), pauseHistory: data.pauseHistory };
  store.stage(next);
  await store.whenIdle();
  store.stage({ events: data.events.slice(2), pauseHistory: data.pauseHistory });
  await store.whenIdle();
  assert.equal(failures.length, 1);
  fake.failWrites = false;
  store.stage(next);
  await store.whenIdle();
  assert.ok(lastPut(fake).includes('clear'));
  assert.equal(fake.committed.months.size, 5);
  assert.deepEqual(store.snapshot(), next);
});

test('bajar datos de la nube es atómico: si falla quedan los meses anteriores', async () => {
  const fake = fakeIndexedDB();
  const data = makeData(MONTH_LIST, 6);
  const { store } = await initEventStore({ idb: fake.idb, legacy: data });
  const cloud = makeData(['2026-01', '2026-02'], 3);
  fake.failWrites = true;
  await assert.rejects(store.replaceAll(cloud));
  assert.deepEqual(store.snapshot(), data);
  assert.equal(fake.committed.months.size, 5);
  fake.failWrites = false;
  await store.replaceAll(cloud);
  assert.deepEqual(store.snapshot(), cloud);
  assert.equal(fake.committed.months.size, 2);
});

test('si la copia no coincide la migración se cancela y state queda intacto', async () => {
  const fake = fakeIndexedDB();
  fake.corrupt = true;
  const result = await initEventStore({ idb: fake.idb, marker: null, legacy: makeData(MONTH_LIST, 4) });
  assert.equal(result.mode, 'legacy');
  assert.equal(result.migrated, undefined);
  assert.equal(result.error.message, 'EVENT_MIGRATION_MISMATCH');
  assert.equal(activeEventStore(), null);
});

test('sin marcador ni eventos guardados lo que quedó en la base de una cuenta anterior se descarta', async () => {
  const fake = fakeIndexedDB();
  await initEventStore({ idb: fake.idb, legacy: makeData(MONTH_LIST, 4) });
  assert.equal(fake.committed.months.size, 5);
  const result = await initEventStore({ idb: fake.idb, marker: null, legacy: { events: [], pauseHistory: [] } });
  assert.equal(result.mode, 'idb');
  assert.equal(result.store.monthCount(), 0);
  assert.equal(fake.committed.months.size, 0);
  assert.deepEqual(result.store.snapshot(), { events: [], pauseHistory: [] });
});
