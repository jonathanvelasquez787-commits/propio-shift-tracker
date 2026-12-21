# Uso: python3 -I cmp_fin.py PUBLIC_ANTES PUBLIC_DESPUES [AÑOS=2] [POR_DIA=24] [--windows 20] [--now ISO] [--out dif.json]
# Compara los textos de Finanzas, Inicio (hoy y 8 días atrás), Reportes (5 pestañas, todo desplegado, 3 meses atrás),
# Calendario y Pagos entre dos builds, con ventanas Higher Rate y huecos clasificados a mano sembrados.
# Reloj y azar fijos. Sale con 0 solo si no difiere ninguna clave. Antes de creer un «0 distintas», compara main contra main.
# Con menos de 2 años no hay 3 páginas de meses hacia atrás. innerText incluye los avisos ocultos con opacidad (salen igual en los dos).
# Reescrito el 21-dic-2026 (el original del chat de #654 se perdió con su sandbox). Usa la siembra de fin.py.
import sys, json, argparse, difflib
sys.path.insert(0, '/tmp/m')
from common import *
from fin import seed_all, open_app, wait_upload_idle, accepting_cloud, STATE_JS

DETERMINISM_JS = r"""
(() => {
  let a = 20261221;
  Math.random = () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  let n = 0;
  if (window.crypto) crypto.randomUUID = () => '00000000-0000-4000-8000-' + String(++n).padStart(12, '0');
})();
"""

# Huecos clasificados a mano en los últimos 10 días trabajados (mismas horas que common.py: llamada k a las 420+14k min).
GAPS_SEED_JS = r"""
(cfg) => {
  const pad = n => String(n).padStart(2, '0');
  const OFF = 6 * 3600 * 1000;
  const KEY = 'propio_shift_tracker_state_es_v4';
  const state = JSON.parse(localStorage.getItem(KEY));
  state.gapAnnotations = {};
  let d = Math.floor((Date.now() - OFF) / 86400000) * 86400000 - 86400000, days = 0, total = 0;
  const start = k => new Date(d + (420 + 14 * k) * 60000 + OFF).toISOString();
  while (days < 10) {
    const x = new Date(d);
    if (x.getUTCDay() !== 0) {
      const key = pad(x.getUTCMonth() + 1) + '/' + pad(x.getUTCDate()) + '/' + x.getUTCFullYear();
      const bucket = state.gapAnnotations[key] = {};
      for (const [k, label] of [[3, 'break'], [9, 'lunch'], [15, 'other']]) {
        if (k >= cfg.perDay) continue;
        bucket['prev|' + start(k - 1) + '|cur|' + start(k)] = { label, note: 'nota ' + label };
        total++;
      }
      days++;
    }
    d -= 86400000;
  }
  localStorage.setItem(KEY, JSON.stringify(state));
  return total;
}
"""

def stable_text(pg, minimum=600, limit=12000):
    pg.wait_for_timeout(minimum)
    last, same, waited = None, 0, minimum
    while waited < limit:
        text = pg.evaluate("document.body.innerText")
        same = same + 1 if text == last else 0
        if same >= 3:
            return text
        last = text
        pg.wait_for_timeout(250)
        waited += 250
    return '__SIN_ESTABILIZAR__\n' + (last or '')

def click(pg, selector):
    if not pg.evaluate("s => { const e = document.querySelector(s); if (e) e.click(); return !!e; }", selector):
        raise RuntimeError('no existe ' + selector)

def open_details(pg):
    pg.evaluate("document.querySelectorAll('.app-page:not([hidden]) details').forEach(d => { d.open = true; })")

