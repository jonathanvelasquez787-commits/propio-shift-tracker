// Celebración dorada al cruzar el 100 % de la meta (Hoy y Ciclo).
const SPARKS = [
  [3, -4, 12, 0], [30, -10, 9, 70], [56, 0, 12, 130], [100, 8, 14, 40],
  [12, 100, 11, 110], [48, 108, 9, 170], [88, 98, 12, 90]
];
const WAVE_DELAYS_MS = [0, 260];
const CELEBRATE_MS = 1700;
const REPEAT_MS = 5500;
const repeatAt = new Map();
const lastSeen = new Map();
const lastView = new Map();
const waiting = new Map();
const timers = new Map();

export function markGoalMet(ringEl, met) {
  if (ringEl && ringEl.classList && typeof ringEl.classList.toggle === 'function') ringEl.classList.toggle('is-goal-met', !!met);
}

// Verdadero solo cuando, con la misma vista y la misma meta, lo ganado sube y pasa de «sin meta» a «meta cumplida».
export function goalCrossed(kind, viewKey, goal, earnings, met) {
  const before = lastSeen.get(kind);
  lastSeen.set(kind, { viewKey, goal, earnings, met: !!met });
  return !!before && before.viewKey === viewKey && before.goal === goal && !before.met && !!met && earnings > before.earnings;
}

// Verdadero cuando se cambia de día o de ciclo y la vista nueva ya tiene la meta cumplida; el primer render nunca.
// Si en ese momento la tarjeta no se ve (otra pantalla, tarjeta cerrada), espera y dispara cuando se vea.
export function goalArrived(kind, viewKey, met, shown = true) {
  const changed = lastView.has(kind) && lastView.get(kind) !== viewKey;
  lastView.set(kind, viewKey);
  if (changed) waiting.delete(kind);
  if (changed && met) {
    if (shown) return true;
    waiting.set(kind, viewKey);
    return false;
  }
  if (waiting.get(kind) === viewKey) {
    if (!met) waiting.delete(kind);
    else if (shown) { waiting.delete(kind); return true; }
  }
  return false;
}

// Mientras se mira un día o ciclo pasado con la meta cumplida y la tarjeta se ve, vuelve a ser verdadero cada REPEAT_MS.
export function goalRepeat(kind, viewKey, active, shown, now = Date.now()) {
  const cur = repeatAt.get(kind);
  if (!active || !shown) { repeatAt.delete(kind); return false; }
  if (!cur || cur.viewKey !== viewKey || now < cur.at) { repeatAt.set(kind, { viewKey, at: now }); return false; }
  if (now - cur.at < REPEAT_MS) return false;
  repeatAt.set(kind, { viewKey, at: now });
  return true;
}

export function isShown(el) {
  return !el || typeof el.getClientRects !== 'function' || el.getClientRects().length > 0;
}

function prefersReducedMotion() {
  try { return !!(globalThis.matchMedia && globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch { return false; }
}

export function celebrateGoal(valueEl, ringEl) {
  if (!valueEl || !valueEl.classList || !valueEl.parentElement || !ringEl || typeof ringEl.appendChild !== 'function') return false;
  const doc = valueEl.ownerDocument;
  if (!doc || typeof doc.createElement !== 'function' || prefersReducedMotion()) return false;
  const host = valueEl.parentElement;
  host.querySelectorAll('.goal-sparks').forEach((n) => n.remove());
  ringEl.querySelectorAll('.goal-wave').forEach((n) => n.remove());
  valueEl.classList.remove('is-goal-bump');
  void valueEl.offsetWidth;
  valueEl.classList.add('is-goal-bump');
  const sparks = doc.createElement('span');
  sparks.className = 'goal-sparks';
  sparks.setAttribute('aria-hidden', 'true');
  for (const [x, y, size, delay] of SPARKS) {
    const star = doc.createElement('i');
    star.style.setProperty('left', `${x}%`);
    star.style.setProperty('top', `${y}%`);
    star.style.setProperty('--s', `${size}px`);
    star.style.setProperty('--d', `${delay}ms`);
    sparks.appendChild(star);
  }
  host.appendChild(sparks);
  const waves = WAVE_DELAYS_MS.map((delay) => {
    const wave = doc.createElement('span');
    wave.className = 'goal-wave';
    wave.setAttribute('aria-hidden', 'true');
    wave.style.setProperty('--d', `${delay}ms`);
    ringEl.appendChild(wave);
    return wave;
  });
  clearTimeout(timers.get(valueEl));
  timers.set(valueEl, setTimeout(() => {
    timers.delete(valueEl);
    valueEl.classList.remove('is-goal-bump');
    sparks.remove();
    waves.forEach((w) => w.remove());
  }, CELEBRATE_MS));
  return true;
}
