# Importa /tmp/exp5.json con #importJsonFile y luego abre con goto /app.html perfilando (CDP). OJO: tras importar la app navega a «/».
import sys, json, time, collections, os
sys.path.insert(0, '/tmp/m')
from common import *
srv = Server('/tmp/pub_new')
try:
    with sync_playwright() as p:
        b = p.chromium.launch(channel='chromium'); ctx = new_context(b)
        seed(ctx, srv.base, 1, 24)
        pg = ctx.new_page(); pg.goto(srv.base + '/app.html', wait_until='commit')
        pg.wait_for_function("document.body && document.body.classList.contains('app-ready')", timeout=120000); time.sleep(3)
        pg.set_input_files('#importJsonFile', '/tmp/exp5.json')
        pg.wait_for_selector('#confirmModalOkBtn', state='visible', timeout=60000); pg.click('#confirmModalOkBtn'); time.sleep(40)
        print('importado', flush=True)
        pg.close()
        pg = ctx.new_page(); cdp = ctx.new_cdp_session(pg)
        cdp.send('Profiler.enable'); cdp.send('Profiler.setSamplingInterval', {'interval': 1000}); cdp.send('Profiler.start')
        t0 = time.time(); pg.goto(srv.base + '/app.html', wait_until='commit')
        ready = None
        while time.time() - t0 < 120:
            time.sleep(2)
            try:
                if pg.evaluate("document.body && document.body.classList.contains('app-ready')", ) : ready = time.time() - t0; break
            except Exception: pass
        print('ready en', ready, flush=True)
        prof = cdp.send('Profiler.stop')['profile']
        nodes = {n['id']: n for n in prof['nodes']}; self_t = collections.Counter()
        d = prof['timeDeltas']
        for i, s in enumerate(prof['samples']): self_t[s] += (d[i+1] if i+1 < len(d) else 0) / 1000
        agg = collections.Counter()
        for nid, t in self_t.items():
            cf = nodes[nid]['callFrame']; agg[f"{cf['functionName'] or '(anon)'} {os.path.basename(cf['url'])}:{cf['lineNumber']+1}"] += t
        for k, v in agg.most_common(12): print(round(v), k)
        json.dump(prof, open('/tmp/prof_imp.json', 'w'))
        b.close()
finally:
    srv.close()
