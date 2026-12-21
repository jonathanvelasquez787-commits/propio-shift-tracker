import sys, json
d = json.loads(sys.stdin.read().strip().splitlines()[-1])
tot = []; mx = []
for c in d['clics']:
    lt = c['lt']; s = sum(x[1] for x in lt); tot.append(s); mx.append(max([x[1] for x in lt] or [0]))
    print('  %-8s tareas>=50ms: %s suma=%d ms  PUSH: %s' % (c['tab'], lt, s, [(r[0], r[3]) for r in c['rpc'] if r[1] == 'push_user_data_v2']))
st = tot[1:]; sm = mx[1:]
print('  >> %d años: media de la suma de tareas largas por clic (sin el 1.º) = %d ms; tarea más larga media = %d ms' % (d['years'], sum(st)/len(st), sum(sm)/len(sm)))
