import sys, json, time
sys.path.insert(0, '/tmp/m')
exec(open('/tmp/m/anim.py').read().split("srv = Server")[0].replace("args = ap.parse_args()", "args = ap.parse_args([])"))
JS = """() => { const out = []; let e = document.getElementById('callsStatusCard');
  while (e && e !== document.documentElement) { const cs = getComputedStyle(e); const b = e.getBoundingClientRect();
    out.push([e.tagName + (e.id ? '#' + e.id : '') + (e.className ? '.' + String(e.className).trim().split(/\\s+/).join('.') : ''), cs.display, cs.visibility, e.hidden, Math.round(b.width) + 'x' + Math.round(b.height)]); e = e.parentElement; }
  return out; }"""
srv = Server('/tmp/pub_main')
try:
    with sync_playwright() as p:
        b = p.chromium.launch(channel='chromium'); ctx = new_context(b)
        seed(ctx, srv.base, 1, 24); set_settings(ctx, srv.base, 'dark', False)
        w = open_app(ctx, srv.base, settle=5.0); w.close()
        pg = open_app(ctx, srv.base, settle=3.0); pg.set_viewport_size({'width': 1366, 'height': 800}); time.sleep(1)
        print('ANTES de llamar:'); [print(' ', r) for r in pg.evaluate(JS)[:6]]
        pg.evaluate("document.getElementById('callControlBtn').click()"); time.sleep(2.0)
        print('LLAMADA EN CURSO:'); [print(' ', r) for r in pg.evaluate(JS)[:6]]
        print('toast/otros:', pg.evaluate("() => [document.getElementById('callControlLabel')?.textContent, document.getElementById('callsStatusTextTitle')?.textContent]"))
        b.close()
finally:
    srv.close()
