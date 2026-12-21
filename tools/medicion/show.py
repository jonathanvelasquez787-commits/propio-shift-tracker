import sys,json
for l in sys.stdin:
    if l.startswith('RESULT '):
        o=json.loads(l[7:])
        for k in ('preview_s','reload_when','reload_after_s','reopen_ready_s','reopen_dbg','reopen_text','reopen_html_cls','reopen_ready_state','reopen_text_err','console','state','game','errors','fatal','commit_error','state_error'):
            print(k, json.dumps(o.get(k))[:700])
    elif 'agent-proxy' not in l: print(l[:200].rstrip())
