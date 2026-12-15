// Celebración al colgar una llamada: el monto de «Ganancias de hoy» sube contando, aparece «+ L 32» con
// chispas y el aro dorado y, si Finanzas apartó plata, una moneda vuela a esa fila y la ilumina.
// Solo anima piezas que ya están en pantalla; si no se ven devuelve false y el aviso queda como siempre.
import { settings } from './app-context.js';

export const CALL_CELEBRATION_MS = Object.freeze({
  count: 650, chipIn: 120, chipOut: 2550, ringOn: 120, ringOff: 1100, sparksOff: 1700,
  coinStart: 650, coinFly: 1000, rowCount: 500, rowHold: 1100, fade: 260,
});

// [x %, y %, tamaño px, retraso ms] alrededor del monto.
const SPARKS = [[3, -4, 12, 0], [30, -10, 9, 100], [56, 0, 12, 200], [100, 8, 14, 300], [12, 100, 11, 150]];
const MAX_ROWS = 3;

let ctx = {};
let current = null;

// Funciones de la app que la celebración necesita: earningsTexts(usd) → { main, other, pct }, chipText(usd),
// financeRowView(id, assigned) → { assigned, el } y canPlayFor(dayKey).
export function configureCallCelebration(context = {}) {
  ctx = { ...ctx, ...context };
}

const easeOut = (p) => 1 - (1 - p) ** 3;
const easeInOut = (p) => (p < .5 ? 4 * p * p * p : 1 - ((-2 * p + 2) ** 3) / 2);
const clamp01 = (n) => Math.max(0, Math.min(1, n));
const clock = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());

