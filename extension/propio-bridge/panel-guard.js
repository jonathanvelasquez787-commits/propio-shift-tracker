// Dentro del panel lateral la app a veces "se va a la web" con location.replace('/') (por ejemplo al cerrar sesion).
// En una extension esa direccion no existe: se cancela el viaje y se recarga el panel, que pide entrar de nuevo si hace falta.
if (typeof navigation !== 'undefined') {
  navigation.addEventListener('navigate', (event) => {
    const target = new URL(event.destination.url);
    if (target.origin === window.location.origin && !target.pathname.endsWith('/panel.html') && event.cancelable) {
      event.preventDefault();
      window.location.reload();
    }
  });
}

// Cuando cae del icono de Chrome (panel.html?popup=1) la ventanita mide lo que ella diga, con el maximo que deja Chrome de alto (600).
// El que se desplaza es la propia ventana (no el body): asi la barra de acciones pegada arriba se entera del scroll.
if (new URLSearchParams(window.location.search).get('popup') === '1') {
  const style = document.createElement('style');
  style.textContent = 'html{width:500px;height:600px;overflow-x:hidden;overflow-y:auto}body{width:500px;margin:0}';
  document.head.appendChild(style);
}

// Aviso «Portal V1 / V2»: píldora junto a la versión en el cuadro «Extensión de Chrome» (ventanita y panel lateral).
// Vive aquí, solo en la extensión, para que la app no crezca.
if (typeof document !== 'undefined' && globalThis.chrome?.runtime?.sendMessage) {
  const LOOKS = {
    v1: { text: 'Portal V1', ink: '#fff', fill: 'rgb(99,102,241)', edge: 'rgb(99,102,241)' },
    v2: { text: 'Portal V2', ink: '#05250f', fill: 'rgb(34,197,94)', edge: 'rgb(34,197,94)' },
    none: { text: 'Sin portal', ink: '#8b93a7', fill: 'transparent', edge: '#8b93a7' },
  };
  // En un panel angosto no caben en una línea: el título arriba y las etiquetas debajo.
  const narrow = document.createElement('style');
  narrow.textContent = '@media (max-width:439px){.ext-box-head:has(#extBoxPortal){flex-wrap:wrap}.ext-box-head:has(#extBoxPortal)>div{flex-basis:100%}}';
  document.head.appendChild(narrow);
  let asking = false;
  const update = async () => {
    const version = document.getElementById('extBoxVersion');
    if (asking || document.hidden || !version || document.getElementById('extStatusBox')?.hidden) return;
    asking = true;
    try {
      const status = await chrome.runtime.sendMessage({ kind: 'status' });
      // Sin el dato (el worker no respondió) se deja lo que ya se veía.
      if (!status || !('portalVersion' in status)) return;
      const key = LOOKS[status.portalVersion] ? status.portalVersion : 'none';
      let pill = document.getElementById('extBoxPortal');
      if (!pill) {
        pill = document.createElement('span');
        pill.id = 'extBoxPortal';
        version.parentNode.insertBefore(pill, version);
      }
      if (pill.dataset.portal === key) return;
      const look = LOOKS[key];
      pill.dataset.portal = key;
      pill.textContent = look.text;
      pill.style.cssText = `margin-left:auto;margin-right:8px;padding:4px 10px;border:1px solid ${look.edge};border-radius:999px;background:${look.fill};color:${look.ink};font-size:13px;font-weight:800;line-height:16px;white-space:nowrap`;
    } catch { /* Se reintenta en la siguiente vuelta. */ } finally { asking = false; }
  };
  setInterval(update, 2000);
  // Al abrir el cuadro con su botón no hay que esperar la siguiente vuelta.
  document.addEventListener('click', () => setTimeout(update, 0));
}
