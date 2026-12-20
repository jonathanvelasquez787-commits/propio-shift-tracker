# open4.py con 5 años a 60/día y tema oscuro: python3 open5.py /tmp/pub_new 4.
import sys, json, time, statistics
sys.path.insert(0, '/tmp/m')
import common
common.SEED_JS=common.SEED_JS.replace('420 + 14 * k','420 + 8 * k').replace('m + 12','m + 7').replace('durationMin: 12','durationMin: 7')
from common import *
public = sys.argv[1]; n = int(sys.argv[2])
srv = Server(public); rows = []
try:
    with sync_playwright() as p:
        b = p.chromium.launch(channel='chromium'); ctx = new_context(b)
        s = seed(ctx, srv.base, 5, 60)
        s0=ctx.new_page(); s0.goto(srv.base+'/zz-seed'); s0.evaluate("(()=>{const k='propio_shift_tracker_settings_es_v1';const s=JSON.parse(localStorage.getItem(k));s.theme='dark';localStorage.setItem(k,JSON.stringify(s))})()"); s0.close()
        for i in range(n):
            pg = ctx.new_page(); t0 = time.time()
            pg.goto(srv.base + '/app.html', wait_until='commit')
            pg.wait_for_function("document.body && document.body.classList.contains('app-ready')", timeout=120000)
            ready = time.time() - t0; t1 = time.time(); pg.evaluate('1'); frozen = time.time() - t1
            rows.append(round(ready + frozen, 2)); print(json.dumps({'apertura': i + 1, 'ready': round(ready, 2), 'congelado': round(frozen, 2), 'usable': rows[-1]}), flush=True)
            time.sleep(5); pg.close()
        b.close()
finally:
    srv.close()
