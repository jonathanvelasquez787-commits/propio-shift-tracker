import sys, json, time, collections
sys.path.insert(0, '/tmp/m')
from common import *
srv = Server(sys.argv[1]); 
try:
    with sync_playwright() as p:
        b = p.chromium.launch(channel='chromium'); ctx = new_context(b)
        seed(ctx, srv.base, 10, 24)
        pg = ctx.new_page()
        pg.goto(srv.base + '/app.html', wait_until='commit')
        pg.wait_for_function("document.body && document.body.classList.contains('app-ready')", timeout=240000)
        time.sleep(8)
        pg.evaluate("document.querySelector('button.sidebar-link[data-page=reports]').click()"); time.sleep(4)
        cdp = ctx.new_cdp_session(pg); cdp.send('Profiler.enable'); cdp.send('Profiler.setSamplingInterval', {'interval': 500}); cdp.send('Profiler.start')
        pg.evaluate("document.querySelector('[data-rpt-tab-btn=detalle]').click()"); time.sleep(1.2)
        prof = cdp.send('Profiler.stop')['profile']
        nodes = {n['id']: n for n in prof['nodes']}; dt = prof['timeDeltas']; self_t = collections.Counter()
        parent = {}
        for n in prof['nodes']:
            for c in n.get('children', []): parent[c] = n['id']
        incl = collections.Counter()
        for sid, d in zip(prof['samples'], dt):
            seen = set(); x = sid
            while x:
                cf = nodes[x]['callFrame']; k = (cf['functionName'] or '(anon)') + ' ' + cf['url'].split('/')[-1][:24] + ':' + str(cf['lineNumber'])
                if k not in seen: incl[k] += d; seen.add(k)
                x = parent.get(x)
        for k, v in incl.most_common(26): print(round(v/1000), 'ms', k)
        b.close()
finally:
    srv.close()
