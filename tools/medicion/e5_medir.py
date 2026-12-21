# Uso: python3 -I e_medir.py PUBLIC AÑOS POR_DIA [CICLOS]
# E (15.º chat): mide lo que pasa tras guardar un ajuste visual (cambiar de pestaña de Reportes guarda settings.reportsTab).
# La nube falsa CONTESTA push_user_data_v2 con {updated_at}, para que la subida termine de verdad (la de common.py devuelve [] y
# la subida falla y se reintenta). Por cada clic: tareas largas (>=50 ms) en 3.5 s y cada rpc con tamaño y cuántas llamadas/meses suben.
import sys, json, time
sys.path.insert(0, '/tmp/m')
from common import *
public = sys.argv[1]; years = int(sys.argv[2]); per_day = int(sys.argv[3])
cycles = int(sys.argv[4]) if len(sys.argv) > 4 else 3
H = {'access-control-expose-headers': 'content-range', 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*'}
rpcs = []
def cloud(route):
    req = route.request
    if req.method == 'OPTIONS':
        route.fulfill(status=204, headers=H); return
    url = req.url
    if '/rpc/' in url:
        name = url.split('/rpc/')[1].split('?')[0]
        info = {'t': time.time(), 'name': name, 'bytes': len(req.post_data or '')}
        try:
            body = req.post_data_json or {}
            info['calls_up'] = len(body.get('p_call_upserts') or [])
            info['months_up'] = len(body.get('p_month_upserts') or [])
        except Exception:
            pass
        rpcs.append(info)
        if name == 'push_user_data_v2':
            route.fulfill(status=200, headers={**H, 'content-type': 'application/json'},
                          body=json.dumps({'updated_at': '2026-12-20T16:00:00.%06d+00:00' % (len(rpcs) % 1000000)})); return
    ROW = {'state': {}, 'calls': [], 'settings': {}, 'updated_at': '2026-12-20T15:00:00.000000+00:00', 'device_id': 'otro', 'device_label': 'otro', 'schema_version': 2}
    obj = 'pgrst.object' in (req.headers.get('accept') or '')
    if '/rest/v1/user_data' in url:
        route.fulfill(status=200, headers={**H, 'content-type': 'application/json'}, body=json.dumps(ROW if obj else [ROW])); return
    if '/rest/v1/calls' in url or '/rest/v1/event_months' in url:
        route.fulfill(status=200, headers={**H, 'content-type': 'application/json', 'content-range': '*/0'}, body='[]'); return
    route.fulfill(status=200, headers={**H, 'content-type': 'application/json'}, body='[]')

CLICK = """([sel, wait]) => new Promise(res => {
  const T = window.__t; const n0 = T.longtasks.length; const t0 = performance.now();
  document.querySelector(sel).click();
  setTimeout(() => {
    const lt = T.longtasks.slice(n0).filter(x => x[1] >= 50).map(x => [Math.round(x[0] - t0), x[1]]);
    res({ lt, t0: performance.timeOrigin + t0 });
  }, wait);
})"""
srv = Server(public); out = {'years': years, 'per_day': per_day}
try:
    with sync_playwright() as p:
        b = p.chromium.launch(channel='chromium')
        ctx = b.new_context(viewport={'width': 665, 'height': 821}, timezone_id='America/Tegucigalpa', locale='es-HN')
        ctx.route('**/*.supabase.co/**', cloud)
        out['seed'] = seed(ctx, srv.base, years, per_day)
        import os
        if os.environ.get('NOSYNC'):
            q = ctx.new_page(); q.goto(srv.base + '/zz-seed'); q.evaluate("localStorage.removeItem('sb-ccqlvcrsoluxoymuhxnl-auth-token')"); q.close(); out['nosync'] = True
        ctx.add_init_script(TIMING_INIT.replace('/*PROFILE*/', ''))
        pg = ctx.new_page(); errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)[:160]))
        pg.goto(srv.base + '/app.html', wait_until='commit')
        pg.wait_for_function("document.body && document.body.classList.contains('app-ready')", timeout=240000)
        time.sleep(10)
        pg.evaluate("document.querySelector('button.sidebar-link[data-page=reports]').click()"); time.sleep(6)
        out['rpc_antes'] = [(r['name'], r['bytes']) for r in rpcs]
        tabs = ['semana', 'meses', 'detalle', 'semana', 'meses', 'detalle']
        res = []
        for i in range(cycles * 2):
            n0 = len(rpcs)
            r = pg.evaluate(CLICK, ['[data-rpt-tab-btn=%s]' % tabs[i % len(tabs)], 3500])
            t0 = r['t0'] / 1000
            res.append({'tab': tabs[i % len(tabs)], 'lt': r['lt'],
                        'rpc': [(round((x['t'] - t0) * 1000), x['name'], x['bytes'], x.get('calls_up'), x.get('months_up')) for x in rpcs[n0:]]})
            time.sleep(1.5)
        out['clics'] = res; out['errores'] = errs[:3]
        print(json.dumps(out)); b.close()
finally:
    srv.close()
