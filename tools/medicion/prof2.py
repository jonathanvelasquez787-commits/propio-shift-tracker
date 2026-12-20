# prof.py con una apertura previa que migra y perfila la SEGUNDA apertura. Uso: python3 prof2.py /tmp/pub_new 10 24 /tmp/prof_new.json ; luego analyze.py (A) con B_app 100 22.
import sys, json, time
sys.path.insert(0, '/tmp/m')
from common import *

public = sys.argv[1]; years = int(sys.argv[2]); per_day = int(sys.argv[3]); outfile = sys.argv[4]
throttle = float(sys.argv[5]) if len(sys.argv) > 5 else 1
PROFILE = "console.profile('open'); T.profStart = performance.now();"
srv = Server(public)
res = {}
try:
    with sync_playwright() as p:
        b = p.chromium.launch(channel='chromium')
        ctx = new_context(b)
        s = seed(ctx, srv.base, years, per_day); print('seed', s, flush=True)
        w = ctx.new_page(); w.goto(srv.base + '/app.html', wait_until='commit')
        w.wait_for_function("document.body && document.body.classList.contains('app-ready')", timeout=240000)
        time.sleep(8); w.close(); print('migrada', flush=True)
        ctx.add_init_script(TIMING_INIT.replace('/*PROFILE*/', PROFILE))
        pg = ctx.new_page()
        cdp = ctx.new_cdp_session(pg)
        got = {}
        cdp.on('Profiler.consoleProfileFinished', lambda e: got.setdefault('p', e))
        cdp.send('Profiler.enable'); cdp.send('Profiler.setSamplingInterval', {'interval': 200})
        if throttle != 1: cdp.send('Emulation.setCPUThrottlingRate', {'rate': throttle})
        t0 = time.time()
        pg.goto(srv.base + '/app.html', wait_until='commit')
        pg.wait_for_function("document.body && document.body.classList.contains('app-ready')", timeout=240000)
        ready_wall = time.time() - t0
        t1 = time.time(); pg.evaluate('1'); frozen = time.time() - t1
        fin = pg.evaluate("performance.now()")
        pg.wait_for_timeout(6000 if throttle == 1 else 14000)
        t = pg.evaluate("window.__t")
        pg.evaluate("console.profileEnd('open')")
        for _ in range(100):
            if 'p' in got: break
            pg.wait_for_timeout(100)
        print('ready_wall', round(ready_wall, 2), 'frozen', round(frozen, 2), 'ready_inpage', t['ready'], 'profStart', t['profStart'], 'fin', fin, flush=True)
        if 'p' not in got:
            print('NO PROFILE EVENT'); 
        else:
            prof = got['p']['profile']
            json.dump({'profile': prof, 'ready': t['ready'], 'profStart': t['profStart'], 'fin': fin, 'longtasks': t['longtasks']}, open(outfile, 'w'))
            print('profile nodes', len(prof['nodes']), 'samples', len(prof['samples']), flush=True)
        b.close()
finally:
    srv.close()
