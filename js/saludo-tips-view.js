import { translateText } from './i18n.js';
import { createTipEngine, splitTipPages, tipFrame } from './saludo-tips.js';

// Pinta los tips en #greetingSubtitle SIN cambiar su alto: el texto de siempre se queda en el
// DOM (invisible mientras sale un tip) y el tip se dibuja encima, en el mismo espacio.
export function mountGreetingTips({ el, getContext, storage = null, now = () => Date.now() }) {
  if (!el) return { tick() {} };
  const engine = createTipEngine({ now, storage });
  const baseNode = document.createTextNode('');
  const tipEl = document.createElement('span');
  tipEl.className = 'greeting-tip';
  tipEl.hidden = true;
  el.textContent = '';
  el.append(baseNode, tipEl);
  el.setAttribute('role', 'button');
  el.tabIndex = 0;
  el.title = translateText('Toca para ver un consejo');

  let shown = null;

  function maxLines() {
    return el.getBoundingClientRect().height >= 30 ? 3 : 2;
  }

  function paginate(text) {
    const probe = document.createElement('span');
    probe.className = 'greeting-tip greeting-tip-probe';
    el.append(probe);
    const lineHeight = parseFloat(getComputedStyle(probe).lineHeight) || 12;
    const limit = lineHeight * maxLines() + 1;
    const pages = splitTipPages(text, candidate => {
      probe.textContent = candidate;
      return probe.scrollHeight <= limit;
    });
    probe.remove();
    return pages;
  }

  function show(tip) {
    const text = tip.text();
    shown = { id: tip.id, text, startedAt: now(), width: el.clientWidth, pages: paginate(text), page: -1 };
    el.classList.add('is-tip');
    tipEl.hidden = false;
    renderPage(0);
  }

  function hide() {
    shown = null;
    el.classList.remove('is-tip');
    tipEl.hidden = true;
    tipEl.textContent = '';
  }

  function renderPage(page) {
    if (!shown) return;
    if (el.clientWidth !== shown.width) {
      shown.width = el.clientWidth;
      shown.pages = paginate(shown.text);
      shown.page = -1;
    }
    const index = Math.min(page, shown.pages.length - 1);
    if (index !== shown.page) {
      shown.page = index;
      tipEl.textContent = shown.pages[index];
    }
  }

  function tap() {
    let ctx = null;
    try { ctx = getContext(now()); } catch { ctx = null; }
    const found = engine.tap(ctx || { nowMs: now() }, shown?.id || null);
    if (found) show(found.tip);
  }

  el.addEventListener('click', tap);
  el.addEventListener('keydown', event => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    tap();
  });

  return {
    // Se llama cada segundo con el texto de siempre ya traducido.
    tick(defaultText) {
      if (baseNode.nodeValue !== defaultText) baseNode.nodeValue = defaultText;
      if (shown) {
        const frame = tipFrame(shown.pages.length, now() - shown.startedAt);
        if (frame) renderPage(frame.page); else hide();
      }
      if (shown) return;
      let ctx = null;
      try { ctx = getContext(now()); } catch { ctx = null; }
      const found = ctx ? engine.auto(ctx) : null;
      if (found) show(found.tip);
    },
  };
}
