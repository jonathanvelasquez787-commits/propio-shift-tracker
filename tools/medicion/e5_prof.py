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


CLICK = """([page, wait]) => new Promise(res => {
  const T = window.__t; const n0 = T.longtasks.length; const t0 = performance.now();
  const el = page ? document.querySelector('button.sidebar-link[data-page=' + page + ']') : null;
  if (page && !el) { res({ err: 'no link ' + page }); return; }
  if (el) el.click();
  let frame = null;
  requestAnimationFrame(() => setTimeout(() => { frame = Math.round(performance.now() - t0); }, 0));
  setTimeout(() => {
    const lt = T.longtasks.slice(n0).filter(x => x[1] >= 50).map(x => [Math.round(x[0] - t0), x[1]]);
    res({ lt, frame, visible: document.querySelector('.page.active, [data-page-view].active') ? 1 : 0 });
  }, wait);
})"""
srv = Server(public); out = {'years': years, 'per_day': per_day}
try:
    with sync_playwright() as p:
        b = p.chromium.launch(channel='chromium')
        ctx = b.new_context(viewport={'width': 665, 'height': 821}, timezone_id='America/Tegucigalpa', locale='es-HN')
        ctx.route('**/*.supabase.co/**', cloud)
        out['seed'] = seed(ctx, srv.base, years, per_day)
        ctx.add_init_script(TIMING_INIT.replace('/*PROFILE*/', ''))
        pg = ctx.new_page(); errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)[:160]))
        pg.goto(srv.base + '/app.html', wait_until='commit')
        pg.wait_for_function("document.body && document.body.classList.contains('app-ready')", timeout=240000)
        time.sleep(12)
        import os
        cdp = ctx.new_cdp_session(pg)
        res = []
        for page in ['reports', 'home', 'reports', 'home', 'finance', 'home', 'finance']:
            if page == 'home':
                pg.evaluate(CLICK, [page, 2500]); time.sleep(1); continue
            if os.environ.get('PROF') == page and len([r for r in res if r['page']==page]) == 1:
                cdp.send('Profiler.enable'); cdp.send('Profiler.setSamplingInterval', {'interval': 200}); cdp.send('Profiler.start')
                t_start = pg.evaluate('performance.now()')
            r = pg.evaluate(CLICK, [page, 2500]); r['page'] = page
            if os.environ.get('PROF') == page and len([x for x in res if x['page']==page]) == 1:
                prof = cdp.send('Profiler.stop')['profile']; json.dump(prof, open('/tmp/prof_%s.json' % page, 'w'))
            res.append(r); time.sleep(1)
        out['clics'] = res; out['errores'] = errs[:3]
        print(json.dumps(out)); b.close()
finally:
    srv.close()
