import sys, json, time
sys.path.insert(0, '/tmp/m')
from common import *
srv = Server('/tmp/repo/public'); out = {}
READ = """async () => {
  const open = n => new Promise((res, rej) => { const q = indexedDB.open(n); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
  const get = (db, s) => new Promise(res => { const r = db.transaction(s).objectStore(s).getAll(); r.onsuccess = () => res(r.result); });
  const o = {};
  try { const m = await get(await open('propio-calls-v1'), 'months'); o.call_months = m.length; o.calls = m.reduce((a, x) => a + (JSON.parse(x.json).length || 0), 0); } catch (e) { o.calls_err = String(e).slice(0, 80); }
  try { const m = await get(await open('propio-events-v1'), 'months'); o.event_months = m.length; o.events = m.reduce((a, x) => a + (JSON.parse(x.json).events || []).length, 0); } catch (e) { o.events_err = String(e).slice(0, 80); }
  const st = JSON.parse(localStorage.getItem('propio_shift_tracker_state_es_v4') || '{}');
  o.state_has_inline_events = (st.events || []).length; o.state_marker = st.eventStore || null;
  return o;
}"""
try:
    with sync_playwright() as p:
        b = p.chromium.launch(channel='chromium'); ctx = new_context(b)
        seed(ctx, srv.base, 1, 24)
        pg = ctx.new_page(); logs = []
        pg.on('pageerror', lambda e: logs.append(str(e)[:200]))
        pg.goto(srv.base + '/app.html', wait_until='commit')
        pg.wait_for_function("document.body && document.body.classList.contains('app-ready')", timeout=120000)
        time.sleep(3)
        out['antes'] = pg.evaluate(READ); print(out['antes'], flush=True)
        pg.set_input_files('#importJsonFile', '/tmp/export10y.json')
        seen = set(); t0 = time.time(); clicked = False
        while time.time() - t0 < 100:
            txt = pg.evaluate("[...document.querySelectorAll('.toast, [role=status], [role=alert], #toast, .modal, #confirmModal')].map(e => e.innerText.trim().replace(/\\s+/g,' ').slice(0,260)).filter(Boolean)")
            for x in txt:
                if x not in seen: seen.add(x); print('  VISTO:', x, flush=True)
            if not clicked and pg.locator('#confirmModalOkBtn').is_visible():
                pg.click('#confirmModalOkBtn'); clicked = True; print('  clic Restaurar datos', flush=True); t1 = time.time()
            if clicked and time.time() - t1 > 25: break
            time.sleep(1)
        out['confirm_clicked'] = clicked
        out['despues'] = pg.evaluate(READ); print(out['despues'], flush=True)
        pg.goto(srv.base + '/app.html', wait_until='commit')
        try:
            pg.wait_for_function("document.body && document.body.classList.contains('app-ready')", timeout=120000)
            time.sleep(3); out['tras_recargar'] = pg.evaluate(READ)
        except Exception as e: out['recargar_error'] = str(e)[:150]
        out['errors'] = logs[:5]
        print(json.dumps(out), flush=True)
        b.close()
finally:
    srv.close()
