import { translateText } from './i18n.js';

// Tips y consejos que salen donde dice «Jamás negocio con mis excusas». Aquí solo vive la
// lógica (cuándo sale cada uno, qué se elige, cuánto dura); lo que se pinta está en
// saludo-tips-view.js.

export const TIPS_STORAGE_KEY = 'propio_shift_tracker_greeting_tips_v1';
export const AUTO_COOLDOWN_MS = 20 * 60000;
export const TIP_PAGE_MS = 5000;
export const TIP_TOTAL_MS = 20000;
export const LONG_CALL_MIN = 10;
export const IDLE_MIN = 10;
export const START_WINDOW_MIN = 30;
export const NO_PAUSE_MIN = 90;
export const END_WINDOW_MIN = 90;
export const AFTER_CALL_AUTO_MIN = 3;
export const AFTER_CALL_TAP_MIN = 10;
export const GOOD_CALL_EVERY = 3;

export const TIP_MOMENTS = ['inicio', 'llamada-larga', 'llamada-mala', 'llamada-buena', 'espera', 'pausa', 'final'];
const LIVE_STATUSES = new Set(['Working', 'Conectado', 'En llamada', 'Break', 'Lunch']);
const IDLE_STATUSES = new Set(['Working', 'Conectado']);

export const TIPS = [
  { id: 'empezar-hoy', moments: ['inicio'], text: () => translateText('¿No tienes ganas de empezar hoy? Visualiza tu meta, tú sabes que sí tienes la disciplina para lograrlo hoy, no mañana, HOY.') },
  { id: 'tranquilo', moments: ['llamada-larga'], text: () => translateText('Tranquilo, habla lento, sin gritar, tono suave, afloja los hombros, cuello y el resto de tu cuerpo.') },
  { id: 'nunca-volveras', moments: ['llamada-larga'], text: () => translateText('Probablemente nunca en tu vida volverás a hablar de nuevo con esas personas, así que no te estreses por esa llamada.') },
  { id: 'ey-no-te-estreses', moments: ['llamada-larga'], text: () => translateText('¡Ey! No te estreses, entre más tiempo tome esa llamada más cerca estarás de tu meta.') },
  { id: 'estado-de-animo', moments: ['llamada-larga', 'pausa'], text: () => translateText('Tu estado de ánimo es tu fuente de energía, respira profundo durante 4 segundos y exhala durante 7 segundos para relajarte.') },
  { id: 'pausas', moments: ['pausa', 'general'], text: () => translateText('Toma pausas estratégicas durante tu turno para no abrumarte.') },
  { id: 'llamada-estreso', moments: ['llamada-mala'], text: () => translateText('¿Una llamada te estresó? Escribe en un papel lo que pasó y cómo te hizo sentir para sacarlo de tu mente.') },
  { id: 'medir', moments: ['espera', 'general'], text: () => translateText('Lo que no se puede medir no se puede mejorar.') },
  { id: 'eres', moments: ['inicio', 'general'], text: () => translateText('Eres lo que piensas.') },
  { id: 'terminar', moments: ['final'], text: () => translateText('¿No tienes ganas de terminar tu turno? Enfócate, antes dijiste que tendrías disciplina hoy, no mañana, HOY.') },
  { id: 'paciencia', moments: ['espera', 'general'], text: () => translateText('El que tiene paciencia llega a la meta.') },
  { id: 'buen-final', moments: ['final'], text: () => translateText('Más vale un buen final que un buen principio.') },
  { id: 'tu-puedes', moments: ['llamada-buena', 'final', 'general'], text: () => translateText('¡Tú puedes y lo sabes, sigue así!') },
  { id: 'evidencia', moments: ['llamada-mala'], text: () => translateText('Tienes evidencia que lo has hecho bien antes, nunca dejes que una mala llamada te desvíe de tu meta.') },
  { id: 'lo-lejos', moments: ['llamada-buena', 'general'], text: () => translateText('Mira lo lejos que has llegado, tú tienes la capacidad de lograr todo lo que te propongas.') },
  { id: 'peor-enemigo', moments: ['inicio'], text: () => translateText('Tu peor enemigo es tu mente, escribe tu meta junto a los pasos para lograrlo y siempre tenlo a la vista para no desviarte.') },
  { id: 'por-que-dudas', moments: ['inicio'], text: () => translateText('¿Por qué dudas? Si ya lo has logrado antes, enfoca tu mente en tu meta, no en las excusas.') },
  { id: 'solo-mente', moments: ['llamada-larga', 'llamada-mala'], text: () => translateText('Solo es tu mente, nada malo va a pasar.') },
];

const KNOWN_IDS = new Set(TIPS.map(tip => tip.id));

