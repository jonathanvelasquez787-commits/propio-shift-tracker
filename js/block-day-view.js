// «Bloques del día»: franja del día, anillo y % por tarjeta. Solo lee lo que app-main ya pintó.
const TEXT = { es: ['en curso', 'Quedan', 'ahora'], en: ['in progress', 'Left', 'now'], pt: ['em andamento', 'Faltam', 'agora'] };
const toMin = t => { const [h, m] = String(t).trim().split(':').map(Number); return h * 60 + m; };
const pad = n => String(n).padStart(2, '0');

export function blockMinutes(range) {
  const [start, end] = range.split('–').map(toMin);
  return (end - start + 1440) % 1440;
}
export function remaining(end, now) {
  const s = (toMin(end) * 60 - (now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds()) + 86400) % 86400;
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
}
export const durationLabel = min => min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60}` : ''}`;

const el = (tag, cls, text = '') => Object.assign(document.createElement(tag), { className: cls, textContent: text });

// Actividad real, pausa, estado y adherencia juntos en un renglón chico, sin quitar datos.
function compactNotes(card) {
  const sources = [...card.querySelectorAll('.sblk-sub-line, .sblk-diagnostic > div > div:first-child')];
  if (!sources.length || card.closest('.is-nodata')) return;
  const note = el('div', 'sbd-note');
  for (const source of sources) {
    const tone = source.closest('.sblk-diagnostic')?.className.match(/tone-(\w+)/)?.[1];
    const item = el('span', tone ? `sbd-${tone}` : '', source.textContent.trim());
    item.style.color = source.style.color;
    note.append(item);
  }
  card.querySelector('.sblk-extra')?.append(note);
  card.classList.add('sbd-noted');
}

function start() {
  const list = document.getElementById('scheduleList');
  if (!list) return false;
  let introAt = -1e9, shown = false, live = null;
  // La app repinta la lista cada segundo: los desfases negativos hacen que brillo, pulso y llenado sigan donde iban.
  const sync = () => {
    const t = performance.now();
    list.style.setProperty('--sbd-shine', `${-(t % 2400)}ms`);
    list.style.setProperty('--sbd-beat', `${-(t % 1800)}ms`);
    list.style.setProperty('--sbd-t', `${-Math.min(t - introAt, 1000)}ms`);
    list.classList.toggle('sbd-intro', t - introAt < 1000);
  };
  const words = () => TEXT[document.documentElement.lang.slice(0, 2)] || TEXT.es;
  const tick = () => {
    if (!live) return;
    const now = new Date();
    live.left.textContent = `${words()[1]} ${remaining(live.end, now)}`;
    live.now.textContent = `${words()[2]} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
  };
  const paint = () => {
    if (list.querySelector('#blockDayStrip')) return;
    live = null;
    const cards = [...list.querySelectorAll('.sblk-card')];
    if (!cards.length) return;
    const strip = el('div', 'sbd-strip'), head = el('div', 'sbd-row'), bars = el('div', 'sbd-bars'), foot = el('div', 'sbd-row sbd-foot');
    strip.id = 'blockDayStrip';
    let first = '', last = '';
    for (const card of cards) {
      const range = card.querySelector('.sblk-range')?.textContent || '';
      const minutes = blockMinutes(range), [from, to] = range.split('–').map(s => s.trim());
      first ||= from; last = to;
      const used = parseFloat(card.querySelector('.sblk-extra .sblk-bar-row .sblk-bar-track > div')?.style.width) || 0;
      const active = card.classList.contains('is-active'), started = active || card.classList.contains('is-done') || used > 0;
      card.style.setProperty('--sbd-used', `${used}%`);
      card.querySelector('.sblk-head')?.append(el('b', `sbd-pct${started ? '' : ' is-pending'}`, started ? `${Math.round(used)}%` : durationLabel(minutes)));
      const seg = el('span', `sbd-seg${active ? ' is-live' : ''}`), fill = el('i', '');
      if (active) card.querySelector('.sblk-range')?.after(el('span', 'sbd-dot'));
      compactNotes(card);
      seg.dataset.accent = card.dataset.accent;
      seg.style.flexGrow = minutes;
      fill.style.width = `${used}%`;
      seg.append(fill);
      bars.append(seg);
      if (active) live = { end: to, name: card.querySelector('.sblk-name')?.textContent || '', left: el('span', 'sbd-end'), now: el('span', 'sbd-now') };
    }
    if (live) {
      head.append(el('span', 'sbd-dot'), el('b', '', `${live.name} ${words()[0]}`), live.left);
      strip.append(head);
    }
    foot.append(el('span', '', first), live ? live.now : '', el('span', '', last));
    strip.append(bars, foot);
    sync();
    list.prepend(strip);
    tick();
  };
  // El llenado corre cada vez que la vista pasa de oculta a visible, no al cargar a escondidas.
  new ResizeObserver(() => {
    const visible = list.offsetHeight > 0;
    if (visible && !shown) { introAt = performance.now(); sync(); }
    shown = visible;
  }).observe(list);
  new MutationObserver(paint).observe(list, { childList: true });
  paint();
  setInterval(tick, 1000);
  return true;
}
// La vista de la app se inserta después de verificar la sesión: se espera a que exista la lista.
if (typeof document !== 'undefined' && !start()) {
  const wait = new MutationObserver(() => { if (start()) wait.disconnect(); });
  wait.observe(document.documentElement, { childList: true, subtree: true });
}
