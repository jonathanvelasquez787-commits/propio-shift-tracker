# Uso: python3 -I estado_pr.py N      (token en /tmp/.tk, umask 077; NO lo imprimas)
# Una línea: head, mezclado, mergeable_state, check-runs y estado del comentario de Codex (commit revisado, status, hallazgos).
# Espera con: for i in 1 2 3 4; do sleep 58; python3 -I estado_pr.py N; done   (tope 300 s por llamada de bash)
import json, urllib.request, re, sys
N = sys.argv[1]
T = open('/tmp/.tk').read().strip(); R = 'https://api.github.com/repos/jonathanvelasquez787-commits/propio-shift-tracker'
H = {'Authorization': 'Bearer ' + T, 'Accept': 'application/vnd.github+json'}
def get(u): return json.load(urllib.request.urlopen(urllib.request.Request(u, headers=H), timeout=40))
p = get(R + '/pulls/' + N); sha = p['head']['sha']
cks = ' | '.join(f"{c['name']} {c['status']} {c['conclusion']}" for c in get(R + '/commits/' + sha + '/check-runs').get('check_runs', []))
cx = 'sin comentario de Codex'
for c in get(R + '/issues/' + N + '/comments'):
    m = re.search(r'codex-review-state:v1 (\{.*?\}) -->', c['body'], re.S)
    if m:
        d = json.loads(m.group(1))['code_review']
        cx = f"codex sha {str(d['commit_sha'])[:7]} status {d['status']} findings {d['has_any_findings']} sin_resolver {d['has_unresolved_findings']}"
print(f"head {sha[:7]} | merged {p['merged']} | {p['mergeable_state']} | {cks} | {cx}")
