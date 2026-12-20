import sys, json, time
sys.path.insert(0, '/tmp/m')
from common import *
srv = Server(sys.argv[1]); out = {}
INIT = """(() => { window.__f = []; const of = window.fetch; window.fetch = function(u, o) { try { const s = String(u && u.url || u); if (s.includes('/rpc/')) window.__f.push([Math.round(performance.now()), s.split('/rpc/')[1].slice(0, 40)]); } catch (e) {} return of.apply(this, arguments); }; })();"""
try:
    with sync_playwright() as p:
        b = p.chromium.launch(channel='chromium'); ctx = new_context(b)
        seed(ctx, srv.base, 10, 24)
        ctx.add_init_script(TIMING_INIT.replace('/*PROFILE*/', '')); ctx.add_init_script(INIT)
        pg = ctx.new_page()
        pg.goto(srv.base + '/app.html', wait_until='commit')
        pg.wait_for_function("document.body && document.body.classList.contains('app-ready')", timeout=240000)
        time.sleep(8)
        pg.evaluate("document.querySelector('button.sidebar-link[data-page=reports]').click()"); time.sleep(4)
        r = pg.evaluate("""() => new Promise(res => { const t0 = performance.now(); window.__f.length = 0; const n0 = window.__t.longtasks.length;
          document.querySelector('[data-rpt-tab-btn=semana]').click();
          setTimeout(() => res({ rpc: window.__f.map(x => [x[0] - Math.round(t0), x[1]]), lt: window.__t.longtasks.slice(n0).filter(x => x[1] >= 50).map(x => [Math.round(x[0] - t0), x[1]]) }), 3000); })""")
        print(json.dumps(r)); b.close()
finally:
    srv.close()