def capture(browser, public, a):
    srv = Server(public)
    errors, out = [], {}
    try:
        ctx = browser.new_context(viewport={'width': 665, 'height': 821}, timezone_id='America/Tegucigalpa', locale='es-HN')
        ctx.route('**/*.supabase.co/**', accepting_cloud)
        ctx.clock.set_fixed_time(a.now)
        ctx.add_init_script(DETERMINISM_JS)
        info = seed_all(ctx, srv.base, a.years, a.per_day, a.windows)
        pg = ctx.new_page()
        pg.goto(srv.base + '/zz-seed')
        info['huecos'] = pg.evaluate(GAPS_SEED_JS, {'perDay': a.per_day})
        pg.close()
        pg = open_app(ctx, srv.base, errors)
        wait_upload_idle(pg)
        # Los avisos emergentes aparecen y se van según el momento: no se comparan.
        pg.add_style_tag(content='#toast, #gameToastStack { display: none !important; }')

        for n in range(9):
            if n:
                click(pg, '#dayPrevBtn')
            out['inicio_%d_dias_atras' % n] = stable_text(pg)
            if n == 2:  # día con huecos clasificados: también la lista de llamadas
                click(pg, '[data-blocks-view=calls]')
                out['inicio_2_dias_atras_llamadas'] = stable_text(pg)
                click(pg, '[data-blocks-view=blocks]')

        def page(name):
            click(pg, 'button.sidebar-link[data-page=%s]' % name)

        page('finance')
        out['finanzas_gastos'] = stable_text(pg)
        click(pg, '#financeTabToggle [data-fin-tab=metas]')
        out['finanzas_metas'] = stable_text(pg)
        click(pg, '#financeTabToggle [data-fin-tab=gastos]')
        click(pg, '#financeSpentBtn')
        pg.evaluate("document.querySelector('#financeSpentAmountInput').value = '1.00'")
        click(pg, '#financeSpentSaveBtn')
        out['finanzas_tras_gasto'] = stable_text(pg)
        click(pg, '#financeSpentUndoBtn')
        out['finanzas_tras_deshacer'] = stable_text(pg)

        page('reports')
        for tab in ['hoy', 'ciclo', 'semana', 'detalle', 'meses']:
            click(pg, '#rptTabs [data-rpt-tab-btn=%s]' % tab)
            pg.wait_for_timeout(300)
            open_details(pg)
            # «Ciclo» completa el total unos segundos después.
            out['reportes_' + tab] = stable_text(pg, 7000 if tab == 'ciclo' else 1200, 20000)
        for n in (1, 2, 3):
            click(pg, '#rptMonthlyPrevBtn')
            out['reportes_meses_%d_atras' % n] = stable_text(pg)

        for name in ('calendar', 'paydates'):
            page(name)
            out[name] = stable_text(pg)
        if pg.evaluate("!!document.querySelector('#storageConflictBanner.show')"):
            errors.append('se mostró el aviso de otra pestaña: la captura no vale')
        ctx.close()
        return out, info, errors
    finally:
        srv.close()

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('before')
    ap.add_argument('after')
    ap.add_argument('years', nargs='?', type=float, default=2)
    ap.add_argument('per_day', nargs='?', type=int, default=24)
    ap.add_argument('--windows', type=int, default=20)
    ap.add_argument('--now', default='2026-12-14T16:00:00Z')
    ap.add_argument('--out')
    a = ap.parse_args()
    with sync_playwright() as p:
        browser = p.chromium.launch(channel='chromium')
        left, info, left_errors = capture(browser, a.before, a)
        right, _, right_errors = capture(browser, a.after, a)
        browser.close()
    different = {}
    for key in sorted(set(left) | set(right)):
        x, y = left.get(key, ''), right.get(key, '')
        if x != y or x.startswith('__SIN_ESTABILIZAR__'):
            different[key] = list(difflib.unified_diff(x.splitlines(), y.splitlines(), 'antes', 'despues', lineterm='', n=1))
    if a.out:
        with open(a.out, 'w') as f:
            json.dump({'antes': left, 'despues': right, 'distintas': different}, f, ensure_ascii=False, indent=1)
    errors = (left_errors + right_errors)[:3]
    repeated = sorted(k for k in left if k.startswith('inicio_') and list(left.values()).count(left[k]) > 1)
    print(json.dumps(info, ensure_ascii=False))
    print('claves: %d, distintas: %d, errores: %s' % (len(left), len(different), errors))
    if repeated:
        print('OJO, pantallas de Inicio con el mismo texto (¿no cambió de día?):', repeated)
    for key, lines in different.items():
        print('== ' + key)
        print('\n'.join(lines[:12]))
    sys.exit(1 if different or errors else 0)

if __name__ == '__main__':
    main()
