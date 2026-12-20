# expimp.py con ritmo de 60/día (paso 8 min, 7 min): python3 expimp2.py AÑOS RUTA.json (exporta con el botón #exportBtn de la app).
import sys, json, time
sys.path.insert(0, '/tmp/m')
import common
common.SEED_JS=common.SEED_JS.replace('420 + 14 * k','420 + 8 * k').replace('m + 12','m + 7').replace('durationMin: 12','durationMin: 7')
from common import *
YEARS=float(sys.argv[1]); OUT=sys.argv[2]
srv = Server('/tmp/pub_new'); out = {}
try:
    with sync_playwright() as p:
        b = p.chromium.launch(channel='chromium'); ctx = new_context(b)
        out['seed'] = seed(ctx, srv.base, YEARS, 60); print(out['seed'], flush=True)
        pg = ctx.new_page(); logs = []
        pg.on('pageerror', lambda e: logs.append(str(e)[:200]))
        pg.goto(srv.base + '/app.html', wait_until='commit')
        pg.wait_for_function("document.body && document.body.classList.contains('app-ready')", timeout=120000)
        time.sleep(3)
        t0 = time.time()
        with pg.expect_download(timeout=120000) as d:
            pg.evaluate("document.getElementById('exportBtn').click()")
        path = d.value.path(); dl = d.value
        dl.save_as(OUT)
        out['export_s'] = round(time.time() - t0, 1)
        raw = open(OUT, encoding='utf-8').read()
        j = json.loads(raw)
        st = j.get('state') or {}
        out['file_MiB'] = round(len(raw.encode()) / 1048576, 2)
        out['keys'] = list(j.keys())
        out['calls'] = len(j.get('calls') or [])
        out['events_in_state'] = len(st.get('events') or [])
        out['pauses_in_state'] = len(st.get('pauseHistory') or [])
        out['state_MiB'] = round(len(json.dumps(st).encode()) / 1048576, 2)
        out['errors'] = logs[:5]
        print(json.dumps(out), flush=True)
        b.close()
finally:
    srv.close()
