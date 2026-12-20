import sys, json
sys.path.insert(0, '/tmp/m')
from common import *
BENCH = r"""
async () => {
  const open = (n, stores, create) => new Promise((res, rej) => { const q = indexedDB.open(n, create ? 1 : undefined);
    if (create) q.onupgradeneeded = () => { for (const s of stores) q.result.createObjectStore(s, { keyPath: 'id' }); };
    q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
  const done = tx => new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
  const out = {};
  const dbc = await open('propio-calls-v1');
  const all = await new Promise(res => { const r = dbc.transaction('calls').objectStore('calls').getAll(); r.onsuccess = () => res(r.result); });
  all.sort((a, b) => a.o - b.o);
  const calls = all.map(r => JSON.parse(r.json));
  // trozos por mes (como los turnos): 121 registros
  const byMonth = {};
  for (const c of calls) { const k = c.startISO.slice(0, 7); (byMonth[k] = byMonth[k] || []).push(c); }
  const ids = Object.keys(byMonth).sort(); out.chunks = ids.length;
  const bench = await open('bench-chunks', ['asString', 'asObjects'], true);
  const tx = bench.transaction(['asString', 'asObjects'], 'readwrite');
  for (const id of ids) { tx.objectStore('asString').put({ id, json: JSON.stringify(byMonth[id]) }); tx.objectStore('asObjects').put({ id, calls: byMonth[id] }); }
  await done(tx);
  const read = store => new Promise(res => { const t = performance.now(); const r = bench.transaction(store).objectStore(store).getAll(); r.onsuccess = () => res([performance.now() - t, r.result]); });
  for (let i = 1; i <= 3; i++) {
    const [t1, a] = await read('asString'); const t = performance.now(); let n = 0; for (const x of a) n += JSON.parse(x.json).length; out['A_mes_como_texto_getAll_' + i + '_ms'] = Math.round(t1); out['A_parse_ms_' + i] = Math.round(performance.now() - t); out.A_n = n;
    const [t2, b] = await read('asObjects'); out['B_mes_como_objetos_getAll_' + i + '_ms'] = Math.round(t2); out.B_n = b.reduce((s, x) => s + x.calls.length, 0);
  }
  return out;
}
"""
srv = Server(sys.argv[1])
try:
    with sync_playwright() as p:
        b = p.chromium.launch(channel='chromium'); ctx = new_context(b)
        seed(ctx, srv.base, 10, 24)
        pg = ctx.new_page(); pg.goto(srv.base + '/zz-seed')
        print(json.dumps(pg.evaluate(BENCH), indent=1), flush=True)
        b.close()
finally:
    srv.close()
