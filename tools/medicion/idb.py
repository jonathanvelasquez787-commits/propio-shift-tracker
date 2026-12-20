import sys, json
sys.path.insert(0, '/tmp/m')
from common import *
BENCH = r"""
async () => {
  const open = n => new Promise((res, rej) => { const q = indexedDB.open(n); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
  const out = {};
  const dbc = await open('propio-calls-v1'), dbe = await open('propio-events-v1');
  const req = (db, store, fn) => new Promise(res => { const t = performance.now(); const tx = db.transaction(store, 'readonly'); const r = fn(tx.objectStore(store)); r.onsuccess = () => res([performance.now() - t, r.result]); });
  let recs;
  for (let i = 0; i < 3; i++) { const [t, r] = await req(dbc, 'calls', s => s.getAll()); out['calls_getAll_' + (i + 1) + '_ms'] = Math.round(t); recs = r; }
  out.calls_n = recs.length; out.calls_json_MB = +(recs.reduce((a, r) => a + r.json.length, 0) / 1048576).toFixed(1);
  const [tk] = await req(dbc, 'calls', s => s.getAllKeys()); out.calls_getAllKeys_ms = Math.round(tk);
  let t = performance.now(); recs.sort((a, b) => a.o - b.o); out.calls_sort_ms = Math.round(performance.now() - t);
  t = performance.now(); const parsed = recs.map(r => JSON.parse(r.json)); out.calls_JSONparse_all_ms = Math.round(performance.now() - t);
  for (let i = 0; i < 2; i++) { const [te, ev] = await req(dbe, 'months', s => s.getAll()); out['months_getAll_' + (i + 1) + '_ms'] = Math.round(te); out.months_n = ev.length; out.months_json_MB = +(ev.reduce((a, r) => a + r.json.length, 0) / 1048576).toFixed(1);
    if (i === 1) { t = performance.now(); ev.forEach(r => JSON.parse(r.json)); out.months_JSONparse_ms = Math.round(performance.now() - t); } }
  return out;
}
"""
public = sys.argv[1]
srv = Server(public)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(channel='chromium'); ctx = new_context(b)
        s = seed(ctx, srv.base, 10, 24)
        pg = ctx.new_page(); pg.goto(srv.base + '/zz-seed')
        print(json.dumps(pg.evaluate(BENCH), indent=1), flush=True)
        b.close()
finally:
    srv.close()
