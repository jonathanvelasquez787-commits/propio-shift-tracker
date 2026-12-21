# TEMPORAL (no va al repo): exporta con #exportBtn y re-importa con #importJsonFile, a AÑOS años y 50/día. Uso: python3 exp_imp50.py PUBLIC AÑOS
import sys, json, time
sys.path.insert(0, '/tmp/m')
from common import *
public = sys.argv[1]; YEARS = float(sys.argv[2]); OUT = f'/tmp/exp_{sys.argv[2]}y.json'
READ = """async () => {
  const open = n => new Promise((res, rej) => { const q = indexedDB.open(n); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
  const get = (db, s) => new Promise(res => { const r = db.transaction(s).objectStore(s).getAll(); r.onsuccess = () => res(r.result); });
  const o = {};
  try { const m = await get(await open('propio-calls-v1'), 'months'); o.calls = m.reduce((a, x) => a + (JSON.parse(x.json).length || 0), 0); } catch (e) { o.calls_err = String(e).slice(0, 80); }
  return o;
}"""
srv = Server(public); out = {'years': YEARS, 'per_day': 50}
try:
    with sync_playwright() as p:
        b = p.chromium.launch(channel='chromium')
        ctx = new_context(b); out['seed'] = seed(ctx, srv.base, YEARS, 50)
        pg = ctx.new_page(); errs = []; pg.on('pageerror', lambda e: errs.append(str(e)[:160]))
        pg.goto(srv.base + '/app.html', wait_until='commit')
        pg.wait_for_function("document.body && document.body.classList.contains('app-ready')", timeout=200000); time.sleep(3)
        out['calls_origen'] = pg.evaluate(READ).get('calls')
        t0 = time.time()
        with pg.expect_download(timeout=200000) as d: pg.evaluate("document.getElementById('exportBtn').click()")
        d.value.save_as(OUT); out['export_s'] = round(time.time() - t0, 1)
        raw = open(OUT, encoding='utf-8').read(); out['file_MiB'] = round(len(raw.encode()) / 1048576, 2)
        out['calls_en_archivo'] = len(json.loads(raw).get('calls') or [])
        ctx.close()
        print(json.dumps(out), flush=True)
        ctx = new_context(b); seed(ctx, srv.base, 1, 24)
        pg = ctx.new_page(); pg.on('pageerror', lambda e: errs.append(str(e)[:160]))
        pg.goto(srv.base + '/app.html', wait_until='commit')
        pg.wait_for_function("document.body && document.body.classList.contains('app-ready')", timeout=200000); time.sleep(3)
        out['calls_antes_import'] = pg.evaluate(READ).get('calls')
        pg.set_input_files('#importJsonFile', OUT)
        pg.wait_for_selector('#confirmModalOkBtn', state='visible', timeout=120000)
        t1 = time.time(); pg.click('#confirmModalOkBtn'); got = None
        while time.time() - t1 < 150:
            time.sleep(0.5)
            try:
                c = pg.evaluate(READ).get('calls')
                if c is not None and c >= out['calls_en_archivo']: got = c; break
            except Exception: pass
        out['import_s'] = round(time.time() - t1, 1) if got else None; out['calls_tras_import'] = got
        time.sleep(3)
        t2 = time.time(); pg.goto(srv.base + '/app.html', wait_until='commit')
        pg.wait_for_function("document.body && document.body.classList.contains('app-ready')", timeout=200000)
        out['abrir_tras_import_ready_s'] = round(time.time() - t2, 2)
        out['errors'] = errs[:4]
        print(json.dumps(out), flush=True)
        b.close()
finally:
    srv.close()
