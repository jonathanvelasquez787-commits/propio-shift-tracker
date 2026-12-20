# Uso: python3 -I texts2.py PUBLIC SALIDA.json  -> textos de pantallas tocadas por B, con reloj y azar fijos (1 año, 24/día)
import sys, json, time, datetime
sys.path.insert(0, '/tmp/m')
from common import *
RAND = """(() => { let a = 12345; const r = () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  Math.random = r; if (crypto.randomUUID) crypto.randomUUID = () => '00000000-0000-4000-8000-' + String(Math.floor(r() * 1e12)).padStart(12, '0'); })();"""
STABLE = """async () => { let last = null, same = 0; for (let i = 0; i < 24 && same < 4; i++) { await new Promise(r => setTimeout(r, 250)); const t = document.body.innerText; if (t === last) same++; else { same = 0; last = t; } } return same >= 4 ? last : '__PARCIAL__' + last; }"""
srv = Server(sys.argv[1]); out = {}
def snap(pg, k):
    out[k] = pg.evaluate(STABLE)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(channel='chromium'); ctx = new_context(b)
        seed(ctx, srv.base, 1, 24)
        ctx.add_init_script(RAND)
        ctx.clock.set_fixed_time(datetime.datetime(2026, 12, 19, 10, 0, 0))
        pg = ctx.new_page(); errs = []; pg.on('pageerror', lambda e: errs.append(str(e)[:150]))
        pg.goto(srv.base + '/app.html', wait_until='commit')
        pg.wait_for_function("document.body && document.body.classList.contains('app-ready')", timeout=240000)
        time.sleep(4)
        go = lambda sel: (pg.evaluate("s => document.querySelector(s).click()", sel), time.sleep(1.8))
        go('button.sidebar-link[data-page=reports]')
        for rnd in (1, 2):
            for tab in ['ciclo', 'semana', 'detalle', 'hoy']:
                go(f'[data-rpt-tab-btn={tab}]'); snap(pg, f'reportes_{tab}_{rnd}')
            go('button.sidebar-link[data-page=schedule]'); snap(pg, f'horario_{rnd}')
            go('button.sidebar-link[data-page=home]'); snap(pg, f'inicio_{rnd}')
            go('[data-blocks-view=calls]'); snap(pg, f'inicio_llamadas_{rnd}')
            go('[data-blocks-view=blocks]'); snap(pg, f'inicio_bloques_{rnd}')
            go('button.sidebar-link[data-page=calendar]'); snap(pg, f'calendario_{rnd}')
            go('button.sidebar-link[data-page=finance]'); snap(pg, f'finanzas_{rnd}')
            go('button.sidebar-link[data-page=positive]'); snap(pg, f'mi_avance_{rnd}')
            go('button.sidebar-link[data-page=reports]')
        out['_errores'] = errs[:5]
        json.dump(out, open(sys.argv[2], 'w', encoding='utf-8'), ensure_ascii=False)
        print('ok', len(out), 'capturas;', 'parciales:', [k for k, v in out.items() if isinstance(v, str) and v.startswith('__PARCIAL__')], 'errores:', errs[:3])
        b.close()
finally:
    srv.close()
