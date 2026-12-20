# Medición del CSV rápido (4.1.7). Cada bloque en SU llamada de bash (tope 300 s). Requiere /tmp/m con common.py y csvimp.py (APÉNDICES) y Playwright Python.
# 1) Builds públicos: main antes de 4.1.7 (a6ef587) y la rama
cd /tmp/repo && git worktree add -q /tmp/wt_main a6ef587 && cd /tmp/wt_main && ln -s /tmp/repo/node_modules node_modules && npm run build 2>&1 | tail -2 && cp -r public /tmp/pub_main
cd /tmp/repo && npm run build 2>&1 | tail -1 && rm -rf /tmp/pub_new && cp -r public /tmp/pub_new
# 2) CSV de 10 años (93,600 / 187,200 filas) en /tmp (cambia la ruta de salida del script)
sed -i 's#/mnt/user-data/outputs/#/tmp/#' /tmp/m/gen_csv.py && python3 /tmp/m/gen_csv.py
# 3) Una corrida (cambia P=main|new, N y las banderas; --years 5 --perday 60 = 5 años ya guardados; --throttle 4 = PC lenta; --commit = también guarda)
cd /tmp/m && P=new; N=8000; python3 -I csvimp.py --public /tmp/pub_$P --csv /tmp/propio_10_anios_60_por_dia.csv --n $N --which first --commit 2>&1 | grep '^{' | python3 -c "import sys,json; d=json.loads(sys.stdin.read()); print('$P', {k:d.get(k) for k in ['rows','preview_s','commit_s','longtasks_n','longtask_max_ms','longtask_max_ms_total','texts','errors','preview_error','commit_error']})"
# 4) 24,000 filas: --wait 240 (main: --wait 270 y SIN --commit); CSV completo: --n 0 --wait 240, solo esa corrida en la llamada.
# Nota: csvimp.py del apéndice trae el CSV por defecto en /mnt/user-data/uploads/propio_10_anios_60_por_dia.csv; usa --csv para apuntar a /tmp.
