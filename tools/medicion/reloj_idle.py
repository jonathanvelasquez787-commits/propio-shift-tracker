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
_c.SEED_JS = _c.SEED_JS.replace("palette: 'original' }", "palette: 'original', reinforcement: { inactivityMinutes: 1 } }")
assert 'inactivityMinutes: 1' in _c.SEED_JS
srv = Server(a.public)
try:
    with sync_playwright() as p:
        import os
        env = None
        if a.faketime:
            env = {**os.environ, 'LD_PRELOAD': '/usr/lib/x86_64-linux-gnu/faketime/libfaketime.so.1', 'FAKETIME': a.faketime, 'FAKETIME_DONT_FAKE_MONOTONIC': '1'}
        b = p.chromium.launch(channel='chromium', env=env)
        ctx = b.new_context(viewport={'width': 665, 'height': 821}, timezone_id=a.tz, locale='es-HN')
        if a.clock: ctx.clock.install(time=datetime.fromisoformat(a.clock))
        ctx.route('**/*.supabase.co/**', cloud)
        out['seed'] = seed(ctx, srv.base, a.years, a.per_day)
        ctx.add_init_script(TIMING_INIT.replace('/*PROFILE*/', '')); ctx.add_init_script(TICK)
        pg = ctx.new_page(); errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)[:160]))
        pg.goto(srv.base + '/app.html', wait_until='commit')
        pg.wait_for_function("document.body && document.body.classList.contains('app-ready')", timeout=240000)
        out['sandbox_now'] = pg.evaluate('new Date().toString()')
        cdp = ctx.new_cdp_session(pg); cdp.send('Performance.enable')
        def quiet(minwait=20):
            t0 = time.time(); last = len(real_rpcs()); lastchg = time.time()
            while time.time() - t0 < a.maxup:
                pg.wait_for_timeout(2000)
                if len(real_rpcs()) != last: last = len(real_rpcs()); lastchg = time.time()
                elif time.time() - lastchg >= 10 and time.time() - t0 >= minwait: break
            return round(time.time() - t0)
        out['upload_wait_s'] = quiet(); out['rpcs'] = len(real_rpcs()); out['rpc_names'] = {n: sum(1 for r in rpcs if r['name'] == n) for n in set(r['name'] for r in rpcs)}; out['calls_up_total'] = sum(r.get('calls_up', 0) for r in rpcs)
        emit()
        if a.shift:
            pg.click('#shiftControlBtn'); pg.wait_for_timeout(2500)
            out['shift_label_after'] = pg.inner_text('#shiftControlLabel'); out['shift_wait_s'] = quiet(10); emit()
            pg.wait_for_timeout(65000)
            out['avisado'] = pg.evaluate("Object.values(localStorage).some(v => v.includes('idle-support:'))")
        if a.cpu != 1: cdp.send('Emulation.setCPUThrottlingRate', {'rate': a.cpu})
        mt = lambda: {m['name']: m['value'] for m in cdp.send('Performance.getMetrics')['metrics']}
        out['pages'] = {}
        for page in a.pages.split(','):
            ok = pg.evaluate("p => { const el = document.querySelector('button.sidebar-link[data-page=' + p + ']'); if (el) el.click(); return !!el }", page)
            pg.wait_for_timeout(5000)
            if a.prof == page:
                cdp.send('Profiler.enable'); cdp.send('Profiler.setSamplingInterval', {'interval': 500}); cdp.send('Profiler.start')
            m0 = mt(); t0 = pg.evaluate('performance.now()')
            pg.wait_for_timeout(a.win * 1000)
            m1 = mt(); t1 = pg.evaluate('performance.now()')
            if a.prof == page:
                prof = cdp.send('Profiler.stop')['profile']; json.dump(prof, open('/tmp/prof_reloj_%s.json' % page, 'w'))
            d = pg.evaluate("([t0,t1]) => ({ ticks: window.__tk.ticks.filter(x => x[0] >= t0 && x[0] < t1), keys: window.__tk.keys, lt: window.__t.longtasks.filter(x => x[0] >= t0 && x[0] < t1) })", [t0, t1])
            secs = (t1 - t0) / 1000
            by = {}
            for tt, dd, k in d['ticks']: by.setdefault(k, []).append(dd)
            agg = {}
            for k, v in by.items():
                if len(v) < 3: continue
                s = sorted(v)
                agg[k] = {'n': len(v), 'med': round(statistics.median(v), 1), 'p90': round(s[max(0, int(len(v) * .9) - 1)], 1), 'max': round(max(v), 1), 'sum_ms_s': round(sum(v) / secs, 1), 'src': d['keys'].get(k, '')[:90]}
            lt = [x[1] for x in d['lt']]
            out['pages'][page] = {'link': ok, 'secs': round(secs, 1),
                'metrics_per_s': {k: round((m1[k] - m0[k]) / secs * (1000 if 'Duration' in k else 1), 1) for k in ['TaskDuration', 'ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration', 'RecalcStyleCount', 'LayoutCount'] if k in m1},
                'ticks': agg, 'longtasks_ge50': {'n': len(lt), 'sum_ms': sum(lt), 'max': max(lt) if lt else 0}}
            emit()
        out['errores'] = errs[:3]; emit(); b.close()
finally:
    srv.close()
