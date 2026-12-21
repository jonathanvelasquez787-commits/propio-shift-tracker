# Genera un CSV de prueba estilo Mochi de N años (312 días por año, sin domingos), 60 llamadas por día, hasta AYER (hora de Honduras).
# Uso: python3 -W ignore gen_csv_n.py AÑOS RUTA [--hoy]   (--hoy agrega las 60 filas de HOY; las futuras las omite el importador)
import sys, datetime as dt
years = float(sys.argv[1]); path = sys.argv[2]; hoy = '--hoy' in sys.argv
now = dt.datetime.now(dt.timezone.utc) - dt.timedelta(hours=6)
today = now.date(); per, step, dur = 60, 8, 7
def hora(k):
    m = 420 + step * k; h = m // 60; mi = m % 60
    return f"{(h % 12) or 12}:{mi:02d} {'PM' if h >= 12 else 'AM'}"
days = []; d = today - dt.timedelta(days=1); n = round(312 * years)
while len(days) < n:
    if d.weekday() != 6: days.append(d)
    d -= dt.timedelta(days=1)
days.reverse()
if hoy: days.append(today)
rows = 0
with open(path, 'w', encoding='utf-8', newline='') as f:
    f.write('Service Date,Start Time,Quantity,Earnings,Billable,Dropped\r\n')
    for d in days:
        for k in range(per):
            f.write(f"{d.month:02d}/{d.day:02d}/{d.year},{hora(k)},{dur},${dur*0.05:.2f},Yes,No\r\n"); rows += 1
print(rows, days[0], days[-1])
