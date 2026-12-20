# Mide «Pegar Llamadas -> Importar CSV» (vista previa y, si se pide, guardado). Solo mide, no cambia nada.
# Uso: python3 csvimp.py --public /tmp/pub_main --years 5 --perday 60 --n 2000 --which first [--commit] [--throttle 4] [--profile OUT.json]
import sys, json, time, argparse, itertools
sys.path.insert(0, '/tmp/m')
import common
common.SEED_JS = common.SEED_JS.replace('420 + 14 * k','420 + 8 * k').replace('m + 12','m + 7').replace('durationMin: 12','durationMin: 7')
from common import *
ap = argparse.ArgumentParser()
ap.add_argument('--public', default='/tmp/pub_main'); ap.add_argument('--years', type=float, default=0.01); ap.add_argument('--perday', type=int, default=1)
ap.add_argument('--csv', default='/mnt/user-data/uploads/propio_10_anios_60_por_dia.csv')
ap.add_argument('--n', type=int, default=0); ap.add_argument('--which', default='first')
ap.add_argument('--throttle', type=float, default=1); ap.add_argument('--commit', action='store_true')
ap.add_argument('--profile', default=''); ap.add_argument('--wait', type=int, default=230)
a = ap.parse_args()
src = open(a.csv, encoding='utf-8', newline='').read().split('\r\n')
head, rows = src[0], [r for r in src[1:] if r]
if a.n:
    rows = rows[:a.n] if a.which == 'first' else rows[-a.n:]
path = f'/tmp/csv_{a.which}_{len(rows)}.csv'
open(path, 'w', encoding='utf-8', newline='').write(head + '\r\n' + '\r\n'.join(rows) + '\r\n')
srv = Server(a.public); out = {'public': a.public, 'seed_years': a.years, 'seed_perday': a.perday, 'rows': len(rows), 'which': a.which, 'throttle': a.throttle}
try:
    with sync_playwright() as p:
        b = p.chromium.launch(channel='chromium'); ctx = new_context(b)
        ctx.add_init_script(TIMING_INIT)
        out['seed'] = seed(ctx, srv.base, a.years, a.perday)
        pg = ctx.new_page(); errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)[:200]))
        pg.goto(srv.base + '/app.html', wait_until='commit')
        pg.wait_for_function("document.body && document.body.classList.contains('app-ready')", timeout=120000)
        time.sleep(3)
        cdp = ctx.new_cdp_session(pg)
        if a.throttle != 1: cdp.send('Emulation.setCPUThrottlingRate', {'rate': a.throttle})
        pg.evaluate("document.getElementById('pasteCallsBtn').click()"); time.sleep(1)
        pg.evaluate("window.__t.longtasks.length = 0")
        if a.profile:
            cdp.send('Profiler.enable'); cdp.send('Profiler.setSamplingInterval', {'interval': 2000}); cdp.send('Profiler.start')
        t0 = time.time()
        pg.set_input_files('#mochiCsvFile', path)
        try:
            pg.wait_for_function("(() => { const p = document.getElementById('mochiPreview'); return !!p && !p.hidden; })()", timeout=a.wait * 1000, polling=200)
            out['preview_s'] = round(time.time() - t0, 2)
        except Exception as e:
            out['preview_s'] = None; out['preview_error'] = str(e)[:120]; out['waited_s'] = round(time.time() - t0, 1)
        if a.profile and out.get('preview_s'):
            prof = cdp.send('Profiler.stop')['profile']; json.dump(prof, open(a.profile, 'w'))
        if out.get('preview_s'):
            out['texts'] = pg.evaluate("['mochiCount','mochiRange','mochiTotals','mochiSkips','mochiImportBtn'].map(i => (document.getElementById(i)||{}).textContent)")
            lt = pg.evaluate("window.__t.longtasks")
            out['longtasks_n'] = len(lt); out['longtask_max_ms'] = max([d for _, d in lt], default=0); out['longtask_sum_ms'] = sum(d for _, d in lt)
            if a.commit:
                t1 = time.time(); pg.evaluate("document.getElementById('mochiImportBtn').click()")
                try:
                    pg.wait_for_function("(() => { const p = document.getElementById('mochiPreview'); return !!p && p.hidden; })()", timeout=a.wait * 1000, polling=200)
                    out['commit_s'] = round(time.time() - t1, 2)
                    lt2 = pg.evaluate("window.__t.longtasks"); out['longtask_max_ms_total'] = max([d for _, d in lt2], default=0)
                except Exception as e:
                    out['commit_s'] = None; out['commit_error'] = str(e)[:120]
        out['errors'] = errs[:3]
        print(json.dumps(out), flush=True)
        open('/tmp/res/results.jsonl', 'a').write(json.dumps(out) + '\n')
        try: b.close()
        except Exception: pass
finally:
    srv.close()