// Mientras se esperan llamadas también salen los de ánimo generales, para que haya de dónde escoger.
export function tipsForMoment(moment) {
  const pool = TIPS.filter(tip => tip.moments.includes(moment) || (moment === 'espera' && tip.moments.includes('general')));
  return pool.length ? pool : TIPS.filter(tip => tip.moments.includes('general'));
}

// Elige al azar entre los tips del momento que todavía no salieron; cuando salieron todos, la
// bolsa se reinicia. Nunca repite el tip que acaba de salir si hay otro.
export function pickTip({ moment, seen = {}, lastId = null, random = Math.random }) {
  const pool = tipsForMoment(moment);
  const bag = Array.isArray(seen[moment]) ? seen[moment] : [];
  let fresh = pool.filter(tip => !bag.includes(tip.id));
  const reset = !fresh.length;
  if (reset) fresh = pool;
  const candidates = fresh.filter(tip => tip.id !== lastId);
  const list = candidates.length ? candidates : fresh;
  const tip = list[Math.min(list.length - 1, Math.floor(random() * list.length))];
  return { tip, seen: { ...seen, [moment]: reset ? [tip.id] : [...bag, tip.id] } };
}

const minutesSince = (nowMs, thenMs) => (nowMs - thenMs) / 60000;

// Momento que corresponde al toque del usuario sobre el texto.
export function momentForTap(ctx = {}) {
  const nowMs = ctx.nowMs;
  if (ctx.status === 'En llamada') return 'llamada-larga';
  if (ctx.status === 'Break' || ctx.status === 'Lunch') return 'pausa';
  if (ctx.lastCall && minutesSince(nowMs, ctx.lastCall.endMs) >= 0 && minutesSince(nowMs, ctx.lastCall.endMs) <= AFTER_CALL_TAP_MIN) {
    return ctx.lastCall.bad ? 'llamada-mala' : 'llamada-buena';
  }
  if (!LIVE_STATUSES.has(ctx.status)) return ctx.status === 'No iniciado' ? 'inicio' : 'general';
  if (ctx.shiftStartMs && minutesSince(nowMs, ctx.shiftStartMs) <= START_WINDOW_MIN) return 'inicio';
  if (Number.isFinite(ctx.minToPlannedEnd) && ctx.minToPlannedEnd > 0 && ctx.minToPlannedEnd <= END_WINDOW_MIN) return 'final';
  const idleRef = ctx.lastCall?.endMs || ctx.shiftStartMs;
  if (IDLE_STATUSES.has(ctx.status) && idleRef && minutesSince(nowMs, idleRef) >= IDLE_MIN) return 'espera';
  return 'general';
}

// Momento estratégico que se cumple AHORA (o null). `fired` son las llaves que ya salieron.
export function detectAutoMoment(ctx = {}, fired = new Set()) {
  if (!ctx.viewingToday || !LIVE_STATUSES.has(ctx.status)) return null;
  const nowMs = ctx.nowMs;
  const pending = key => !fired.has(key);

  if (ctx.status === 'En llamada' && ctx.activeCallStartMs && minutesSince(nowMs, ctx.activeCallStartMs) >= LONG_CALL_MIN) {
    const key = `larga:${ctx.activeCallKey || ctx.activeCallStartMs}`;
    if (pending(key)) return { moment: 'llamada-larga', key };
  }

  if (ctx.status !== 'En llamada' && ctx.lastCall) {
    const age = minutesSince(nowMs, ctx.lastCall.endMs);
    if (age >= 0 && age <= AFTER_CALL_AUTO_MIN) {
      if (ctx.lastCall.bad) {
        const key = `mala:${ctx.lastCall.id}`;
        if (pending(key)) return { moment: 'llamada-mala', key };
      } else if (ctx.callsToday > 0 && ctx.callsToday % GOOD_CALL_EVERY === 0) {
        const key = `buena:${ctx.lastCall.id}`;
        if (pending(key)) return { moment: 'llamada-buena', key };
      }
    }
  }

  if (ctx.pause) {
    const key = `pausa:${ctx.pause.key || ctx.pause.startMs}`;
    if (pending(key)) return { moment: 'pausa', key };
  } else if (IDLE_STATUSES.has(ctx.status)) {
    const ref = ctx.lastPauseEndMs || ctx.shiftStartMs;
    if (ref && minutesSince(nowMs, ref) >= NO_PAUSE_MIN) {
      const key = `sinpausa:${ref}`;
      if (pending(key)) return { moment: 'pausa', key };
    }
  }

  if (ctx.shiftStartMs && minutesSince(nowMs, ctx.shiftStartMs) <= START_WINDOW_MIN) {
    const key = `inicio:${ctx.dayKey}`;
    if (pending(key)) return { moment: 'inicio', key };
  }

  if (Number.isFinite(ctx.minToPlannedEnd) && ctx.minToPlannedEnd > 0 && ctx.minToPlannedEnd <= END_WINDOW_MIN) {
    const key = `final:${ctx.dayKey}`;
    if (pending(key)) return { moment: 'final', key };
  }

  if (IDLE_STATUSES.has(ctx.status)) {
    const ref = ctx.lastCall?.endMs || ctx.shiftStartMs;
    if (ref && minutesSince(nowMs, ref) >= IDLE_MIN) {
      const key = `espera:${ref}`;
      if (pending(key)) return { moment: 'espera', key };
    }
  }
  return null;
}

