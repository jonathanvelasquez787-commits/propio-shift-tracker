import { createV2Observer } from './v2-portal-observer.js';
import { installAcwPill } from './acw-pill.js';
import { installV2DarkMode } from './v2-dark-mode.js';
if (location.origin === 'https://interpreters-v2.propio-ls.com' && window.top === window) {
  const observer = createV2Observer({ document, location, documentId: crypto.randomUUID(), send: packet => chrome.runtime.sendMessage(packet) });
  let inFlight = null;
  function stop() {
    observer.stop(); clearInterval(timer);
    window.removeEventListener('pageshow', tick);
    document.removeEventListener('visibilitychange', tick);
    document.removeEventListener('resume', tick);
    try { chrome.runtime.onMessage.removeListener(onMessage); } catch { /* The extension may already be reloaded. */ }
  }
  const tick = () => {
    if (!inFlight) inFlight = sample().finally(() => { inFlight = null; });
    return inFlight;
  };
  async function sample() {
    try {
      if (observer.isStopped() || !chrome.runtime.id) { stop(); return; }
      await observer.sample();
    } catch { stop(); }
  }
  function onMessage(message, sender, respond) {
    if (sender.id !== chrome.runtime.id) return;
    if (message?.kind === 'collect-history') {
      observer.collect(message).then(respond, () => respond({ ok: false, reason: 'scan-failed' }));
      return true;
    }
    if (message?.kind !== 'sample-portal') return;
    tick().then(() => respond({ ok: !observer.isStopped() }), () => respond({ ok: false }));
    return true;
  }
  const timer = setInterval(tick, 1000);
  window.addEventListener('pagehide', event => { if (!event.persisted) stop(); });
  window.addEventListener('pageshow', tick);
  document.addEventListener('visibilitychange', tick);
  document.addEventListener('resume', tick);
  chrome.runtime.onMessage.addListener(onMessage);
  void tick();
  installV2DarkMode(chrome, { window, document });
  installAcwPill(chrome, { window, document });
}
