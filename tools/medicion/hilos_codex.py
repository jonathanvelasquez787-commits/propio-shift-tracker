# Uso: python3 -I hilos_codex.py N                      -> lista los hilos de revisión del PR N (id PRRT_…, resuelto, comentarios)
#      python3 -I hilos_codex.py N PRRT_xxx "texto"     -> responde en ese hilo Y lo resuelve (GraphQL; el texto va en español, termina con la firma de Claude Code)
# Un PR queda «blocked» mientras haya hilos sin resolver aunque el CI esté verde (regla 0.28). Token en /tmp/.tk.
import json, urllib.request, sys
N = int(sys.argv[1])
T = open('/tmp/.tk').read().strip()
H = {'Authorization': 'Bearer ' + T, 'Accept': 'application/vnd.github+json', 'Content-Type': 'application/json'}
def gql(q, v=None):
    r = json.load(urllib.request.urlopen(urllib.request.Request('https://api.github.com/graphql', data=json.dumps({'query': q, 'variables': v or {}}).encode(), headers=H), timeout=40))
    if r.get('errors'): print('GQL errores:', r['errors'])
    return r
if len(sys.argv) == 2:
    q = 'query($n:Int!){repository(owner:"jonathanvelasquez787-commits",name:"propio-shift-tracker"){pullRequest(number:$n){reviewThreads(first:50){nodes{id isResolved path line comments(first:10){nodes{databaseId author{login} body}}}}}}}'
    for t in gql(q, {'n': N})['data']['repository']['pullRequest']['reviewThreads']['nodes']:
        print(t['id'], '| resuelto', t['isResolved'], '|', t['path'], t['line'], '| comentarios', [c['databaseId'] for c in t['comments']['nodes']])
        for c in t['comments']['nodes']: print('   ', c['author']['login'], ':', c['body'][:300].replace('\n', ' '))
else:
    tid, body = sys.argv[2], sys.argv[3]
    print(gql('mutation($id:ID!,$b:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$id,body:$b}){comment{databaseId}}}', {'id': tid, 'b': body}).get('data'))
    print(gql('mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{isResolved}}}', {'id': tid}).get('data'))
