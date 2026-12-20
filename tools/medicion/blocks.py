# Uso: python3 -I blocks.py PUBLIC   -> en Inicio: pastilla Bloques/Llamadas y clic en la franja «Bloques de hoy» (estilo)
import sys, json, time, statistics
sys.path.insert(0, '/tmp/m')
from common import *
CLICK = """([sel, wait]) => new Promise(res => {
  const T = window.__t; const n0 = T.longtasks.length; const t0 = performance.now();
  const el = document.querySelector(sel); if (!el) { res({ missing: sel }); return; } el.click();
  setTimeout(() => { const lt = T.longtasks.slice(n0).filter(x => x[1] >= 50).map(x => [Math.round(x[0] - t0), x[1]]);
    res({ n: lt.length, max: lt.reduce((a, x) => Math.max(a, x[1]), 0), sum: lt.reduce((a, x) => a + x[1], 0), lt: lt.slice(0, 5) }); }, wait); })"""
srv = Server(sys.argv[1]); out = {}
try:
    with sync_playwright() as p:
        b = p.chromium.launch(channel='chromium'); ctx = new_context(b)
        seed(ctx, srv.base, 10, 24)
        ctx.add_init_script(TIMING_INIT.replace('/*PROFILE*/', ''))
        pg = ctx.new_page(); pg.goto(srv.base + '/app.html', wait_until='commit')
        pg.wait_for_function("document.body && document.body.classList.contains('app-ready')", timeout=240000)
        time.sleep(8)
        rows = []
        for i in range(3):
            for sel in ['[data-blocks-view=calls]', '[data-blocks-view=blocks]']:
                r = pg.evaluate(CLICK, [sel, 3000]); r['sel'] = sel; rows.append(r)
        for i in range(3):
            r = pg.evaluate(CLICK, ['#homeBlocksFold', 3000]); r['sel'] = 'franja'; rows.append(r)
        for r in rows: print(r.get('sel'), r.get('n'), r.get('max'), r.get('sum'), r.get('lt'), r.get('missing', ''))
        b.close()
finally:
    srv.close()
