# Genera /tmp/m/c10.csv: CSV estilo Mochi de 10 años (3,120 días sin domingos hasta AYER, 60 llamadas por día = 187,200 filas). Uso: mkdir -p /tmp/m && python3 gen_c10.py
import datetime as dt
now = dt.datetime.now(dt.timezone.utc) - dt.timedelta(hours=6)
d = now.date() - dt.timedelta(days=1); days = []
while len(days) < 3120:
    if d.weekday() != 6: days.append(d)
    d -= dt.timedelta(days=1)
days.reverse()
def hora(k):
    m = 420 + 8 * k; h = m // 60; mi = m % 60
    return f"{(h % 12) or 12}:{mi:02d} {'PM' if h >= 12 else 'AM'}"
with open('/tmp/m/c10.csv', 'w', newline='') as f:
    f.write('Service Date,Start Time,Quantity,Earnings,Billable,Dropped\r\n')
    for d in days:
        for k in range(60): f.write(f"{d.month:02d}/{d.day:02d}/{d.year},{hora(k)},7,$0.35,Yes,No\r\n")