function reducedMotion() {
  try { return !!(globalThis.matchMedia && globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch { return false; }
}

function shown(el) {
  if (!el || el.isConnected === false || typeof el.getBoundingClientRect !== 'function') return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function textRect(el) {
  try {
    const range = el.ownerDocument.createRange();
    range.selectNodeContents(el);
    const rect = range.getBoundingClientRect();
    if (rect.width > 0) return rect;
  } catch { /* se usa la caja del elemento */ }
  return el.getBoundingClientRect();
}

function overlaps(a, b, gapX = 0, gapY = gapX) {
  return a.left < b.right + gapX && a.right > b.left - gapX && a.top < b.bottom + gapY && a.bottom > b.top - gapY;
}

// Filas de Finanzas que recibieron plata con esta llamada (las anota financeReconcileAssignmentsToEarnings).
export function callCelebrationTargets(source = settings, now = Date.now()) {
  const distribution = source?.financeLastDistribution;
  const at = Date.parse(distribution?.at);
  const age = now - at;
  if (!Number.isFinite(at) || age < -1000 || age > 5000 || !Array.isArray(distribution?.items)) return [];
  return distribution.items
    .map((item) => ({ id: String(item?.id ?? ''), delta: Number(item?.amount) }))
    .filter((item) => item.id && Number.isFinite(item.delta) && item.delta > 0.004)
    .slice(0, MAX_ROWS);
}

function findRow(id) {
  const box = document.getElementById('financePreviewBox');
  if (!box) return null;
  for (const row of box.querySelectorAll('.fin-preview-row[data-fin-row-id]')) if (row.dataset.finRowId === id) return row;
  return null;
}

function makeChip(doc, className, text) {
  const chip = doc.createElement('span');
  chip.className = className;
  chip.setAttribute('aria-hidden', 'true');
  chip.textContent = text;
  return chip;
}

function paintAmount(run, usd) {
  const texts = ctx.earningsTexts?.(usd);
  if (!texts) return;
  if (run.valueEl.textContent !== texts.main) run.valueEl.textContent = texts.main;
  if (run.otherEl && run.otherEl.textContent !== texts.other) run.otherEl.textContent = texts.other;
  if (run.badgeEl) {
    const badge = `${Math.round(texts.pct)}%`;
    if (run.badgeEl.textContent !== badge) run.badgeEl.textContent = badge;
    run.ringEl.style.setProperty('--ring-pct', String(texts.pct));
  }
}

function placeAmountChip(run) {
  const chip = run.chip;
  if (!chip) return;
  const hostRect = run.host.getBoundingClientRect();
  const text = textRect(run.valueEl);
  const left = text.right - hostRect.left + 10;
  const top = text.top - hostRect.top + (text.height - chip.offsetHeight) / 2;
  chip.style.left = `${Math.round(left)}px`;
  chip.style.top = `${Math.round(top)}px`;
  // Si no cabe sin tocar el aro de la meta, no se muestra.
  chip.style.visibility = overlaps(chip.getBoundingClientRect(), run.ringEl.getBoundingClientRect(), 4) ? 'hidden' : '';
}

// El «+ L 32» de la fila va en la línea del nombre: pegado a la columna del monto o, si ahí no cabe, justo después del
// nombre. Si de ninguna manera cabe sin tapar texto, no se muestra (la fila igual se ilumina y cuenta).
function placeRowChip(rowEl, chip) {
  const rowRect = rowEl.getBoundingClientRect();
  const nameEl = rowEl.querySelector('.fin-preview-name');
  const nameRect = nameEl ? textRect(nameEl) : null;
  const rightEl = rowEl.querySelector('.fin-preview-right');
  const others = ['.fin-preview-sub', '.fin-preview-amt', '.fin-preview-amt-label'].map((sel) => rowEl.querySelector(sel)).filter(Boolean).map(textRect);
  chip.style.top = `${Math.round((nameRect ? nameRect.top + nameRect.height / 2 : rowRect.top + 12) - rowRect.top - chip.offsetHeight / 2)}px`;
  const options = [];
  if (rightEl) options.push({ right: rowRect.right - rightEl.getBoundingClientRect().left + 10, blockers: nameRect ? [nameRect, ...others] : others });
  if (nameRect) options.push({ left: nameRect.right - rowRect.left + 10, blockers: others });
  for (const option of options) {
    chip.style.left = option.left != null ? `${Math.round(option.left)}px` : 'auto';
    chip.style.right = option.right != null ? `${Math.round(option.right)}px` : 'auto';
    const box = chip.getBoundingClientRect();
    if (box.left >= rowRect.left && box.right <= rowRect.right && !option.blockers.some((rect) => overlaps(box, rect, 4, -2))) {
      chip.style.visibility = '';
      return;
    }
  }
  chip.style.visibility = 'hidden';
}

function paintRow(rowEl, view) {
  const copy = (selector, prop) => {
    const live = rowEl.querySelector(selector), next = view.el.querySelector(selector);
    if (live && next && live[prop] !== next[prop]) live[prop] = next[prop];
  };
  copy('.fin-preview-sub', 'innerHTML');
  copy('.fin-preview-amt', 'textContent');
  copy('.fin-preview-amt-label', 'innerHTML');
  const bar = rowEl.querySelector('.fin-preview-bar > div'), nextBar = view.el.querySelector('.fin-preview-bar > div');
  if (bar && nextBar && bar.style.width !== nextBar.style.width) bar.style.width = nextBar.style.width;
}

function clearRowGain(rowEl) {
  rowEl.classList.remove('is-gain', 'is-gain-out');
  rowEl.querySelectorAll(':scope > .call-gain-chip').forEach((node) => node.remove());
}

function finish(run) {
  if (!run || run.done) return;
  run.done = true;
  if (run.frame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(run.frame);
  clearTimeout(run.timer);
  if (current === run) current = null;
  try {
    paintAmount(run, run.to);
    run.chip?.remove();
    run.sparks?.remove();
    run.coin?.remove();
    run.ringEl.classList.remove('is-call-pop');
    for (const target of run.targets) {
      const rowEl = findRow(target.id);
      if (!rowEl) continue;
      const view = ctx.financeRowView?.(target.id);
      if (view) paintRow(rowEl, view);
      clearRowGain(rowEl);
    }
  } catch { /* la celebración nunca debe romper la app */ }
}

function updateCoin(run, t) {
  const rowEl = run.coinRow && run.coinRow.isConnected ? run.coinRow : findRow(run.targets[0].id);
  const icon = rowEl?.querySelector('.fin-preview-icon');
  if (!icon || !run.coin) return;
  run.coinRow = rowEl;
  const to = icon.getBoundingClientRect();
  const end = { x: to.left + to.width / 2, y: to.top + to.height / 2 };
  const p = clamp01((t - run.coinAt) / CALL_CELEBRATION_MS.coinFly);
  const k = easeInOut(p);
  const mid = { x: Math.max(run.coinFrom.x, end.x) + 36, y: (run.coinFrom.y + end.y) / 2 };
  const x = (1 - k) ** 2 * run.coinFrom.x + 2 * (1 - k) * k * mid.x + k ** 2 * end.x;
  const y = (1 - k) ** 2 * run.coinFrom.y + 2 * (1 - k) * k * mid.y + k ** 2 * end.y;
  const scale = 1 + .7 * Math.sin(Math.PI * p);
  const opacity = Math.min(1, p / .12, (1 - p) / .1 + .02);
  run.coin.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) scale(${scale.toFixed(2)})`;
  run.coin.style.opacity = String(clamp01(opacity));
}

// Si se abre una ventana (por ejemplo «Esta llamada cuenta») la animación queda tapada: se corta y el aviso de
// texto sale como siempre cuando la ventana se cierre.
function cancelForModal(run) {
  finish(run);
  try { run.onCancel?.(); } catch { /* el aviso de texto es solo un respaldo */ }
}

function step(run) {
  if (run.done || current !== run) return;
  const T = CALL_CELEBRATION_MS;
  if (document.querySelector('.modal-overlay.open')) { cancelForModal(run); return; }
  const t = clock() - run.t0;
  try {
    // Monto, equivalente y aro de la meta suben contando.
    if (t <= T.count + 60) paintAmount(run, run.from + (run.to - run.from) * easeOut(clamp01(t / T.count)));
    if (!run.chip && t >= T.chipIn) {
      run.chip = makeChip(run.doc, 'call-gain-chip', run.chipLabel);
      run.host.appendChild(run.chip);
      globalThis.requestAnimationFrame?.(() => run.chip?.classList.add('is-in'));
    }
    if (run.chip) {
      placeAmountChip(run);
      if (t >= T.chipOut) run.chip.classList.add('is-out');
    }
    run.ringEl.classList.toggle('is-call-pop', t >= T.ringOn && t < T.ringOff);
    if (run.sparks && t >= T.sparksOff) { run.sparks.remove(); run.sparks = null; }

    // La moneda sale hacia la fila de Finanzas solo si esa fila se ve en este momento.
    if (run.targets.length && run.landing == null && t >= T.coinStart) {
      const first = findRow(run.targets[0].id);
      if (shown(first) && shown(first.querySelector('.fin-preview-icon'))) {
        const text = textRect(run.valueEl);
        run.coinFrom = { x: text.right - 8, y: text.top + text.height / 2 };
        run.coinAt = t;
        run.coin = run.doc.createElement('span');
        run.coin.className = 'call-coin';
        run.coin.setAttribute('aria-hidden', 'true');
        run.doc.body.appendChild(run.coin);
        run.landing = t + T.coinFly;
        run.end = run.landing + T.rowHold + T.fade;
      } else {
        run.landing = Infinity;
      }
    }
    if (run.coin) {
      if (t < run.landing) updateCoin(run, t);
      else { run.coin.remove(); run.coin = null; }
    }

    // Las filas que recibieron plata se ven como estaban hasta que la moneda aterriza, y ahí cuentan hacia arriba.
    for (const target of run.targets) {
      const rowEl = findRow(target.id);
      if (!rowEl) continue;
      // Con moneda, la fila cuenta cuando aterriza; sin moneda (fila escondida) cuenta sin brillo.
      const countAt = run.landing == null ? Infinity : (Number.isFinite(run.landing) ? run.landing : T.coinStart);
      const progress = t >= countAt ? easeOut(clamp01((t - countAt) / T.rowCount)) : 0;
      const landed = Number.isFinite(run.landing) && t >= run.landing;
      const cents = Math.round((target.real - target.delta * (1 - progress)) * 100);
      if (target.cents !== cents || target.el !== rowEl) {
        const view = ctx.financeRowView?.(target.id, cents / 100);
        if (view) paintRow(rowEl, view);
        target.cents = cents;
        target.el = rowEl;
      }
      if (landed) {
        if (!rowEl.classList.contains('is-gain')) {
          rowEl.classList.add('is-gain');
          if (!rowEl.querySelector(':scope > .call-gain-chip')) rowEl.appendChild(makeChip(run.doc, 'call-gain-chip call-gain-chip--row is-in', target.chipLabel));
        }
        const rowChip = rowEl.querySelector(':scope > .call-gain-chip');
        if (rowChip) placeRowChip(rowEl, rowChip);
        rowEl.classList.toggle('is-gain-out', t >= run.landing + T.rowHold);
      }
    }
  } catch {
    finish(run);
    return;
  }
  if (t >= run.end) { finish(run); return; }
  schedule(run);
}

function schedule(run) {
  if (typeof requestAnimationFrame === 'function') run.frame = requestAnimationFrame(() => step(run));
  else run.timer = setTimeout(() => step(run), 16);
}

export function stopCallCelebration() {
  if (current) finish(current);
}

// Devuelve true si la celebración quedó en marcha (entonces el texto de «llamada normal» sobra).
export function playCallCelebration({ dayKey, afterUsd, gainUsd, onCancel } = {}) {
  if (typeof document === 'undefined' || reducedMotion() || document.hidden) return false;
  const after = Number(afterUsd), gain = Number(gainUsd);
  if (!(gain > 0) || !Number.isFinite(after) || !ctx.earningsTexts || !ctx.chipText) return false;
  if (ctx.canPlayFor && !ctx.canPlayFor(dayKey)) return false;
  const valueEl = document.getElementById('earningsValue');
  const ringEl = document.getElementById('earningsGoalRing');
  const host = valueEl?.parentElement;
  if (!valueEl || !ringEl || !host || !shown(valueEl) || document.querySelector('.modal-overlay.open')) return false;
  stopCallCelebration();

  const doc = valueEl.ownerDocument;
  const targets = callCelebrationTargets()
    .map((target) => {
      const view = ctx.financeRowView?.(target.id);
      return view ? { ...target, real: view.assigned, chipLabel: ctx.chipText(target.delta), cents: null, el: null } : null;
    })
    .filter(Boolean);
  const run = {
    doc, valueEl, ringEl, host, targets, onCancel,
    otherEl: document.getElementById('earningsConvertedText'),
    badgeEl: document.getElementById('goalPctBadge'),
    from: Math.max(0, after - gain), to: after,
    chipLabel: ctx.chipText(gain),
    t0: clock(), end: CALL_CELEBRATION_MS.chipOut + CALL_CELEBRATION_MS.fade,
    chip: null, coin: null, coinRow: null, coinFrom: null, coinAt: 0, landing: null, frame: 0, timer: 0, done: false,
  };
  current = run;

  run.sparks = doc.createElement('span');
  run.sparks.className = 'call-sparks';
  run.sparks.setAttribute('aria-hidden', 'true');
  for (const [x, y, size, delay] of SPARKS) {
    const star = doc.createElement('i');
    star.style.setProperty('left', `${x}%`);
    star.style.setProperty('top', `${y}%`);
    star.style.setProperty('--s', `${size}px`);
    star.style.setProperty('--d', `${delay}ms`);
    run.sparks.appendChild(star);
  }
  host.appendChild(run.sparks);
  paintAmount(run, run.from);
  schedule(run);
  return true;
}
