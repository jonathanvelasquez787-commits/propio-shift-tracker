import sys, json
for l in sys.stdin:
    l = l.strip()
    if not l.startswith('{'): continue
    d = json.loads(l)
    if 'info' in d:
        i = d['info']; print('ESTADO', d['theme'], d['state'], '| html:', i['cls'], '| paleta:', i['palette'], '| aviso:', i['badgeDisplay'], '| ganancia-hoy visible:', (i['earnings'] or {}).get('inView'), '| ganancia-ciclo visible:', (i['cycle'] or {}).get('inView'))
        print('   infinitas corriendo:', d['anims'])
    elif 'state' in d:
        print('  ', d['state'].ljust(5), d['variant'].ljust(17), 'tareas %5.1f%%  script %4.1f%%  estilo %4.1f%% (%5.1f/s)  hilo %5.1f%%  proceso %5.1f%%' % (d['task_pct'], d['script_pct'], d['style_pct'], d['style_per_s'], d['thread_pct'], d['proc_pct']))
