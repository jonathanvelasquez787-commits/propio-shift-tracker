import sys, json, collections, os
prof = json.load(open(sys.argv[1])); top = int(sys.argv[2]) if len(sys.argv) > 2 else 12
nodes = {n['id']: n for n in prof['nodes']}; d = prof['timeDeltas']; self_t = collections.Counter()
for i, s in enumerate(prof['samples']): self_t[s] += (d[i+1] if i+1 < len(d) else 0) / 1000
tot = sum(self_t.values()); agg = collections.Counter()
for nid, t in self_t.items():
    cf = nodes[nid]['callFrame']; agg[f"{cf['functionName'] or '(anon)'} {os.path.basename(cf['url'])}:{cf['lineNumber']+1}"] += t
print('total ms', round(tot))
for k, v in agg.most_common(top): print(f"{round(v):>8} ms {round(100*v/tot):>3}%  {k}")
