# Genera los dos CSV de prueba (estilo Mochi). Los dos pasaron parseMochiCsv sin omitidas.
import datetime as dt
today=(dt.datetime.utcnow()-dt.timedelta(hours=6)).date()
def gen(years,path,per=60,step=8,dur=7):
    days=[];d=today-dt.timedelta(days=1);n=round(312*years)
    while len(days)<n:
        if d.weekday()!=6: days.append(d)
        d-=dt.timedelta(days=1)
    days.reverse(); rows=0
    with open(path,'w',encoding='utf-8',newline='') as f:
        f.write('Service Date,Start Time,Quantity,Earnings,Billable,Dropped\r\n')
        for d in days:
            for k in range(per):
                m=420+step*k; h=m//60; mi=m%60
                t=f"{(h%12) or 12}:{mi:02d} {'PM' if h>=12 else 'AM'}"
                f.write(f"{d.month:02d}/{d.day:02d}/{d.year},{t},{dur},${dur*0.05:.2f},Yes,No\r\n"); rows+=1
    return rows,days[0],days[-1]
print(gen(5,'/mnt/user-data/outputs/propio_5_anios_60_por_dia.csv'))
print(gen(10,'/mnt/user-data/outputs/propio_10_anios_60_por_dia.csv'))
