import sys, json
sys.path.insert(0, '/tmp/m')
from common import *
BENCH = r"""
async () => {
  const open = (n, stores, create) => new Promise((res, rej) => { const q = indexedDB.open(n, create ? 1 : undefined);
    if (create) q.onupgradeneeded = () => { for (const s of stores) q.result.createObjectStore(s, { keyPath: 'id' }); };
    q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
  const commit = (db, stores, fn) => new Promise((res, rej) => { const t = performance.now(); const tx = db.transaction(stores, 'readwrite'); fn(tx); tx.oncomplete = () => res(performance.now() - t); tx.onerror = () => rej(tx.error); });
  const med = a => { const s = [...a].sort((x, y) => x - y); return Math.round(s[Math.floor(s.length / 2)] * 10) / 10; };
  const REPS = 25, out = {};
  const dbc = await open('propio-calls-v1');
  const all = await new Promise(res => { const r = dbc.transaction('calls').objectStore('calls').getAll(); r.onsuccess = () => res(r.result); });
  all.sort((a, b) => a.o - b.o);
  const calls = all.map(r => JSON.parse(r.json));
  const sample = calls[calls.length - 1];
  // (A) HOY: guardar 1 llamada nueva (put de 1 registro + meta) con 74,880 registros en la base
  let ts = [];
  for (let i = 0; i < REPS; i++) { const c = { ...sample, id: 'new' + i }; ts.push(await commit(dbc, ['calls', 'meta'], tx => { tx.objectStore('calls').put({ id: c.id, o: all.length + i, json: JSON.stringify(c) }); tx.objectStore('meta').put({ id: 'state', rev: 'r' + i, n: all.length + i + 1 }); })); }
  out.A_hoy_guardar_1_llamada_ms = med(ts);
  // (B) PROPUESTA: reescribir el mes completo (24/día y 49/día)
  const byMonth = {};
  for (const c of calls) (byMonth[c.startISO.slice(0, 7)] = byMonth[c.startISO.slice(0, 7)] || []).push(c);
  const ids = Object.keys(byMonth).sort(); const last = byMonth[ids[ids.length - 1]];
  const dbb = await open('bench-save', ['months', 'meta'], true);
  await commit(dbb, ['months', 'meta'], tx => { for (const id of ids) tx.objectStore('months').put({ id, json: JSON.stringify(byMonth[id]) }); tx.objectStore('meta').put({ id: 'state', rev: 's', n: calls.length }); });
  const month24 = byMonth[ids[ids.length - 2]];            // un mes completo a 24/día
  const month49 = month24.concat(month24.map((c, i) => ({ ...c, id: c.id + 'x' }))); // ~doble: 49/día
  out.B_llamadas_en_el_mes_24 = month24.length; out.B_llamadas_en_el_mes_49 = month49.length;
  for (const [name, arr] of [['24dia', month24], ['49dia', month49]]) {
    const st = [], cm = [];
    for (let i = 0; i < REPS; i++) { let t = performance.now(); const json = JSON.stringify(arr); st.push(performance.now() - t);
      cm.push(await commit(dbb, ['months', 'meta'], tx => { tx.objectStore('months').put({ id: 'm_' + name, json }); tx.objectStore('meta').put({ id: 'state', rev: 'r' + i, n: calls.length }); })); }
    out['B_' + name + '_armar_texto_ms'] = med(st); out['B_' + name + '_escribir_ms'] = med(cm); out['B_' + name + '_total_ms'] = Math.round((med(st) + med(cm)) * 10) / 10;
    out['B_' + name + '_KB'] = Math.round(JSON.stringify(arr).length / 1024);
  }
  return out;
}
"""
public = sys.argv[1]
srv = Server(public)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(channel='chromium')
        for rate in (1, 4):
            ctx = new_context(b); seed(ctx, srv.base, 10, 24)
            pg = ctx.new_page(); pg.goto(srv.base + '/zz-seed')
            if rate != 1: ctx.new_cdp_session(pg).send('Emulation.setCPUThrottlingRate', {'rate': rate})
            print('CPU x%d' % rate, json.dumps(pg.evaluate(BENCH)), flush=True)
            ctx.close()
        b.close()
finally:
    srv.close()
