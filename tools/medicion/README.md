# Scripts de medición (solo herramientas)

Estos scripts sirven para MEDIR la app (rapidez al abrir, pestañas, caché, animaciones, importar/exportar, guardado) comparando `main` contra una rama. **No son pruebas**: ningún archivo termina en `.test.mjs`, así que no los corre `node --test`, ni el CI, ni `check-production-criteria`, ni el build. No cambian la app ni se publican.

## Qué necesitas
- Python 3 con Playwright (`pip install playwright` y Chromium; los scripts abren `channel='chromium'`).
- Node 20 o más nuevo para los dos `.mjs`.
- UNA sola CPU y nada más corriendo: las cifras dependen de la máquina.

## Rutas fijas (así fueron escritos; no se cambiaron para no cambiar lo que miden)
Casi todos los `.py` hacen `sys.path.insert(0, '/tmp/m')` y `from common import *`, así que **las herramientas deben estar en `/tmp/m`**:

```bash
mkdir -p /tmp/m && cp -r tools/medicion/. /tmp/m/
```

Otras rutas que usan: `/tmp/pub_main` (build de `main`), `/tmp/pub_new` (build de la rama), `/tmp/repo` (clon con `npm install` y `npm run build`), `/tmp/wt` y `/tmp/wt_main` (worktrees), `/tmp/res/` (resultados de `anim.py`), `/tmp/export10y.json`, `/tmp/exp5.json`, y `/mnt/user-data/outputs/` en `gen_csv.py` (cambia la ruta de salida dentro del script). Cada build público se hace con `npm run build` y se copia: `cp -r public /tmp/pub_main`.

## Reglas para medir
- No compares cifras de una sesión con las de otra: corre `main` y la rama en la MISMA sesión, con el mismo script, alternando (3-4 corridas como mínimo). Una diferencia dentro del ruido se dice «mismo rango», no «mejoró».
- Cada corrida larga en SU llamada, con `timeout` menor a 300 s; los procesos en segundo plano mueren.
- Los datos sembrados son inventados (`common.py`, `gen_csv.py`). No pongas aquí datos reales, correos, nombres ni tokens.

## Índice
**Base**
- `common.py`: servidor local de archivos (`Server`), contexto de Chromium con la nube falsa (`new_context`, `fake_cloud`) y siembra de llamadas inventadas (`seed(ctx, base, años, por_día)`).

**Abrir la app y perfiles de CPU**
- `measure.py PUBLIC CORRIDAS AÑOS POR_DÍA [THROTTLE]`: tiempo hasta «app-ready» y hasta «usable».
- `open4.py PUBLIC N`: N aperturas seguidas en el mismo contexto (10 años, 24/día); la 1.ª se reporta aparte. `open5.py`: lo mismo con 5 años a 60/día.
- `reload3.py PUBLIC AÑOS POR_DÍA SEGUNDOS`: recarga con `goto /app.html` y comprueba que abre.
- `prof.py PUBLIC AÑOS POR_DÍA SALIDA.json [THROTTLE]`: perfil de CPU (CDP) de la apertura. `prof2.py`: perfila la 2.ª apertura, después de una que migra.
- `analyze.py PERFIL.json [filtro]`: fases A (hasta app-ready), B (hasta usable) y C. `an2.py PERFIL.json [TOP]`: tiempo propio por función.

**IndexedDB y guardado**
- `idb.py PUBLIC`: lecturas de `propio-calls-v1` y `propio-events-v1` (getAll, ordenar, JSON.parse).
- `chunk.py PUBLIC`: guardar por mes como texto contra guardar como objetos.
- `save.py PUBLIC`: costo de guardar 1 llamada (hoy) contra reescribir el mes completo.

**Exportar, importar, CSV**
- `expimp.py`: exporta con `#exportBtn` (10 años, 24/día) a `/tmp/export10y.json`. `expimp2.py AÑOS RUTA.json`: igual a 60/día.
- `imp.py`: importa `/tmp/export10y.json` con `#importJsonFile`, confirma y lee IndexedDB antes y después. `imp6.py`: importa `/tmp/exp5.json` y luego abre perfilando.
- `gen_csv.py`: genera dos CSV de prueba (5 y 10 años, 60/día).
- `csvimp.py --public /tmp/pub_main --years 5 --perday 60 --n 2000 --which first [--commit] [--throttle 4] [--profile OUT.json]`: mide «Pegar Llamadas → Importar CSV».
- `medir_csv.sh`: receta con los bloques de la medición del CSV rápido; cada bloque va en su propia llamada.

**Pestañas, caché y textos (Reportes, Inicio)**
- `tabs.py PUBLIC AÑOS POR_DÍA [THROTTLE] [CICLOS]` y `show_tabs.py` (`python3 -I tabs.py … | python3 show_tabs.py`): tareas largas (≥50 ms) tras cada cambio de pestaña de Reportes.
- `blocks.py PUBLIC`: pastilla Bloques/Llamadas de Inicio.
- `texts2.py PUBLIC SALIDA.json`: textos de las pantallas con reloj y azar fijos; corre main y la rama y compara los dos JSON con `difflib`.
- `sync_check.py PUBLIC`: ¿hay `fetch` a `/rpc/` y tareas largas tras un clic? `prof_tab.py PUBLIC`: perfil de CPU de lo que corre tras el clic (usa un build sin Terser para leer los nombres).

**Animaciones**
- `anim.py --theme dark --states idle,call,goal`: reposo con CDP `Performance.getMetrics`, animación encendida/apagada (A/B/A/B). Escribe en `/tmp/res/anim.jsonl`. `anim_show.py` (lee la salida por stdin) y `anim_sum.py` (resume `/tmp/res/anim.jsonl`).
- `dbg_call.py`: estilos calculados de la tarjeta de estado de llamadas.

**Node**
- `bench_higher_rate.mjs RAIZ`: suma del bonus de higher rate, una suma por tarea; uso en su primera línea de comentarios.
- `pausas_worker.mjs`: ¿el plan del worker (todo cerrado) se entera de una pausa ya tomada? Importa `/tmp/repo/extension/propio-bridge/worker-plan.js`.

**Ayudas de PR (necesitan un token en `/tmp/.tk`, que NO se sube nunca)**
- `estado_pr.py N`: una línea con el estado del PR (head, mezclado, checks, comentario de Codex).
- `hilos_codex.py N [PRRT_… "texto"]`: lista, responde y resuelve los hilos de revisión.
