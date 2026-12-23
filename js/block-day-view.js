// «Bloques del día» como la propuesta D. app-main calcula y pinta los datos (cada segundo durante el
// turno); acá solo se acomodan. Nada se pierde: lo que no entra en la tarjeta se ve al tocarla.
const TEXT = {
  es: ['en curso', 'Quedan', 'ahora', 'Ver detalle'],
  en: ['in progress', 'Left', 'now', 'Details'],
  pt: ['em andamento', 'Faltam', 'agora', 'Ver detalhes'],
};
const RING = 100.53; // circunferencia del anillo (radio 16)
const INTRO_MS = 1400;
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
export const shortClock = time => String(time).trim().replace(/^00:/, '');

// Detalle escrito como la línea de datos: horas de 24 h como arriba y las cifras aparte para ir en negrita.
export function detailParts(text) {
  const clean = String(text).trim()
    .replace(/(\d{1,2}):(\d{2})\s?([ap])\.?\s?m\.?/gi, (_, h, m, half) => `${pad(h % 12 + (half.toLowerCase() === 'p' ? 12 : 0))}:${m}`)
    .replace(/\b(\d+) (\p{L}+)\(s\)/u, (_, n, word) => `${n} ${word}${n === '1' ? '' : 's'}`);
  return clean.split(/(\d[\d:/]*(?:%| min\b|m\b)?)/); // las posiciones impares son cifras
}
const el = (tag, cls, ...children) => {
  const node = document.createElement(tag);
  node.className = cls;
  node.append(...children.filter(Boolean));
  return node;
};
const bar = (cls, pct) => {
  const fill = el('i', '');
  fill.style.width = `${pct}%`;
  return el('span', cls, fill);
};
function ring(pct, icon) {
  const svgEl = (tag, attrs) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
    return node;
  };
  const arc = svgEl('svg', { class: 'sbd-arc', viewBox: '0 0 38 38', 'aria-hidden': 'true' });
  arc.append(svgEl('circle', { class: 'sbd-track', cx: 19, cy: 19, r: 16 }));
  if (pct > 0) {
    const value = svgEl('circle', { class: 'sbd-value', cx: 19, cy: 19, r: 16 });
    value.style.strokeDashoffset = RING * (1 - Math.min(pct, 100) / 100);
    arc.append(value);
  }
  return el('span', 'sbd-ring', arc, icon);
}

