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

// En la ventanita del icono la app va dentro de un marco (ventanita.html): cerrar tiene que cerrar la ventanita entera.
if (typeof window !== 'undefined' && window.top !== window) window.close = () => window.top.close();

// Cuando cae del icono de Chrome (panel.html?popup=1 en el marco de ventanita.html) la app mide lo que dice aqui; el alto es el maximo de Chrome (600).
// El que se desplaza es la propia ventana (no el body): asi la barra de acciones pegada arriba se entera del scroll.
if (new URLSearchParams(window.location.search).get('popup') === '1') {
  const style = document.createElement('style');
  style.textContent = 'html{width:500px;height:600px;overflow-x:hidden;overflow-y:auto}body{width:500px;margin:0}';
  document.head.appendChild(style);
}

// Aviso «Portal V1 / V2»: píldora junto a la versión en el cuadro «Extensión de Chrome» (ventanita y panel lateral).
// Vive aquí, solo en la extensión, para que la app no crezca.
if (typeof document !== 'undefined' && globalThis.chrome?.runtime?.sendMessage) {
  const TEXTS = { v1: 'Portal V1', v2: 'Portal V2', none: 'Sin portal' };
  // Mismo tamaño y borde que la píldora de la versión; el estado lo marca solo un punto.
  const style = document.createElement('style');
  style.textContent = '#extBoxPortal{display:inline-flex;align-items:center;gap:6px;margin:0 -4px 0 auto;padding:3px 9px;border:1px solid var(--line);border-radius:20px;font-size:11px;font-weight:600;color:var(--text);white-space:nowrap}'
    + '#extBoxPortal::before{content:"";width:6px;height:6px;border-radius:50%}'
    + '#extBoxPortal[data-portal=v1]::before{background:var(--cyan)}#extBoxPortal[data-portal=v2]::before{background:var(--good)}'
    + '#extBoxPortal[data-portal=none]{color:var(--muted)}#extBoxPortal[data-portal=none]::before{box-shadow:inset 0 0 0 1px var(--muted)}'
    // En un panel angosto no caben en una línea: el título arriba y las etiquetas debajo.
    + '@media (max-width:429px){.ext-box-head:has(#extBoxPortal){flex-wrap:wrap}.ext-box-head:has(#extBoxPortal)>div{flex-basis:100%}}';
  document.head.appendChild(style);
  let asking = false;
  const update = async () => {
    const version = document.getElementById('extBoxVersion');
    if (asking || document.hidden || !version || document.getElementById('extStatusBox')?.hidden) return;
    asking = true;
    try {
      const status = await chrome.runtime.sendMessage({ kind: 'status' });
      // Sin el dato (el worker no respondió) se deja lo que ya se veía.
      if (!status || !('portalVersion' in status)) return;
      const key = TEXTS[status.portalVersion] ? status.portalVersion : 'none';
      let pill = document.getElementById('extBoxPortal');
      if (!pill) {
        pill = document.createElement('span');
        pill.id = 'extBoxPortal';
        version.parentNode.insertBefore(pill, version);
      }
      if (pill.dataset.portal === key) return;
      pill.dataset.portal = key;
      pill.textContent = TEXTS[key];
    } catch { /* Se reintenta en la siguiente vuelta. */ } finally { asking = false; }
  };
  setInterval(update, 2000);
  // Al abrir el cuadro con su botón no hay que esperar la siguiente vuelta.
  document.addEventListener('click', () => setTimeout(update, 0));
}
