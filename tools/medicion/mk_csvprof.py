# Crea csvprof.py a partir de csvimp2.py (agrega --prof RUTA.json: perfil de CPU CDP solo durante «Importar»). Uso: cd /tmp/m && python3 mk_csvprof.py
s = open('csvimp2.py', encoding='utf-8').read()
s = s.replace("ap.add_argument('--hash', action='store_true')", "ap.add_argument('--hash', action='store_true'); ap.add_argument('--prof', default='')")
s = s.replace("t1 = time.time(); pg.evaluate(\"document.getElementById('mochiImportBtn').click()\")",
 "t1 = time.time()\n                if a.prof:\n                    cdp.send('Profiler.enable'); cdp.send('Profiler.setSamplingInterval', {'interval': 400}); cdp.send('Profiler.start')\n                pg.evaluate(\"document.getElementById('mochiImportBtn').click()\")")
s = s.replace("                time.sleep(3)\n                out['t_end']", "                if a.prof:\n                    json.dump(cdp.send('Profiler.stop')['profile'], open(a.prof, 'w'))\n                time.sleep(3)\n                out['t_end']")
open('csvprof.py', 'w', encoding='utf-8').write(s)