// Reacomoda una tarjeta de app-main: anillo, dos líneas de datos, barra fina y el detalle plegado.
function arrange(card, detailLabel) {
  const head = card.querySelector('.sblk-head'), extra = card.querySelector('.sblk-extra');
  const item = card.closest('.sblk-item');
  const name = card.querySelector('.sblk-name'), range = card.querySelector('.sblk-range');
  const [from, to] = range.textContent.split('–').map(s => s.trim());
  const minutes = blockMinutes(range.textContent);
  const used = parseFloat(extra.querySelector('.sblk-bar-row .sblk-bar-track > div')?.style.width) || 0;
  const active = card.classList.contains('is-active'), done = card.classList.contains('is-done');
  const noData = item.classList.contains('is-nodata');
  const started = !noData && (active || done || used > 0);
  const work = item.dataset.blockType === 'work';
  const subs = card.querySelector('.sblk-subs'), status = subs.lastElementChild;
  const statusText = status?.textContent.trim() || '';
  const tone = status?.style.color.match(/--(warn|bad)/)?.[1] || '';
  const chip = card.querySelector('.sblk-status');
  // «Actual» y «Hecho» los dicen el punto y el %; «Próximo» ya se lee como «Pendiente» abajo.
  const future = !noData && !chip.classList.contains('warn') && !parseFloat(card.style.getPropertyValue('--sblk-pct'));
  // El único estado «malo» de un bloque de trabajo es «Omitido»: con llamadas dentro no corresponde.
  const skipped = work && tone === 'bad' && used > 0;
  // Se saca del detalle lo que ya se ve arriba; un estado gris de un bloque empezado («Sin shift») se queda.
  if (!(work && started && !status?.style.color)) status?.remove();
  let flag = null;
  if (!active && !done && !future) flag = el('span', 'sbd-flag', chip.textContent.trim());
  else if (work && started && tone && !skipped) flag = el('span', `sbd-flag ${tone}`, statusText);

  const data = el('div', 'sbd-line sbd-data');
  if (work && started) {
    const meta = extra.querySelector('.sblk-tile[title]');
    const plain = [...extra.querySelectorAll('.sblk-tile:not([title])')];
    const productivity = plain.find(tile => tile.querySelector('.sblk-bar-track'));
    const acw = plain.find(tile => !tile.querySelector('.sblk-bar-track'));
    const value = tile => tile.querySelector('strong').textContent.trim();
    if (productivity) data.append(el('span', '', 'Prod.', el('b', '', value(productivity))));
    if (meta) {
      const goal = el('span', meta.classList.contains('is-met') ? 'is-met' : '', meta.querySelector('small').textContent,
        el('b', '', value(meta).replace(/\s*min$/, '')), bar('sbd-mini', parseFloat(meta.querySelector('.sblk-bar-track > div').style.width) || 0));
      goal.title = meta.title;
      data.append(goal);
    }
    if (acw) data.append(el('span', '', 'ACW', el('b', '', shortClock(value(acw)))));
    extra.querySelector('.sblk-tiles')?.remove(); // ya están a la vista
  } else {
    data.append(el('span', tone, statusText));
  }
  if (flag) data.append(flag); // en la segunda línea: arriba no entra en celular
  const diag = extra.querySelector('.sblk-diagnostic'), diagTone = diag?.className.match(/tone-(warn|bad)/)?.[1];
  let adherence = null;
  if (diagTone) {
    adherence = el('span', `sbd-flag ${diagTone}`, `Adh. ${diag.textContent.match(/\d+%/)?.[0] || ''}`);
    adherence.title = diag.textContent.trim().replace(/\s+/g, ' ');
  }
  if (started) {
    const time = extra.querySelector('.sblk-bar-label-row strong')?.textContent.split('/')[0] || '';
    data.append(el('span', 'sbd-used', shortClock(time)));
  }

  const main = el('div', 'sbd-main',
    ring(started ? used : 0, head.querySelector('.sblk-icon svg')),
    el('div', 'sbd-body',
      el('div', 'sbd-line sbd-top', name, range, active && el('span', 'sbd-dot'), adherence,
        el('b', `sbd-pct${started ? '' : ' is-pending'}`, started ? `${Math.round(used)}%` : durationLabel(minutes))),
      data,
      bar('sbd-bar', started ? used : 0)));
  main.dataset.key = `${name.textContent}|${range.textContent}`;
  // Sin nada más que mostrar (ej. un Lunch pendiente) no se ofrece abrirlo.
  if (subs.textContent.trim() || extra.querySelector('.sblk-tiles, .sblk-diagnostic')) {
    main.title = detailLabel;
    main.tabIndex = 0;
    main.setAttribute('role', 'button');
  }
  const reason = diag?.querySelector('.sblk-diagnostic-track')?.previousElementSibling;
  for (const line of [...subs.querySelectorAll('.sblk-sub-line'), reason].filter(Boolean)) line.replaceChildren(...detailParts(line.textContent).map((part, i) => i % 2 ? el('b', '', part) : part));
  const detail = el('div', 'sbd-detail', subs, extra);
  head.replaceWith(main);
  card.append(detail);
  card.classList.add('sbd-card', started ? 'sbd-on' : 'sbd-off');
  return { main, from, to, minutes, active, used: started ? used : 0, name: name.textContent };
}

