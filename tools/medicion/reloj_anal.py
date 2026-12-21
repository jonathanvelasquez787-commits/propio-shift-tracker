# Uso: python3 -I reloj_anal.py /tmp/prof_reloj_reports.json [TOP=40]  (tiempo inclusivo y propio por función, en ms por segundo de ventana)
import json, sys, collections
prof = json.load(open(sys.argv[1])); top = int(sys.argv[2]) if len(sys.argv) > 2 else 40
nodes = {n['id']: n for n in prof['nodes']}; parent = {}
for n in prof['nodes']:
    for c in n.get('children', []): parent[c] = n['id']
dl = prof['timeDeltas']; S = prof['samples']
name = lambda i: (nodes[i]['callFrame']['functionName'] or '(anon)') + ':' + str(nodes[i]['callFrame']['lineNumber'] + 1)
dur = sum(dl) / 1e6
inc = collections.Counter(); own = collections.Counter(); busy = 0
for k, s in enumerate(S):
    dt = (dl[k + 1] if k + 1 < len(dl) else 0) / 1000
    nm = name(s)
    if nm.startswith('(idle)') or nm.startswith('(program)') or nm.startswith('(root)'): continue
    busy += dt; own[nm] += dt
    seen = set(); i = s
    while i is not None:
        n2 = name(i)
        if n2 not in seen: inc[n2] += dt; seen.add(n2)
        i = parent.get(i)
print('ventana %.1f s, CPU ocupada %.0f ms (%.0f ms/s)' % (dur, busy, busy / dur))
print('--- INCLUSIVO (ms por segundo)')
for k, v in inc.most_common(top): print('%7.1f  %s' % (v / dur, k))
print('--- PROPIO (ms por segundo)')
for k, v in own.most_common(25): print('%7.1f  %s' % (v / dur, k))
# --- ÁRBOL (ms por segundo; poda < MIN ms/s), solo con 3.er argumento = nombre de la raíz (p.ej. w:10) o 'ALL'
if len(sys.argv) > 3:
    root = sys.argv[3]; MIN = float(sys.argv[4]) if len(sys.argv) > 4 else 1.5
    tot = collections.Counter()
    for k, s in enumerate(S):
        dt = (dl[k + 1] if k + 1 < len(dl) else 0) / 1000
        i = s
        while i is not None: tot[i] += dt; i = parent.get(i)
    def show(i, d):
        for c in sorted(nodes[i].get('children', []), key=lambda c: -tot[c]):
            if tot[c] / dur < MIN: continue
            print('%s%6.1f  %s' % ('  ' * d, tot[c] / dur, name(c))); show(c, d + 1)
    print('--- ÁRBOL desde', root)
    for i, n in nodes.items():
        if root == 'ALL' and n['callFrame']['functionName'] == '(root)': show(i, 0)
        elif name(i) == root and tot[i] / dur >= MIN: print('%6.1f  %s' % (tot[i] / dur, name(i))); show(i, 1); break
