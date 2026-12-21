# Uso: python3 -I fin.py PUBLIC [AÑOS=5] [POR_DIA=50] [--windows 20] [--cpu 1] [--out f.json]
# Mide las acciones de Finanzas y «mes anterior» de Reportes: clic -> siguiente pintado (frame_ms) y tareas largas (>=50 ms).
# frame_ms NO incluye el trabajo diferido tras pintar: ese aparece en «largas» (p. ej. preparar la subida a la nube al guardar).
# Reescrito el 21-dic-2026 (el original del chat de #654 se perdió con su sandbox): sus cifras NO se comparan con las de aquel.
# Siembra llamadas y turnos (common.py) + Finanzas y ventanas Higher Rate inventadas. La nube falsa acepta la subida.
# Cada acción se comprueba (campo «ok»): si algo no cambió, la cifra no vale.
import sys, json, time, argparse
sys.path.insert(0, '/tmp/m')
from common import *

# Se ejecuta en la página zz-seed, después de common.seed. Usa la fecha de la página (respeta el reloj fijo).
FIN_SEED_JS = r"""
(cfg) => {
  const pad = n => String(n).padStart(2, '0');
  const KEY = 'propio_shift_tracker_settings_es_v1';
  const settings = JSON.parse(localStorage.getItem(KEY));
  const row = (id, name, categoryId, target, assigned, priority, kind) =>
    ({ id, name, categoryId, targetAmount: target, assignedAmount: assigned, priority, kind });
  settings.exchangeRate = 26.2;
  settings.currencyLabel = 'L';
  settings.financeCategories = {
    casa: { rows: [row('r1', 'Alquiler', 'casa', 400, 100, 1, 'gasto')] },
    servicios: { rows: [row('r2', 'Internet', 'servicios', 45, 45, 2, 'gasto'), row('r3', 'Energía', 'servicios', 60, 0, 3, 'gasto')] },
    transporte: { rows: [row('r4', 'Transporte', 'transporte', 80, 20, 4, 'gasto')] },
    comida: { rows: [row('r5', 'Comida', 'comida', 250, 130, 5, 'gasto')] },
    deuda: { rows: [] },
    ahorro: { rows: [row('m1', 'Fondo de emergencia', 'ahorro', 1500, 300, 1, 'meta')] },
    otro: { rows: [] }
  };
  const tiers = ['bronze', 'silver', 'gold'];
  const now = new Date();
  settings.higherRateWindows = Array.from({ length: cfg.windows }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    return { id: 'hr' + i, date: pad(d.getMonth() + 1) + '/' + pad(d.getDate()) + '/' + d.getFullYear(),
      start: i % 5 === 4 ? '22:00' : '09:00', end: i % 5 === 4 ? '02:00' : '11:00', tier: tiers[i % 3] };
  });
  localStorage.setItem(KEY, JSON.stringify(settings));
  return { windows: settings.higherRateWindows.length, rows: 6 };
}
"""

H = {'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*'}
pushes = []
def accepting_cloud(route):
    req = route.request
    if req.method == 'OPTIONS':
        route.fulfill(status=204, headers=H); return
    body = '[]'
    if '/rpc/push_user_data_v2' in req.url:
        pushes.append(time.time())
        body = json.dumps({'updated_at': '2026-12-01T00:00:00.%06d+00:00' % len(pushes)})
    route.fulfill(status=200, headers={**H, 'content-type': 'application/json'}, body=body)

def seed_all(ctx, base, years, per_day, windows):
    info = seed(ctx, base, years, per_day)
    pg = ctx.new_page()
    pg.goto(base + '/zz-seed')
    info.update(pg.evaluate(FIN_SEED_JS, {'windows': windows}))
    pg.close()
    return info

def open_app(ctx, base, errors):
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: errors.append(str(e)[:200]))
    pg.goto(base + '/app.html', wait_until='commit')
    pg.wait_for_function("document.body && document.body.classList.contains('app-ready')", timeout=240000)
    return pg

def wait_upload_idle(pg, quiet=8, limit=150):
    # wait_for_timeout (no time.sleep) para que corran los manejadores de la nube falsa.
    start = time.time()
    while time.time() - start < limit:
        pg.wait_for_timeout(1000)
        if time.time() - (pushes[-1] if pushes else start) >= quiet:
            return True
    return False

CLICK_JS = """([selector, wait, value, target]) => new Promise(res => {
  const T = window.__t;
  const el = document.querySelector(selector);
  if (!el) { res({ err: 'no existe ' + selector }); return; }
  if (value !== null) {
    const input = document.querySelector(target);
    if (!input) { res({ err: 'no existe ' + target }); return; }
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  if (el.disabled) { res({ err: 'deshabilitado ' + selector }); return; }
  const n0 = T.longtasks.length, t0 = performance.now();
  let frame = null;
  el.click();
  const sync = performance.now() - t0;
  requestAnimationFrame(() => setTimeout(() => { frame = Math.round(performance.now() - t0); }, 0));
  setTimeout(() => {
    // largas = [ms desde el clic, duración]: las que empiezan después del pintado son trabajo diferido (p. ej. preparar la subida).
    const largas = T.longtasks.slice(n0).map(x => [Math.round(x[0] - t0), x[1]]);
    res({ frame_ms: frame, sync_ms: Math.round(sync), long_max_ms: Math.max(0, ...largas.map(x => x[1])), largas });
  }, wait);
})"""