function normalizeMemory(raw) {
  const seen = {};
  if (raw && typeof raw.seen === 'object' && raw.seen) {
    for (const [moment, ids] of Object.entries(raw.seen)) {
      if (Array.isArray(ids)) seen[moment] = ids.filter(id => KNOWN_IDS.has(id));
    }
  }
  return {
    seen,
    last: KNOWN_IDS.has(raw?.last) ? raw.last : null,
    lastAutoAt: Number.isFinite(raw?.lastAutoAt) ? raw.lastAutoAt : 0,
    fired: Array.isArray(raw?.fired) ? raw.fired.filter(key => typeof key === 'string').slice(-60) : [],
  };
}

export function createTipEngine({ now = () => Date.now(), random = Math.random, storage = null, storageKey = TIPS_STORAGE_KEY } = {}) {
  let memory;
  try { memory = normalizeMemory(JSON.parse(storage?.getItem(storageKey) || 'null')); } catch { memory = normalizeMemory(null); }
  const save = () => { try { storage?.setItem(storageKey, JSON.stringify(memory)); } catch { /* el almacenamiento local puede estar bloqueado */ } };

  function commit(moment, key, currentId) {
    const picked = pickTip({ moment, seen: memory.seen, lastId: currentId || memory.last, random });
    memory.seen = picked.seen;
    memory.last = picked.tip.id;
    if (key) {
      memory.lastAutoAt = now();
      memory.fired = [...memory.fired, key].slice(-60);
    }
    save();
    return { tip: picked.tip, moment };
  }

  return {
    // Tip automático si hay un momento estratégico y pasaron 20 min desde el último automático.
    auto(ctx) {
      const found = detectAutoMoment(ctx, new Set(memory.fired));
      if (!found || now() - memory.lastAutoAt < AUTO_COOLDOWN_MS) return null;
      return commit(found.moment, found.key, null);
    },
    // Toque del usuario: pasa al siguiente tip del momento, sin esperar los 20 min.
    tap(ctx, currentId = null) {
      return commit(momentForTap(ctx), null, currentId);
    },
    snapshot: () => JSON.parse(JSON.stringify(memory)),
  };
}

// Parte el texto en páginas que caben en el espacio. `fits(texto)` dice si un texto cabe.
// Primero se respetan las frases (comas y puntos); si una frase sola no cabe, se parte por palabras.
export function splitTipPages(text, fits) {
  const source = String(text || '').trim();
  if (!source) return [''];
  const units = (source.match(/[^,.?!]+[,.?!]*\s*/g) || [source]).map(unit => unit.trim()).filter(Boolean);
  const pages = [];
  let current = '';
  for (const unit of units) {
    const joined = current ? `${current} ${unit}` : unit;
    if (fits(joined)) { current = joined; continue; }
    if (current) { pages.push(current); current = ''; }
    if (fits(unit)) { current = unit; continue; }
    for (const word of unit.split(/\s+/)) {
      const next = current ? `${current} ${word}` : word;
      if (!fits(next) && current) { pages.push(current); current = word; } else current = next;
    }
  }
  if (current) pages.push(current);
  return pages.length ? pages : [source];
}

export function tipDuration(pageCount) {
  return Math.max(TIP_TOTAL_MS, Math.max(1, pageCount) * TIP_PAGE_MS + 5000);
}

// Página que toca mostrar a los `elapsedMs` de haber salido el tip; null = ya terminó.
export function tipFrame(pageCount, elapsedMs) {
  if (!(elapsedMs >= 0) || elapsedMs >= tipDuration(pageCount)) return null;
  return { page: Math.min(Math.max(1, pageCount) - 1, Math.floor(elapsedMs / TIP_PAGE_MS)) };
}

const toMinutes = value => {
  const match = /^(\d{1,2}):(\d{2})/.exec(String(value || ''));
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
};

// Minutos que faltan para el final del horario de hoy (null si hoy es libre o no hay horario).
export function minutesToPlannedEnd(dayConfig, date = new Date()) {
  if (!dayConfig || dayConfig.off) return null;
  const start = toMinutes(dayConfig.start);
  let end = toMinutes(dayConfig.end);
  if (start === null || end === null) return null;
  let current = date.getHours() * 60 + date.getMinutes() + date.getSeconds() / 60;
  if (end <= start) {
    end += 1440;
    if (current < start) current += 1440;
  }
  return end - current;
}