function start() {
  const list = document.getElementById('scheduleList');
  if (!list) return false;
  let introAt = -Infinity, shown = false, live = null, pressed = null, focusKey = null, restoring = false;
  const open = new Set();
  const words = () => TEXT[document.documentElement.lang.slice(0, 2)] || TEXT.es;
  const tick = () => {
    if (!live) return;
    const now = new Date();
    live.left.textContent = `${words()[1]} ${remaining(live.end, now)}`;
    live.now.textContent = `${words()[2]} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
  };
  // La lista entera se rehace cada segundo: sin estos desfases, brillo y pulso volvían a cero.
  const sync = () => {
    const t = performance.now(), since = t - introAt;
    list.style.setProperty('--sbd-shine', `${-Math.round(t % 2400)}ms`);
    list.style.setProperty('--sbd-beat', `${-Math.round(t % 1800)}ms`);
    list.style.setProperty('--sbd-t', `${-Math.round(Math.min(since, INTRO_MS))}ms`);
    list.classList.toggle('sbd-intro', since < INTRO_MS);
  };
  const setOpen = main => {
    if (!main.hasAttribute('role')) return;
    const isOpen = open.has(main.dataset.key);
    main.closest('.sblk-card').classList.toggle('sbd-open', isOpen);
    main.setAttribute('aria-expanded', String(isOpen));
  };
  const paint = () => {
    if (list.querySelector('#blockDayStrip')) return;
    live = null;
    const cards = [...list.querySelectorAll('.sblk-card')];
    if (!cards.length) return;
    const strip = el('div', 'sbd-strip'), bars = el('div', 'sbd-bars');
    strip.id = 'blockDayStrip';
    let first = '', last = '';
    for (const card of cards) {
      const block = arrange(card, words()[3]);
      setOpen(block.main);
      first ||= block.from;
      last = block.to;
      const seg = bar(`sbd-seg${block.active ? ' is-live' : ''}`, block.used);
      seg.dataset.accent = card.dataset.accent;
      seg.style.flexGrow = block.minutes;
      bars.append(seg);
      if (block.active) live = { end: block.to, name: block.name, left: el('span', 'sbd-end'), now: el('span', 'sbd-now') };
    }
    if (live) strip.append(el('div', 'sbd-row', el('span', 'sbd-dot'), el('b', '', `${live.name} ${words()[0]}`), live.left));
    strip.append(bars, el('div', 'sbd-row sbd-foot', el('span', '', first), live?.now, el('span', '', last)));
    sync();
    list.prepend(strip);
    tick();
    if (focusKey && document.activeElement === document.body) {
      restoring = true;
      [...list.querySelectorAll('.sbd-main')].find(main => main.dataset.key === focusKey)?.focus({ preventScroll: true, focusVisible: true });
      restoring = false;
    }
  };

  const keyOf = target => target.closest?.('.sbd-main')?.dataset.key;
  const toggle = key => {
    if (!open.delete(key)) open.add(key);
    for (const main of list.querySelectorAll('.sbd-main')) setOpen(main);
  };
  // Con pointerdown/up: el repintado puede cambiar la tarjeta a mitad del clic.
  list.addEventListener('pointerdown', event => { pressed = event.button === 0 ? keyOf(event.target) : null; });
  list.addEventListener('pointerup', event => { if (pressed && pressed === keyOf(event.target)) toggle(pressed); pressed = null; });
  list.addEventListener('click', event => { if (!event.detail && keyOf(event.target)) toggle(keyOf(event.target)); });
  list.addEventListener('keydown', event => {
    if ((event.key !== 'Enter' && event.key !== ' ') || !event.target.classList.contains('sbd-main')) return;
    event.preventDefault();
    toggle(keyOf(event.target));
  });
  document.addEventListener('focusin', event => { if (!restoring) focusKey = event.target.matches?.('.sbd-main:focus-visible') ? keyOf(event.target) : null; });
  document.addEventListener('pointerdown', () => { focusKey = null; });

  // El llenado de anillos y barras corre cada vez que la vista se abre, no al cargar a escondidas.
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
