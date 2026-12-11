// Celebración dorada continua mientras la meta (Hoy o Ciclo) esté cumplida o «Brillos todo el día» esté encendido.
const SPARKS = [
  [3, -4, 12, 0], [30, -10, 9, 200], [56, 0, 12, 400], [100, 8, 14, 600],
  [12, 100, 11, 800], [48, 108, 9, 1000], [88, 98, 12, 1200]
];
const WAVE_DELAYS_MS = [0, 600];

export function markGoalMet(ringEl, met) {
  if (ringEl && ringEl.classList && typeof ringEl.classList.toggle === 'function') ringEl.classList.toggle('is-goal-met', !!met);
}

function prefersReducedMotion() {
  try { return !!(globalThis.matchMedia && globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch { return false; }
}

function stopGoalCelebration(valueEl, ringEl) {
  valueEl.classList.remove('is-goal-bump');
  valueEl.parentElement.querySelectorAll('.goal-sparks').forEach((n) => n.remove());
  ringEl.querySelectorAll('.goal-wave').forEach((n) => n.remove());
}

// Se llama en cada repintado: si ya corre no la reinicia; la apaga cuando `on` pasa a falso o con movimiento reducido.
export function keepGoalCelebration(valueEl, ringEl, on) {
  if (!valueEl || !valueEl.classList || !valueEl.parentElement || !ringEl || typeof ringEl.appendChild !== 'function') return false;
  const doc = valueEl.ownerDocument;
  if (!on || !doc || typeof doc.createElement !== 'function' || prefersReducedMotion()) {
    stopGoalCelebration(valueEl, ringEl);
    return false;
  }
  const host = valueEl.parentElement;
  if (valueEl.classList.contains('is-goal-bump')
    && host.querySelectorAll('.goal-sparks').length === 1
    && ringEl.querySelectorAll('.goal-wave').length === WAVE_DELAYS_MS.length) return true;
  stopGoalCelebration(valueEl, ringEl);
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
  for (const delay of WAVE_DELAYS_MS) {
    const wave = doc.createElement('span');
    wave.className = 'goal-wave';
    wave.setAttribute('aria-hidden', 'true');
    wave.style.setProperty('--d', `${delay}ms`);
    ringEl.appendChild(wave);
  }
  return true;
}
