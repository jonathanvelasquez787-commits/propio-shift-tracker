import sys, json, os
from collections import defaultdict
d = json.load(open(sys.argv[1])); prof = d['profile']
phases = {'A_hasta_app-ready': (d['profStart'], d['ready']), 'B_app-ready_hasta_usable': (d['ready'], d['fin']), 'C_despues_de_usable': (d['fin'], 1e12)}
sel = sys.argv[2] if len(sys.argv) > 2 else None
thr = float(sys.argv[3]) if len(sys.argv) > 3 else 120
maxdepth = int(sys.argv[4]) if len(sys.argv) > 4 else 14
nodes = {n['id']: n for n in prof['nodes']}
parent = {}
for n in prof['nodes']:
    for c in n.get('children', []): parent[c] = n['id']
def label(n):
    cf = n['callFrame']; nm = cf['functionName'] or '(anon)'
    u = os.path.basename(cf['url']) if cf['url'] else ''
    return f"{nm} {u}:{cf['lineNumber']+1}" if u else nm
samples, deltas = prof['samples'], prof['timeDeltas']
ts = []; c = 0
for x in deltas: c += x; ts.append(c / 1000.0)  # ms desde inicio del perfil
dur = [deltas[i+1] / 1000.0 if i + 1 < len(deltas) else 0 for i in range(len(samples))]
for pname, (a, b) in phases.items():
    if sel and sel not in pname: continue
    a0 = a - d['profStart']; b0 = b - d['profStart']
    self_t = defaultdict(float)
    for i, s in enumerate(samples):
        if a0 <= ts[i] < b0: self_t[s] += dur[i]
    total = sum(self_t.values())
    special = defaultdict(float)
    for nid, t in self_t.items():
        nm = nodes[nid]['callFrame']['functionName']
        if nm in ('(idle)', '(program)', '(garbage collector)'): special[nm] += t
    # inclusivo por nodo y por funcion
    incl_node = defaultdict(float); incl_fn = defaultdict(float); self_fn = defaultdict(float)
    for nid, t in self_t.items():
        seen = set(); x = nid
        self_fn[label(nodes[nid])] += t
        while x is not None:
            incl_node[x] += t
            k = label(nodes[x])
            if k not in seen: incl_fn[k] += t; seen.add(k)
            x = parent.get(x)
    print(f"\n===== {pname}: {total:.0f} ms de muestras | idle {special['(idle)']:.0f} | program {special['(program)']:.0f} | GC {special['(garbage collector)']:.0f} =====")
    print('-- TOP propio (self) --')
    for k, v in sorted(self_fn.items(), key=lambda kv: -kv[1])[:22]: print(f'{v:8.0f}  {k}')
    print('-- TOP inclusivo --')
    n = 0
    for k, v in sorted(incl_fn.items(), key=lambda kv: -kv[1]):
        if k.startswith('(root)') or k.startswith('(program)') or k.startswith('(idle)'): continue
        print(f'{v:8.0f}  {k}'); n += 1
        if n >= 32: break
    print('-- ARBOL (>= %d ms) --' % thr)
    def walk(nid, depth):
        t = incl_node.get(nid, 0)
        if t < thr or depth > maxdepth: return
        print(f"{'  '*depth}{t:6.0f}  {label(nodes[nid])}")
        for c in sorted(nodes[nid].get('children', []), key=lambda c: -incl_node.get(c, 0)): walk(c, depth + 1)
    root = prof['nodes'][0]['id']
    walk(root, 0)
