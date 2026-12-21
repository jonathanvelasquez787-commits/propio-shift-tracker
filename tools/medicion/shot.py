from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    b=p.chromium.launch()
    for name,vp,lang,page in [('desk_es',{'width':1280,'height':900},'es','es.html'),('mov_es',{'width':390,'height':844},'es','es.html'),('desk_en',{'width':1280,'height':900},'en','landing.html')]:
        c=b.new_context(viewport=vp,color_scheme='light',locale=lang)
        pg=c.new_page(); pg.goto('http://localhost:8765/'+page); pg.wait_for_timeout(800)
        pg.evaluate("document.querySelectorAll('.reveal').forEach(e=>e.classList.add('is-visible'))")
        pg.wait_for_timeout(500)
        pg.screenshot(path=f'/tmp/{name}.png',full_page=True)
        print(name, pg.evaluate("document.querySelectorAll('#funciones .feature').length"), pg.evaluate("document.documentElement.scrollWidth"))
    b.close()
