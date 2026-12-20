import sys, json, time
sys.path.insert(0, '/tmp/m')
from common import *
srv = Server('/tmp/repo/public'); out = {}
try:
    with sync_playwright() as p:
        b = p.chromium.launch(channel='chromium'); ctx = new_context(b)
        out['seed'] = seed(ctx, srv.base, 10, 24); print(out['seed'], flush=True)
        pg = ctx.new_page(); logs = []
        pg.on('pageerror', lambda e: logs.append(str(e)[:200]))
        pg.goto(srv.base + '/app.html', wait_until='commit')
        pg.wait_for_function("document.body && document.body.classList.contains('app-ready')", timeout=120000)
        time.sleep(3)
        t0 = time.time()
        with pg.expect_download(timeout=120000) as d:
            pg.evaluate("document.getElementById('exportBtn').click()")
        path = d.value.path(); dl = d.value
        dl.save_as('/tmp/export10y.json')
        out['export_s'] = round(time.time() - t0, 1)
        raw = open('/tmp/export10y.json', encoding='utf-8').read()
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
