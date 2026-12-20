import sys, json, time, statistics
sys.path.insert(0, '/tmp/m')
from common import *
public = sys.argv[1]; n = int(sys.argv[2])
srv = Server(public); rows = []
try:
    with sync_playwright() as p:
        b = p.chromium.launch(channel='chromium'); ctx = new_context(b)
        s = seed(ctx, srv.base, 10, 24)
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
