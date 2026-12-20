import sys, json, time
sys.path.insert(0, '/tmp/m')
from common import *

public = sys.argv[1]; years = int(sys.argv[2]); per_day = int(sys.argv[3]); tmo = int(sys.argv[4]) * 1000
srv = Server(public)
def state(pg):
    try:
        return pg.evaluate("({cls: document.body ? document.body.className.slice(0,120) : null, txt: document.body ? document.body.innerText.replace(/\\s+/g,' ').slice(0,260) : ''})")
    except Exception as e:
        return {'error': str(e)[:120]}
def ready(pg):
    try:
        pg.wait_for_function("document.body && document.body.classList.contains('app-ready')", timeout=tmo); return True
    except Exception:
        return False
try:
    with sync_playwright() as p:
        b = p.chromium.launch(channel='chromium')
        ctx = new_context(b)
        s = seed(ctx, srv.base, years, per_day)
        res = {'seeded': s['calls']}
        logs = []
        pg1 = ctx.new_page(); pg2 = ctx.new_page()
        for n, pg in (('t1', pg1), ('t2', pg2)):
            pg.on('console', lambda m, n=n: logs.append((n, m.type, m.text[:160])) if m.type in ('error', 'warning') else None)
            pg.on('pageerror', lambda e, n=n: logs.append((n, 'pageerror', str(e)[:160])))
        t0 = time.time()
        pg1.goto(srv.base + '/app.html', wait_until='commit'); pg2.goto(srv.base + '/app.html', wait_until='commit')
        res['abrir1'] = {'t1': ready(pg1), 't2': ready(pg2), 's': round(time.time() - t0, 1)}
        time.sleep(2)
        t1 = time.time()
        res['url_antes_de_recargar'] = pg1.url; pg1.goto(srv.base + '/app.html', wait_until='commit'); pg2.goto(srv.base + '/app.html', wait_until='commit')
        r1 = ready(pg1); r2 = ready(pg2)
        res['recargar'] = {'t1': r1, 't2': r2, 's': round(time.time() - t1, 1)}
        if not r1: res['t1_estado'] = state(pg1)
        if not r2: res['t2_estado'] = state(pg2)
        res['logs'] = logs[:12]
        print(json.dumps(res), flush=True)
        b.close()
finally:
    srv.close()
