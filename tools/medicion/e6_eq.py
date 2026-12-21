# Uso: python3 -I e6_eq.py PUBLIC SALIDA.json  -> guarda los textos de Reportes (todas las pestañas) e Inicio tras 2 s de reloj.
import sys, json, time, hashlib
sys.path.insert(0, '/tmp/m')
from common import *
public, outp = sys.argv[1], sys.argv[2]
srv = Server(public); out = {}
try:
    with sync_playwright() as p:
        b = p.chromium.launch(channel='chromium')
        ctx = new_context(b)
        seed(ctx, srv.base, 5, 50)
        pg = ctx.new_page(); errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)[:160]))
        pg.goto(srv.base + '/app.html', wait_until='commit')
        pg.wait_for_function("document.body && document.body.classList.contains('app-ready')", timeout=240000)
        time.sleep(10)
        pg.evaluate("s => document.querySelector(s).click()", 'button.sidebar-link[data-page=reports]'); time.sleep(2.5)
        for tab in ['hoy', 'ciclo', 'semana', 'meses', 'detalle']:
            pg.evaluate("s => document.querySelector(s).click()", '#rptTabs [data-rpt-tab-btn=%s]' % tab); time.sleep(1.2)
            out['reports_' + tab] = pg.evaluate("document.body.innerText")
        out['reports_html_len'] = pg.evaluate("document.body.innerHTML.length")
        out['reports_html_md5'] = hashlib.md5(pg.evaluate("document.body.innerHTML").encode()).hexdigest()
        pg.evaluate("s => document.querySelector(s).click()", 'button.sidebar-link[data-page=home]'); time.sleep(2.5)
        out['home'] = pg.evaluate("document.body.innerText")
        out['header'] = pg.evaluate("(document.querySelector('header')||document.body).innerText.slice(0,1500)")
        out['errores'] = errs[:3]
        json.dump(out, open(outp, 'w'), ensure_ascii=False, indent=1); print('ok', {k: len(str(v)) for k, v in out.items()})
        b.close()
finally:
    srv.close()
