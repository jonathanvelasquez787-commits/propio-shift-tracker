// Portal V2: la extensión solo mira (no hace clic, no lee ni escribe historial).
// Al worker salen únicamente clasificaciones fijas: nunca nombres, números ni texto de la página.
const WELCOME = /^welcome back,\s+.{1,180}\s*\(\d{1,12}\)$/i;
const clean = element => String(element?.textContent || '').replace(/\s+/g, ' ').trim();

// El saludo son tres <span> hermanos: hay que unirlos con espacios. No se filtra por visibilidad:
// los diálogos del V2 pueden marcar el resto de la página como oculto sin que la sesión cambie.
function greeted(document) {
  return [...document.querySelectorAll('span')].some(span => /^welcome back,$/i.test(clean(span)) &&
    WELCOME.test([...span.parentElement.children].map(clean).join(' ')));
}

export function readV2Observation(document, pathname) {
  const route = String(pathname || '').toLowerCase().replace(/\/+$/, '');
  if (route === '/login') return { session: 'logged-out', offline: false };
  const job = /^\/job\/./.test(route);
  const session = job || ((route === '/portal' || route === '/settings') && greeted(document)) ? 'authenticated' : 'unknown';
  const rows = [...document.querySelectorAll('[role="status"] [role="grid"][aria-label="Interpreter status"] [role="row"]')];
  return { session, offline: !job && rows.length > 0 && rows.every(row => row.getAttribute('aria-label') === 'Offline') };
}

export function createV2Observer({ document, location, send, documentId, now = () => Date.now() }) {
  let stopped = false, candidate = null, candidateAt = 0, offlineAt = null;
  async function sample() {
    if (stopped) return;
    const reading = readV2Observation(document, location.pathname), time = now();
    // "Offline" es lo que deja actuar en el V1: tiene que sostenerse. Cualquier otro estado avisa enseguida.
    offlineAt = reading.offline ? offlineAt ?? time : null;
    if (reading.session !== candidate) { candidate = reading.session; candidateAt = time; return; }
    if (time - candidateAt < 750) return;
    try {
      return await send({ kind: 'portal-observation', documentId, observedAt: new Date(time).toISOString(),
        session: reading.session, call: 'unknown', offline: offlineAt !== null && time - offlineAt >= 750 });
    } catch (error) {
      if (/extension context invalidated/i.test(String(error?.message))) stop();
    }
  }
  function stop() { stopped = true; }
  return { sample, stop, isStopped: () => stopped };
}
