import sys, json, time, statistics
sys.path.insert(0, '/tmp/m')
from common import *

public = sys.argv[1]; runs = int(sys.argv[2]); years = int(sys.argv[3]); per_day = int(sys.argv[4]); throttle = float(sys.argv[5]) if len(sys.argv) > 5 else 1
srv = Server(public)
out = []
try:
    with sync_playwright() as p:
        b = p.chromium.launch(channel='chromium')
        for r in range(runs):
            ctx = new_context(b)
            s = seed(ctx, srv.base, years, per_day)
            ctx.add_init_script(TIMING_INIT.replace('/*PROFILE*/', ''))
            pg = ctx.new_page()
            if throttle != 1:
                cdp = ctx.new_cdp_session(pg); cdp.send('Emulation.setCPUThrottlingRate', {'rate': throttle})
            t0 = time.time()
            pg.goto(srv.base + '/app.html', wait_until='commit')
            pg.wait_for_function("document.body && document.body.classList.contains('app-ready')", timeout=240000)
            ready_wall = time.time() - t0
            t1 = time.time(); pg.evaluate('1'); frozen = time.time() - t1
            fin = pg.evaluate("performance.now()")
            time.sleep(5 if throttle == 1 else 12)
            t = pg.evaluate("window.__t")
            nav = pg.evaluate("(()=>{const n=performance.getEntriesByType('navigation')[0];return {dcl:Math.round(n.domContentLoadedEventEnd),load:Math.round(n.loadEventEnd)}})()")
            row = dict(run=r+1, seed_ms=s['ms'], ready_wall=round(ready_wall, 2), ready_inpage=round(t['ready']/1000, 2) if t['ready'] else None,
                       frozen=round(frozen, 2), usable=round(ready_wall+frozen, 2), dcl=nav['dcl'], load=nav['load'],
                       longtasks_ms_total=sum(d for _, d in t['longtasks']), longtasks=[x for x in t['longtasks'] if x[1] >= 100][:25])
            print(json.dumps(row), flush=True)
            out.append(row)
            ctx.close()
        b.close()
finally:
    srv.close()
print('MEDIANAS usable', statistics.median(r['usable'] for r in out), 'ready', statistics.median(r['ready_wall'] for r in out), 'frozen', statistics.median(r['frozen'] for r in out), flush=True)
