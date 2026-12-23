// «Bloques del día» como la propuesta D. app-main calcula y pinta los datos (cada segundo durante el
// turno); acá solo se acomodan. Nada se pierde: lo que no entra en la tarjeta se ve al tocarla.
const TEXT = {
  es: ['Tu día', 'Quedan', 'del bloque', 'Ver detalle', 'Agendado', 'Real', 'Llamada', 'Pausa', 'Break', 'Lunch', 'Sin llamada'],
  en: ['Your day', 'Left', 'in this block', 'Details', 'Scheduled', 'Actual', 'Call', 'Pause', 'Break', 'Lunch', 'No call'],
  pt: ['Seu dia', 'Faltam', 'do bloco', 'Ver detalhes', 'Agendado', 'Real', 'Chamada', 'Pausa', 'Break', 'Lunch', 'Sem chamada'],
};
const KINDS = ['call', 'pause', 'break', 'lunch', 'none'];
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
// «Quedan» en horas y minutos, redondeando hacia arriba.
export function leftLabel(end, now) {
  const [h, m, sec] = remaining(end, now).split(':').map(Number);
  const min = h * 60 + m + (sec ? 1 : 0);
  return `${pad(Math.floor(min / 60))}:${pad(min % 60)}`;
}
// «Tu día»: posiciones (%) desde el inicio del primer bloque; sirve aunque el turno cruce medianoche.
export function dayTimeline(blocks, [dayKey, calls = [], pauses = [], live] = [], now = new Date()) {
  const first = toMin(blocks[0].from), last = blocks.at(-1);
  const rel = time => (toMin(time) - first + 1440) % 1440;
  const total = rel(last.from) + last.minutes;
  const [month, day, year] = String(dayKey).split('/').map(Number);
  const zero = new Date(year, month - 1, day, 0, first).getTime();
  const at = value => (new Date(value).getTime() - zero) / 60000;
  const nowMin = at(now);
  const pieces = list => list.flatMap(([kind, from, to]) => {
    const a = Math.max(from, 0), b = Math.min(to, total);
    return b > a ? [{ kind, left: a / total * 100, width: (b - a) / total * 100 }] : [];
  });
  const plan = blocks.map(b => [b.type, rel(b.from), rel(b.from) + b.minutes]);
  const rests = blocks.filter(b => b.type !== 'work');
  return {
    marks: [['day', 0, blocks[0].from], ...rests.map(b => [b.type, rel(b.from), b.from]), ['day', total, last.to]]
      .map(([kind, min, text]) => ({ kind, text, left: min / total * 100 })),
    plan: pieces(plan),
    real: pieces([
      // Break y lunch que todavía no llegan se ven tenues.
      ...plan.filter(([kind]) => kind !== 'work').map(([kind, from, to]) => [`${kind} soon`, Math.max(from, nowMin), to]),
      ...calls.map(c => ['call', at(c.startISO), at(c.endISO)]),
      ['call', live ? at(live.startedAt) : nowMin, nowMin],
      ...pauses.map(p => [p.type, at(p.start), at(p.end)]),
    ]),
    now: nowMin >= 0 && nowMin <= total ? nowMin / total * 100 : null,
  };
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
function timelineView(data, words) {
  const at = (node, left) => { node.style.left = `${left}%`; return node; };
  const track = (cls, list) => el('div', `sbd-track ${cls}`, ...list.map(p => {
    const piece = at(el('i', `sbd-k ${p.kind.split(' ').map(kind => `is-${kind}`).join(' ')}`), p.left);
    piece.style.width = `${p.width}%`;
    return piece;
  }));
  const marks = data.marks.map((mark, i) => at(el('span',
    `sbd-mark is-${mark.kind}${i === 0 ? ' is-first' : i === data.marks.length - 1 ? ' is-last' : ''}`, mark.text), mark.left));
  return el('div', 'sbd-tl',
    el('div', 'sbd-names', el('span', ''), el('span', '', words[4]), el('span', '', words[5])),
    el('div', 'sbd-lines', el('div', 'sbd-hours', ...marks), track('sbd-plan', data.plan), track('sbd-real', data.real),
      data.now !== null && at(el('i', 'sbd-nowline'), data.now)));
}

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
    if (live) live.value.textContent = leftLabel(live.end, new Date());
  };
  // Las horas del medio que chocan (pantallas angostas) se ocultan; inicio y fin siempre quedan.
  const fit = () => {
    const marks = [...list.querySelectorAll('.sbd-mark')];
    if (marks.length < 3 || !list.offsetWidth) return;
    const end = marks.at(-1).getBoundingClientRect().left;
    let edge = marks[0].getBoundingClientRect().right;
    for (const mark of marks.slice(1, -1)) {
      const box = mark.getBoundingClientRect(), fits = box.left >= edge + 4 && box.right <= end - 4;
      mark.style.visibility = fits ? '' : 'hidden';
      if (fits) edge = box.right;
    }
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
    const w = words(), strip = el('div', 'sbd-strip'), blocks = [];
    strip.id = 'blockDayStrip';
    for (const card of cards) {
      const type = String(card.closest('.sblk-item').dataset.blockType).toLowerCase();
      const block = arrange(card, w[3]);
      setOpen(block.main);
      blocks.push({ ...block, type });
      if (block.active) live = { end: block.to, value: el('b', '') };
    }
    strip.append(
      el('div', 'sbd-head', el('b', '', w[0]), live && el('span', 'sbd-end', `${w[1]} `, live.value, ` ${w[2]}`)),
      timelineView(dayTimeline(blocks, list.sbdDay), w),
      el('div', 'sbd-legend', ...KINDS.map((kind, i) => el('span', '', el('i', `is-${kind}`), w[6 + i]))));
    sync();
    list.prepend(strip);
    tick();
    fit();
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
    fit();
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
