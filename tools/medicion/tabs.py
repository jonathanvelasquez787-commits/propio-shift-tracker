# Uso: python3 -I tabs.py PUBLIC AÑOS POR_DIA [THROTTLE] [CICLOS]
# Abre la app, entra a Reportes y cambia de pestaña interna varias veces; por cada clic devuelve las tareas largas (>=50 ms)
# que caen en los 3 s siguientes (el tic de 1 s es el que recalcula los días pasados). Luego sale y vuelve a Reportes (2.ª visita).
import sys, json, time, statistics
sys.path.insert(0, '/tmp/m')
from common import *
public = sys.argv[1]; years = int(sys.argv[2]); per_day = int(sys.argv[3])
throttle = float(sys.argv[4]) if len(sys.argv) > 4 else 1
cycles = int(sys.argv[5]) if len(sys.argv) > 5 else 2
CLICK = """([sel, wait]) => new Promise(res => {
  const T = window.__t; const n0 = T.longtasks.length; const t0 = performance.now();
  document.querySelector(sel).click();
  setTimeout(() => {
    const lt = T.longtasks.slice(n0).filter(x => x[1] >= 50).map(x => [Math.round(x[0] - t0), x[1]]);
    res({ n: lt.length, max: lt.reduce((a, x) => Math.max(a, x[1]), 0), sum: lt.reduce((a, x) => a + x[1], 0), lt: lt.slice(0, 6) });
  }, wait);
})"""
srv = Server(public); out = {'years': years, 'per_day': per_day, 'throttle': throttle}
try:
    with sync_playwright() as p:
        b = p.chromium.launch(channel='chromium'); ctx = new_context(b)
        out['seed'] = seed(ctx, srv.base, years, per_day)
        ctx.add_init_script(TIMING_INIT.replace('/*PROFILE*/', ''))
        pg = ctx.new_page(); errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)[:160]))
        if throttle != 1:
            cdp = ctx.new_cdp_session(pg); cdp.send('Emulation.setCPUThrottlingRate', {'rate': throttle})
        pg.goto(srv.base + '/app.html', wait_until='commit')
        pg.wait_for_function("document.body && document.body.classList.contains('app-ready')", timeout=240000)
        time.sleep(8 if throttle == 1 else 25)   # que termine el calentamiento en segundo plano
        W = 3000 if throttle == 1 else 9000
        out['entrar_reportes'] = pg.evaluate(CLICK, ["button.sidebar-link[data-page=reports]", W + 2000])
        time.sleep(1)
        tabs = []
        for c in range(cycles):
            for tab in ['ciclo', 'semana', 'detalle', 'hoy']:
                r = pg.evaluate(CLICK, [f"[data-rpt-tab-btn={tab}]", W]); r['tab'] = tab; tabs.append(r)
        out['tabs'] = tabs
        out['tabs_max_ms_mediana'] = statistics.median(t['max'] for t in tabs)
        out['tabs_max_ms_peor'] = max(t['max'] for t in tabs)
        out['tabs_sum_ms_mediana'] = statistics.median(t['sum'] for t in tabs)
        # 2.ª visita: ir a Inicio y volver a Reportes
        v = []
        for i in range(2):
            pg.evaluate(CLICK, ["button.sidebar-link[data-page=home]", W])
            r = pg.evaluate(CLICK, ["button.sidebar-link[data-page=reports]", W]); v.append(r)
        out['visitas'] = v
        out['errors'] = errs[:5]
        print(json.dumps(out), flush=True)
        b.close()
finally:
    srv.close()