STATE_JS = """() => {
  const s = JSON.parse(localStorage.getItem('propio_shift_tracker_settings_es_v1'));
  return {
    spent: (s.financeSpentOutside || []).filter(r => !r.cleared).length,
    reserved: Object.values(s.financeCategories || {}).flatMap(c => c.rows).reduce((a, r) => a + Number(r.assignedAmount || 0), 0),
    page: (document.querySelector('.app-page:not([hidden])') || {}).id || '',
    modal: !!document.querySelector('#financeSpentModal.open, #financeSpentModal.show, #financeSpentModal[aria-hidden="false"]'),
    month: (document.getElementById('rptMonthlyRangeLabel') || {}).textContent || ''
  };
}"""

def run(public, years, per_day, windows, cpu):
    srv = Server(public)
    out = {'years': years, 'per_day': per_day, 'cpu': cpu, 'acciones': []}
    errors = []
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(channel='chromium')
            ctx = browser.new_context(viewport={'width': 665, 'height': 821}, timezone_id='America/Tegucigalpa', locale='es-HN')
            ctx.route('**/*.supabase.co/**', accepting_cloud)
            out['seed'] = seed_all(ctx, srv.base, years, per_day, windows)
            ctx.add_init_script(TIMING_INIT.replace('/*PROFILE*/', ''))
            pg = open_app(ctx, srv.base, errors)
            out['subida_terminada'] = wait_upload_idle(pg)
            if cpu > 1:
                ctx.new_cdp_session(pg).send('Emulation.setCPUThrottlingRate', {'rate': cpu})

            def act(name, selector, check, value=None, target=None, wait=2500):
                before = pg.evaluate(STATE_JS)
                r = pg.evaluate(CLICK_JS, [selector, wait, value, target])
                after = pg.evaluate(STATE_JS)
                r['ok'] = 'err' not in r and check(before, after)
                r['accion'] = name
                out['acciones'].append(r)
                pg.wait_for_timeout(700)

            link = lambda page: 'button.sidebar-link[data-page=%s]' % page
            on = lambda page_id: (lambda b, a: a['page'] == page_id)
            act('ir_a_finanzas_1', link('finance'), on('pageFinance'))
            act('abrir_ya_lo_gaste', '#financeSpentBtn', lambda b, a: a['modal'])
            act('guardar_gasto', '#financeSpentSaveBtn', lambda b, a: a['spent'] == b['spent'] + 1,
                value='1.00', target='#financeSpentAmountInput')
            act('deshacer_gasto', '#financeSpentUndoBtn', lambda b, a: a['spent'] == b['spent'] - 1)
            act('aplicar_reserva', '#financeGastosList [data-fin-apply=r1]', lambda b, a: abs(a['reserved'] - b['reserved'] - 1) < 0.001,
                value='1', target='#financeGastosList .fin-row[data-fin-row=r1] [data-fin-reservation-input]')
            for n in (2, 3):
                act('ir_a_inicio_%d' % (n - 1), link('home'), on('pageHome'))
                act('ir_a_finanzas_%d' % n, link('finance'), on('pageFinance'))
            act('ir_a_reportes', link('reports'), on('pageReports'))
            pg.evaluate("document.querySelector('#rptTabs [data-rpt-tab-btn=meses]').click()")
            pg.wait_for_timeout(1500)
            for n in (1, 2):
                act('reportes_mes_anterior_%d' % n, '#rptMonthlyPrevBtn', lambda b, a: a['month'] != b['month'])
            out['errores'] = errors[:3]
            browser.close()
    finally:
        srv.close()
    return out

if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('public')
    ap.add_argument('years', nargs='?', type=float, default=5)
    ap.add_argument('per_day', nargs='?', type=int, default=50)
    ap.add_argument('--windows', type=int, default=20)
    ap.add_argument('--cpu', type=int, default=1)
    ap.add_argument('--out')
    a = ap.parse_args()
    result = run(a.public, a.years, a.per_day, a.windows, a.cpu)
    if a.out:
        with open(a.out, 'w') as f:
            json.dump(result, f, ensure_ascii=False, indent=1)
    print(json.dumps({k: v for k, v in result.items() if k != 'acciones'}, ensure_ascii=False))
    for r in result['acciones']:
        print('%-26s ok=%-5s frame=%s ms  largas(desde, dura)=%s%s' % (r['accion'], r['ok'], r.get('frame_ms'), r.get('largas'),
              '  ' + r['err'] if 'err' in r else ''))
    sys.exit(0 if all(r['ok'] for r in result['acciones']) and not result['errores'] else 1)
