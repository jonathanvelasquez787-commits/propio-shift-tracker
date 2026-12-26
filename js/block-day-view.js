// «Bloques del día» como la propuesta D. app-main calcula y pinta los datos (cada segundo durante el
// turno); acá solo se acomodan. Nada se pierde: lo que no entra en la tarjeta se ve al tocarla.
const TEXT = {
  es: ['Ver detalle', 'Agendado', 'Real', 'Llamada', 'Pausa', 'Break', 'Lunch', 'Sin llamada', 'Fuera de turno', 'Trabajo', 'Libre'],
  en: ['Details', 'Scheduled', 'Actual', 'Call', 'Pause', 'Break', 'Lunch', 'No call', 'Off shift', 'Work', 'Day off'],
  pt: ['Ver detalhes', 'Agendado', 'Real', 'Chamada', 'Pausa', 'Break', 'Lunch', 'Sem chamada', 'Fora do turno', 'Trabalho', 'Folga'],
};
const KINDS = ['call', 'pause', 'break', 'lunch', 'none', 'off'];
const INTRO_MS = 1400;
const toMin = t => { const [h, m] = String(t).trim().split(':').map(Number); return h * 60 + m; };
const pad = n => String(n).padStart(2, '0');

// La leyenda de la línea arranca oculta; se recuerda en este navegador.
const LEGEND_KEY = 'propio-day-legend-v1';
export function legendOpen(storage, value) {
  try {
    if (value !== undefined) storage().setItem(LEGEND_KEY, value ? '1' : '0');
    return storage().getItem(LEGEND_KEY) === '1';
  } catch { return !!value; }
}

// Qué bloques quedaron abiertos, por nombre: vale al volver a entrar y en otros días.
const OPEN_KEY = 'propio-blocks-open-v1';
export function openBlocks(storage, value) {
  try {
    if (value !== undefined) storage().setItem(OPEN_KEY, JSON.stringify([...value]));
    const saved = JSON.parse(storage().getItem(OPEN_KEY));
    return new Set(Array.isArray(saved) ? saved : []);
  } catch { return new Set(value); }
}

// Nombre del color bajo el mouse en la franja; el fondo ya transcurrido de la barra real es «Sin llamada».
export function stateKind(target, x) {
  const piece = target.closest?.('.sbd-k');
  if (piece) return [...KINDS, 'work'].find(kind => piece.classList.contains(`is-${kind}`)) || '';
  const track = target.closest?.('.sbd-real');
  if (!track) return '';
  const box = track.getBoundingClientRect(), now = track.parentElement.querySelector('.sbd-nowline');
  return !now || x < box.left + box.width * parseFloat(now.style.left) / 100 ? 'none' : '';
}

export function stateSpot(target, x) {
  const track = target.closest?.('.sbd-track');
  if (!track) return {};
  const box = track.getBoundingClientRect(), piece = target.closest('.sbd-k');
  return { row: track.classList.contains('sbd-plan') ? 'plan' : 'real', index: piece ? [...track.children].indexOf(piece) : -1, at: (x - box.left) / box.width * 100 };
}

// Nombre del día marcado: su motivo o, si solo se puso como libre, «Libre».
export const dayMark = (note, meta, free) => meta?.(note?.category)?.label || (note?.forcedStatus === 'off' ? free : '');

