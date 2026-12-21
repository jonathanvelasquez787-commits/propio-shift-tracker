# reloj.py (29.º/30.º chat): mide el reloj de 1 s (setInterval <=1000 ms) de la app. SOLO MIDE; no cambia la app.
# Uso: python3 -W ignore -I reloj.py PUBLIC AÑOS POR_DIA [--pages home,reports] [--win 15] [--shift] [--prof reports] [--cpu 4] [--clock ISO] [--out f.json]
import sys, json, time, statistics, argparse
from datetime import datetime
sys.path.insert(0, '/tmp/m')
from common import *
ap = argparse.ArgumentParser()
ap.add_argument('public'); ap.add_argument('years', type=float); ap.add_argument('per_day', type=int)
ap.add_argument('--pages', default='home,reports'); ap.add_argument('--win', type=int, default=15)
ap.add_argument('--shift', action='store_true'); ap.add_argument('--prof', default='')
ap.add_argument('--cpu', type=float, default=1); ap.add_argument('--clock', default='')
ap.add_argument('--tz', default='America/Tegucigalpa'); ap.add_argument('--off', type=int, default=6); ap.add_argument('--faketime', default=''); ap.add_argument('--out', default='/tmp/reloj_out.json'); ap.add_argument('--maxup', type=int, default=200)
a = ap.parse_args()
H = {'access-control-expose-headers': 'content-range', 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*'}
rpcs = []
def real_rpcs():
    return [r for r in rpcs if 'session' not in r['name'] and 'heartbeat' not in r['name']]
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
            info['calls_up'] = len(body.get('p_call_upserts') or []); info['months_up'] = len(body.get('p_month_upserts') or [])
        except Exception: pass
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
TICK = r"""
(() => {
  if (!location.pathname.endsWith('app.html')) return;
  const T = window.__tk = { ticks: [], keys: {} };
  const orig = window.setInterval;
  window.setInterval = function (fn, ms, ...rest) {
    if (typeof fn === 'function' && ms <= 1000) {
      const s = String(fn); const key = ms + ':' + s.length; if (!T.keys[key]) T.keys[key] = s.slice(0, 140);
      const w = function () { const t0 = performance.now(); try { return fn.apply(this, arguments); } finally { T.ticks.push([t0, performance.now() - t0, key]); } };
      return orig.call(window, w, ms, ...rest);
    }
    return orig.call(window, fn, ms, ...rest);
  };
})();
"""
out = {'years': a.years, 'per_day': a.per_day, 'shift': a.shift, 'cpu': a.cpu, 'clock': a.clock, 'win_s': a.win}
def emit():
    json.dump(out, open(a.out, 'w')); print(json.dumps(out), flush=True)
import common as _c
_c.SEED_JS = _c.SEED_JS.replace('const OFF = 6 * 3600 * 1000', 'const OFF = %d * 3600 * 1000' % a.off)
assert 'const OFF = %d * 3600' % a.off in _c.SEED_JS
_c.SEED_JS = _c.SEED_JS.replace("palette: 'original' }", "palette: 'original', alertBeforeBreakMin: 10 }")

import re
from datetime import timedelta
INIT = """(()=>{let s=7;Math.random=()=>(s=(s*48271)%2147483647)/2147483647;let n=0;crypto.randomUUID=()=>'00000000-0000-4000-8000-'+String(++n).padStart(12,'0');
window.__toasts=[];new MutationObserver(m=>{for(const r of m)for(const x of r.addedNodes){const e=x.nodeType===1?x:r.target;if(/toast/i.test((e.id||'')+' '+(e.className||'')))window.__toasts.push(e.textContent.trim())}}).observe(document,{subtree:true,childList:true})})()"""
def shot(pg,tag,res):
    for page in ('home','reports','calendar'):
        pg.evaluate("p=>document.querySelector('button.sidebar-link[data-page='+p+']')?.click()",page); pg.clock.run_for(3000)
        res[tag+' '+page]=pg.evaluate("document.body.innerText+'\\n'+[...document.querySelectorAll('[title]')].map(e=>e.title).join('\\n')")
    res[tag+' avisos']='\n'.join(sorted(set(pg.evaluate('window.__toasts'))))
    res[tag+' guardado']=pg.evaluate("Object.keys(localStorage).filter(k=>/propio/.test(k)&&!/sync|cloud|device|session|revision|backup/i.test(k)).sort().map(k=>k+'='+localStorage.getItem(k)).join('\\n')")
def run(public):
    srv=Server(public); res={}
    try:
        with sync_playwright() as p:
            b=p.chromium.launch(channel='chromium'); ctx=b.new_context(viewport={'width':665,'height':821},timezone_id=a.tz,locale='es-HN')
            t0=datetime.fromisoformat('2026-12-14T08:50:00+09:00'); ctx.clock.install(time=t0)
            ctx.route('**/*.supabase.co/**',cloud); seed(ctx,srv.base,a.years,a.per_day); ctx.add_init_script(INIT)
            pg=ctx.new_page(); errs=[]; pg.on('pageerror',lambda e:errs.append(str(e)[:120]))
            pg.goto(srv.base+'/app.html',wait_until='commit'); pg.wait_for_function("document.body&&document.body.classList.contains('app-ready')",timeout=120000)
            pg.wait_for_timeout(8000); pg.clock.pause_at(t0+timedelta(minutes=8))
            pg.evaluate("document.getElementById('shiftControlBtn').click()"); pg.clock.run_for(4000); shot(pg,'A turno',res)
            pg.clock.fast_forward('04:00'); pg.clock.run_for(3000); shot(pg,'B antes del break',res)
            pg.clock.fast_forward('01:05:00'); pg.clock.run_for(3000); shot(pg,'C inactivo',res)
            res['errores']='\n'.join(errs); b.close()
    finally: srv.close() if hasattr(srv,'close') else None
    return res
def clean(t): return [l for l in t.split('\n') if not re.search(r'nube|sincroniz|guardad[oa] (hace|a las)',l,re.I)]
x=run('/tmp/pub_main'); y=run('/tmp/pub_rama'); bad=0
import difflib
for k in x:
    d=[l for l in difflib.unified_diff(clean(x[k]),clean(y[k]),lineterm='',n=0) if l[:1] in '+-' and l[:3] not in ('+++','---')]
    if d: bad+=1; print('DIF',k,len(d),[l[:110] for l in d[:4]])
print('comparados',len(x),'con diferencias',bad,'chars',sum(map(len,x.values())))
print('avisos C:',x['C inactivo avisos'][:300].replace('\n',' | '))
print('errores',repr(x['errores'][:200]),repr(y['errores'][:200])); open('/tmp/cmp.json','w').write(json.dumps([x,y]))