export function blockMinutes(range) {
  const [start, end] = range.split('–').map(toMin);
  return (end - start + 1440) % 1440;
}
// «Tu día»: posiciones (%) desde el inicio del primer bloque; sirve aunque el turno cruce medianoche.
export function dayTimeline(blocks, [dayKey, calls = [], pauses = [], live, shifts = [], events = [], mark = ''] = [], now = new Date()) {
  const first = toMin(blocks[0].from), last = blocks.at(-1);
  const rel = time => (toMin(time) - first + 1440) % 1440;
  const total = rel(last.from) + last.minutes;
  const [month, day, year] = String(dayKey).split('/').map(Number);
  const zero = new Date(year, month - 1, day, 0, first).getTime();
  const at = value => (new Date(value).getTime() - zero) / 60000;
  const nowMin = at(now);
  const pieces = list => list.flatMap(([kind, from, to, lasts = to - from]) => {
    const a = Math.max(from, 0), b = Math.min(to, total);
    // min: lo que duró entero, aunque la franja lo corte por los bordes.
    return b > a ? [{ kind, left: a / total * 100, width: (b - a) / total * 100, min: Math.round(lasts) }] : [];
  });
  const plan = blocks.map(b => [b.type, rel(b.from), rel(b.from) + b.minutes]);
  const rests = blocks.filter(b => b.type !== 'work');
  // Fuera de turno: lo ya pasado que ningún turno cubre. Sin turnos anotados no se marca nada,
  // y tras un turno sin salida anotada (end null) tampoco: no se inventa.
  // Solo turnos anotados: el estimado por llamadas no cuenta.
  const marked = new Set(events.filter(e => e.type === 'shift').map(e => Date.parse(e.ts)));
  const off = [];
  if (shifts.length && shifts.every(s => marked.has(+s.start))) {
    const end = Math.min(nowMin, total);
    let from = 0;
    for (const s of shifts) { off.push(['off', from, Math.min(at(s.start), end)]); from = Math.max(from, !s.live && marked.has(+s.end) ? at(s.end) : Infinity); }
    off.push(['off', from, end]);
  }
  // Día marcado sin turno ni llamadas: lo ya pasado lleva el motivo en vez de «Sin llamada».
  const idle = mark && !shifts.length && !calls.length && !(live && at(live.startedAt) < total) ? mark : '';
  if (idle) off.push(['off', 0, Math.min(nowMin, total)]);
  const real = pieces([
      ...off.filter(([, from, to]) => to - from >= 1),
      // Break y lunch que todavía no llegan se ven tenues.
      ...plan.filter(([kind]) => kind !== 'work').map(([kind, from, to]) => [`${kind} soon`, Math.max(from, nowMin), to, to - from]),
      ...calls.map(c => ['call', at(c.startISO), at(c.endISO)]),
      ['call', live ? at(live.startedAt) : nowMin, nowMin],
      ...pauses.map(p => [p.type, at(p.start), at(p.end)]),
    ]);
  // «Sin llamada»: los huecos ya pasados que no cubre ningún color.
  const gaps = [];
  const past = Math.min(Math.max(nowMin, 0), total) / total * 100;
  let edge = 0;
  for (const p of [...real].sort((a, b) => a.left - b.left).concat({ left: past, width: 0 })) {
    const end = Math.min(p.left, past);
    if (end > edge) gaps.push({ left: edge, width: end - edge, min: Math.round((end - edge) * total / 100) });
    edge = Math.max(edge, p.left + p.width);
  }
  return {
    idle,
    gaps,
    marks: [['day', 0, blocks[0].from], ...rests.map(b => [b.type, rel(b.from), b.from, b.minutes]), ['day', total, last.to]]
      .map(([kind, min, text, lasts]) => ({ kind, text, left: min / total * 100, lasts })),
    plan: pieces(plan),
    real,
    now: nowMin >= 0 && nowMin <= total ? nowMin / total * 100 : null,
  };
}
// Minutos del tramo bajo el mouse (hover: fila, posición del color y punto en %).
export function stretchMinutes(view, kind, { row, index, at } = {}) {
  if (kind === 'none') return view.gaps.find(g => at >= g.left && at <= g.left + g.width)?.min || 0;
  return view[row]?.[index]?.min || 0;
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
function timelineView(data, names) {
  const at = (node, left) => { node.style.left = `${left}%`; return node; };
  const track = (cls, list) => el('div', `sbd-track ${cls}`, ...list.map(p => {
    const piece = at(el('i', `sbd-k ${p.kind.split(' ').map(kind => `is-${kind}`).join(' ')}`), p.left);
    piece.style.width = `${p.width}%`;
    return piece;
  }));
  const marks = data.marks.map((mark, i) => at(el('span',
    `sbd-mark is-${mark.kind}${i === 0 ? ' is-first' : i === data.marks.length - 1 ? ' is-last' : ''}`, mark.text, mark.lasts && el('small', '', el('span', '', `${names[mark.kind]} · `), durationLabel(mark.lasts).replace(' min', 'm').replace(' h', 'h'))), mark.left));
  return el('div', 'sbd-tl',
    el('div', 'sbd-lines', el('div', 'sbd-hours', ...marks), track('sbd-plan', data.plan), track('sbd-real', data.real),
      data.now !== null && at(el('i', 'sbd-nowline'), data.now)));
}

// Reacomoda una tarjeta de app-main: icono, dos líneas de datos, barra fina y el detalle plegado.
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
  const taken = !work && used > 0; // un Break/Lunch ya tomado antes de hora no es «Próximo»
  if (!active && !done && !future && !taken) flag = el('span', 'sbd-flag', chip.textContent.trim());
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
    head.querySelector('.sblk-icon'),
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
  const list = document.getElementById('scheduleList'), host = document.getElementById('homeDayBar');
  if (!list || !host) return false;
  // La línea vive en «Bloques de hoy» (host); las tarjetas, en «Bloques del día» (list).
  const views = [list, host], introAt = new Map(), shown = new Set();
  const store = () => localStorage;
  let legend = legendOpen(store), down = false, pressed = null, focusKey = null, restoring = false, hovered = '';
  const open = openBlocks(store), nameOf = key => key.split('|')[0];
  const words = () => TEXT[document.documentElement.lang.slice(0, 2)] || TEXT.es;
  let idleName = '', timeline = null, spot = {};
  const tip = () => {
    if (hovered === 'off' && idleName) return idleName; // día marcado: solo el motivo
    const name = words()[!hovered ? 0 : hovered === 'work' ? 9 : KINDS.indexOf(hovered) + 3];
    const min = hovered && timeline ? stretchMinutes(timeline, hovered, spot) : 0;
    return min ? `${name} · ${durationLabel(min)}` : name;
  };
  // Las horas del medio que chocan (pantallas angostas) se ocultan; inicio y fin siempre quedan.
  const fit = () => {
    const marks = [...host.querySelectorAll('.sbd-mark')];
    if (marks.length < 3 || !host.offsetWidth) return;
    // Primero se decide qué horas se ven, sin contar lo de abajo.
    for (const label of host.querySelectorAll('.sbd-mark small')) label.hidden = true;
    const end = marks.at(-1).getBoundingClientRect().left;
    let edge = marks[0].getBoundingClientRect().right;
    for (const mark of marks.slice(1, -1)) {
      const box = mark.getBoundingClientRect(), fits = box.left >= edge + 4 && box.right <= end - 4;
      mark.style.visibility = fits ? '' : 'hidden';
      if (fits) edge = box.right;
    }
    // Debajo: «Break · 20m»; si no entra, «20m»; si tampoco, nada.
    const seen = marks.filter(mark => mark.style.visibility !== 'hidden');
    seen.forEach((mark, i) => {
      const label = mark.querySelector('small');
      if (!label) return;
      const next = seen[i + 1].getBoundingClientRect();
      // Junto al final solo estorba su rayita: la hora de cierre queda una fila más arriba.
      const limit = i + 2 === seen.length ? next.right - 6 : next.left - 4;
      const over = () => mark.getBoundingClientRect().right > limit;
      label.hidden = false;
      if (over()) label.firstChild.hidden = true;
      if (over()) label.hidden = true;
    });
  };
  // La lista entera se rehace cada segundo: sin estos desfases, brillo y pulso volvían a cero.
  const sync = () => {
    const t = performance.now();
    for (const view of views) {
      const since = t - (introAt.get(view) ?? -Infinity);
      view.style.setProperty('--sbd-shine', `${-Math.round(t % 2400)}ms`);
      view.style.setProperty('--sbd-beat', `${-Math.round(t % 1800)}ms`);
      view.style.setProperty('--sbd-t', `${-Math.round(Math.min(since, INTRO_MS))}ms`);
      view.classList.toggle('sbd-intro', since < INTRO_MS);
    }
  };
  const setOpen = main => {
    if (!main.hasAttribute('role')) return;
    const isOpen = open.has(nameOf(main.dataset.key));
    main.closest('.sblk-card').classList.toggle('sbd-open', isOpen);
    main.setAttribute('aria-expanded', String(isOpen));
  };
  const paint = () => {
    if (list.querySelector('.sbd-card')) return; // ya acomodadas
    const cards = [...list.querySelectorAll('.sblk-card')];
    if (!cards.length) { host.replaceChildren(); return; }
    const w = words(), strip = el('div', 'sbd-strip'), blocks = [];
    strip.id = 'blockDayStrip';
    for (const card of cards) {
      const type = String(card.closest('.sblk-item').dataset.blockType).toLowerCase();
      const block = arrange(card, w[0]);
      setOpen(block.main);
      blocks.push({ ...block, type });
    }
    const data = list.sbdDay || [];
    const view = dayTimeline(blocks, [...data.slice(0, 6), dayMark(data[6], data[7], w[10])]);
    idleName = view.idle;
    timeline = view;
    strip.append(
      timelineView(view, { break: w[5], lunch: w[6] }),
      el('div', 'sbd-legend', ...KINDS.map((kind, i) => el('span', '', el('i', `is-${kind}`), (kind === 'off' && idleName) || w[3 + i]))));
    sync();
    host.title = tip();
    host.setAttribute('aria-expanded', String(legend));
    host.replaceChildren(strip);
    fit();
    if (focusKey && document.activeElement === document.body) {
      restoring = true;
      [...list.querySelectorAll('.sbd-main')].find(main => main.dataset.key === focusKey)?.focus({ preventScroll: true, focusVisible: true });
      restoring = false;
    }
  };

  const keyOf = target => target.closest?.('.sbd-main')?.dataset.key;
  const toggle = key => {
    if (!open.delete(nameOf(key))) open.add(nameOf(key));
    openBlocks(store, open);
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

  const flip = () => {
    legend = !legend;
    legendOpen(store, legend);
    host.setAttribute('aria-expanded', String(legend));
  };
  // El title va en la franja y no en cada color: por dentro se rehace cada segundo y se cerraría solo.
  const point = (kind, where = {}) => { hovered = kind; spot = where; if (host.firstChild) host.title = tip(); };
  host.addEventListener('pointermove', event => point(stateKind(event.target, event.clientX), stateSpot(event.target, event.clientX)));
  host.addEventListener('pointerleave', () => point(''));
  host.addEventListener('pointerdown', event => { down = event.button === 0; });
  host.addEventListener('pointerup', () => { if (down) flip(); down = false; });
  for (const type of ['pointerleave', 'pointercancel']) host.addEventListener(type, () => { down = false; });
  host.addEventListener('click', event => { if (!event.detail) flip(); });
  host.addEventListener('keydown', event => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    flip();
  });

  // El llenado de barras corre cada vez que la vista se abre, no al cargar a escondidas.
  const sizes = new ResizeObserver(() => {
    for (const view of views) {
      if (!view.offsetHeight) shown.delete(view);
      else if (!shown.has(view)) { shown.add(view); introAt.set(view, performance.now()); sync(); }
    }
    fit();
  });
  for (const view of views) sizes.observe(view);
  new MutationObserver(paint).observe(list, { childList: true });
  paint();
  return true;
}
// La vista de la app se inserta después de verificar la sesión: se espera a que exista la lista.
if (typeof document !== 'undefined' && !start()) {
  const wait = new MutationObserver(() => { if (start()) wait.disconnect(); });
  wait.observe(document.documentElement, { childList: true, subtree: true });
}
