import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  TIPS, TIP_MOMENTS, AUTO_COOLDOWN_MS, tipsForMoment, pickTip, momentForTap, detectAutoMoment,
  createTipEngine, splitTipPages, tipDuration, tipFrame, minutesToPlannedEnd,
} from '../js/saludo-tips.js';
import { mountGreetingTips } from '../js/saludo-tips-view.js';
import { setLanguage } from '../js/i18n.js';

setLanguage('es');

const T0 = Date.UTC(2026, 11, 4, 16, 30);
const MIN = 60000;
const base = (extra = {}) => ({
  nowMs: T0, dayKey: '12/04/2026', viewingToday: true, status: 'Working',
  shiftStartMs: T0 - 120 * MIN, lastPauseEndMs: T0 - 30 * MIN, pause: null,
  activeCallStartMs: null, activeCallKey: null,
  lastCall: { id: 'c1', endMs: T0 - 5 * MIN, bad: false }, callsToday: 5, minToPlannedEnd: 300,
  ...extra,
});
const moment = (ctx, fired = new Set()) => detectAutoMoment(ctx, fired)?.moment || null;

test('Tips del saludo: están los 18 textos corregidos y cada momento tiene con qué salir', () => {
  assert.equal(TIPS.length, 18);
  assert.equal(new Set(TIPS.map(tip => tip.id)).size, 18);
  const texts = TIPS.map(tip => tip.text());
  for (const text of texts) assert.ok(text.length > 10 && text.trim() === text);
  const all = texts.join('\n');
  for (const typo of ['evidencía', 'enfóca', 'Porque dudas', 'tu sabes', 'estreso ', ' paso y ', 'mas cerca', 'escribé']) assert.ok(!all.includes(typo), typo);
  for (const phrase of ['tú sabes que sí', '¿Por qué dudas?', 'te estresó', 'lo que pasó', 'más cerca', '¡Ey!', 'Tienes evidencia']) assert.ok(all.includes(phrase), phrase);
  for (const name of TIP_MOMENTS) assert.ok(tipsForMoment(name).length >= 2, name);
  assert.ok(tipsForMoment('general').length >= 4);
  setLanguage('en');
  try {
    const english = TIPS.map(tip => tip.text());
    english.forEach((text, i) => assert.ok(text !== texts[i] && !/[¿¡áéíóúñ]/i.test(text), TIPS[i].id));
  } finally { setLanguage('es'); }
});

test('Tips del saludo: la bolsa no repite hasta agotar los del momento y nunca repite el último', () => {
  let seen = {}, lastId = null;
  const first = new Set();
  for (let i = 0; i < tipsForMoment('inicio').length; i += 1) {
    const picked = pickTip({ moment: 'inicio', seen, lastId });
    assert.ok(!first.has(picked.tip.id), 'repitió antes de agotar la bolsa');
    first.add(picked.tip.id); seen = picked.seen; lastId = picked.tip.id;
  }
  assert.equal(first.size, tipsForMoment('inicio').length);
  for (let i = 0; i < 60; i += 1) {
    const picked = pickTip({ moment: 'inicio', seen, lastId });
    assert.notEqual(picked.tip.id, lastId);
    seen = picked.seen; lastId = picked.tip.id;
  }
  const pool = pickTip({ moment: 'no-existe', seen: {}, lastId: null });
  assert.ok(pool.tip.moments.includes('general'));
});

test('Tips del saludo: cada momento estratégico sale solo cuando corresponde', () => {
  assert.equal(moment(base()), null);
  assert.equal(moment(base({ status: 'En llamada', activeCallStartMs: T0 - 11 * MIN, activeCallKey: 'k1' })), 'llamada-larga');
  assert.equal(moment(base({ status: 'En llamada', activeCallStartMs: T0 - 9 * MIN, activeCallKey: 'k1' })), null);
  assert.equal(moment(base({ lastCall: { id: 'c2', endMs: T0 - MIN, bad: true } })), 'llamada-mala');
  assert.equal(moment(base({ lastCall: { id: 'c2', endMs: T0 - 4 * MIN, bad: true } })), null);
  assert.equal(moment(base({ lastCall: { id: 'c3', endMs: T0 - MIN, bad: false }, callsToday: 6 })), 'llamada-buena');
  assert.equal(moment(base({ lastCall: { id: 'c3', endMs: T0 - MIN, bad: false }, callsToday: 5 })), null);
  assert.equal(moment(base({ status: 'Break', pause: { key: 'p1', startMs: T0 - MIN } })), 'pausa');
  assert.equal(moment(base({ lastPauseEndMs: T0 - 91 * MIN })), 'pausa');
  assert.equal(moment(base({ lastPauseEndMs: null, shiftStartMs: T0 - 10 * MIN })), 'inicio');
  assert.equal(moment(base({ shiftStartMs: T0 - 31 * MIN })), null);
  assert.equal(moment(base({ minToPlannedEnd: 60 })), 'final');
  assert.equal(moment(base({ minToPlannedEnd: 100 })), null);
  assert.equal(moment(base({ minToPlannedEnd: 0 })), null);
  assert.equal(moment(base({ lastCall: { id: 'c4', endMs: T0 - 11 * MIN, bad: false } })), 'espera');
  assert.equal(moment(base({ status: 'En llamada', activeCallStartMs: T0 - 11 * MIN, lastCall: { id: 'c5', endMs: T0 - MIN, bad: true }, minToPlannedEnd: 30 })), 'llamada-larga');
  for (const status of ['No iniciado', 'Finalizado']) assert.equal(moment(base({ status, minToPlannedEnd: 30 })), null);
  assert.equal(moment(base({ viewingToday: false, minToPlannedEnd: 30 })), null);
  const found = detectAutoMoment(base({ minToPlannedEnd: 60 }), new Set());
  assert.equal(detectAutoMoment(base({ minToPlannedEnd: 60 }), new Set([found.key])), null);
});

test('Tips del saludo: automático cada 20 min como máximo; el toque pasa al siguiente sin esperar', () => {
  let now = T0;
  const engine = createTipEngine({ now: () => now, random: () => 0 });
  const first = engine.auto(base({ lastCall: { id: 'c4', endMs: T0 - 11 * MIN, bad: false } }));
  assert.equal(first.moment, 'espera');
  assert.equal(engine.auto(base({ minToPlannedEnd: 60 })), null);
  now = T0 + 19 * MIN;
  assert.equal(engine.auto(base({ minToPlannedEnd: 60 })), null);
  const tapped = engine.tap(base({ nowMs: now }), first.tip.id);
  assert.equal(tapped.moment, 'espera');
  assert.notEqual(tapped.tip.id, first.tip.id);
  now = T0 + AUTO_COOLDOWN_MS + MIN;
  const second = engine.auto(base({ minToPlannedEnd: 60 }));
  assert.equal(second.moment, 'final');
  assert.equal(engine.auto(base({ minToPlannedEnd: 60 })), null, 'el mismo momento no vuelve a salir');
  assert.equal(momentForTap(base({ status: 'En llamada' })), 'llamada-larga');
  assert.equal(momentForTap(base({ status: 'Lunch' })), 'pausa');
  assert.equal(momentForTap(base({ lastCall: { id: 'x', endMs: T0 - 2 * MIN, bad: true } })), 'llamada-mala');
  assert.equal(momentForTap(base({ lastCall: { id: 'x', endMs: T0 - 2 * MIN, bad: false } })), 'llamada-buena');
  assert.equal(momentForTap(base({ status: 'No iniciado', shiftStartMs: null, lastCall: null })), 'inicio');
  const older = { id: 'x', endMs: T0 - 30 * MIN, bad: false };
  assert.equal(momentForTap(base({ minToPlannedEnd: 45, lastCall: older })), 'final');
  assert.equal(momentForTap(base({ lastCall: older })), 'espera');
  assert.equal(momentForTap(base({ status: 'Finalizado', lastCall: null })), 'general');
  assert.ok(tipsForMoment('espera').length >= 5, 'al esperar hay de dónde escoger al tocar');
});

test('Tips del saludo: la memoria se guarda, se lee y resiste datos dañados', () => {
  const data = {};
  const storage = { getItem: key => data[key] ?? null, setItem: (key, value) => { data[key] = value; } };
  const one = createTipEngine({ now: () => T0, random: () => 0, storage });
  one.auto(base({ lastCall: { id: 'c4', endMs: T0 - 11 * MIN, bad: false } }));
  const two = createTipEngine({ now: () => T0 + MIN, random: () => 0, storage });
  assert.deepEqual(two.snapshot(), one.snapshot());
  assert.equal(two.auto(base({ minToPlannedEnd: 60 })), null, 'el límite de 20 min sobrevive a recargar');
  const broken = { getItem: () => '{no es json', setItem: () => { throw new Error('bloqueado'); } };
  const safe = createTipEngine({ now: () => T0, random: () => 0, storage: broken });
  assert.doesNotThrow(() => safe.tap(base()));
  const odd = { getItem: () => JSON.stringify({ seen: { inicio: ['no-existe', 'eres'] }, last: 'fantasma', lastAutoAt: 'x', fired: [1, 'a'] }), setItem() {} };
  assert.deepEqual(createTipEngine({ storage: odd }).snapshot(), { seen: { inicio: ['eres'] }, last: null, lastAutoAt: 0, fired: ['a'] });
});

test('Tips del saludo: se parten por frases en páginas que caben y duran lo justo', () => {
  const fits = text => text.length <= 40;
  const pages = splitTipPages('Uno dos tres, cuatro cinco seis siete ocho nueve diez once doce.', fits);
  assert.equal(pages[0], 'Uno dos tres,', 'la primera frase queda sola si la siguiente no cabe entera');
  assert.equal(pages[1], 'cuatro cinco seis siete ocho nueve diez');
  assert.ok(pages.every(fits));
  assert.equal(pages.join(' '), 'Uno dos tres, cuatro cinco seis siete ocho nueve diez once doce.');
  const wide = text => text.length <= 108;
  for (const tip of TIPS) {
    const text = tip.text();
    const parts = splitTipPages(text, wide);
    assert.equal(parts.join(' ').replace(/\s+/g, ' '), text.replace(/\s+/g, ' '));
    assert.ok(parts.every(wide) && parts.every(Boolean), tip.id);
  }
  assert.deepEqual(splitTipPages('', fits), ['']);
  assert.equal(tipDuration(1), 20000);
  assert.equal(tipDuration(2), 20000);
  assert.equal(tipDuration(5), 30000);
  assert.deepEqual(tipFrame(2, 0), { page: 0 });
  assert.deepEqual(tipFrame(2, 5000), { page: 1 });
  assert.deepEqual(tipFrame(2, 19999), { page: 1 });
  assert.equal(tipFrame(2, 20000), null);
  assert.deepEqual(tipFrame(1, 12000), { page: 0 });
});

test('Tips del saludo: minutos que faltan para el final del horario, también si cruza la medianoche', () => {
  const day = { start: '07:00', end: '15:00' };
  assert.equal(minutesToPlannedEnd(day, new Date(2026, 11, 4, 10, 30)), 270);
  assert.equal(minutesToPlannedEnd({ ...day, off: true }, new Date(2026, 11, 4, 10, 30)), null);
  assert.equal(minutesToPlannedEnd(null, new Date()), null);
  assert.equal(minutesToPlannedEnd({ start: '', end: '15:00' }, new Date()), null);
  const night = { start: '22:00', end: '06:00' };
  assert.equal(minutesToPlannedEnd(night, new Date(2026, 11, 4, 23, 0)), 420);
  assert.equal(minutesToPlannedEnd(night, new Date(2026, 11, 5, 2, 0)), 240);
});

class FakeEl {
  constructor(tag) {
    this.tag = tag; this.children = []; this.attrs = {}; this.listeners = {}; this.hidden = false; this.className = '';
    this.clientWidth = 300; this.scrollHeight = 12; this.tabIndex = -1; this.title = ''; this._text = '';
    const set = new Set();
    this.classList = { add: name => set.add(name), remove: name => set.delete(name), contains: name => set.has(name) };
  }
  append(...nodes) { this.children.push(...nodes); }
  remove() {}
  setAttribute(name, value) { this.attrs[name] = value; }
  addEventListener(type, fn) { this.listeners[type] = fn; }
  getBoundingClientRect() { return { height: 19 }; }
  get textContent() { return this._text; }
  set textContent(value) { this._text = value; this.scrollHeight = Math.ceil(value.length / 40) * 12; if (value === '') this.children = []; }
}

test('Tips del saludo: la vista deja el texto de siempre en su sitio, pinta encima y vuelve sola', () => {
  const realDocument = globalThis.document, realComputed = globalThis.getComputedStyle;
  globalThis.document = { createTextNode: () => ({ nodeValue: '' }), createElement: tag => new FakeEl(tag) };
  globalThis.getComputedStyle = () => ({ lineHeight: '12px' });
  try {
    let now = T0;
    const el = new FakeEl('div');
    const ctx = () => base({ nowMs: now, lastPauseEndMs: null, shiftStartMs: now - 10 * MIN });
    const view = mountGreetingTips({ el, getContext: ctx, storage: null, now: () => now });
    const [baseNode, tipEl] = el.children;
    assert.equal(el.attrs.role, 'button');
    assert.equal(el.tabIndex, 0);
    assert.ok(el.title.length > 5);

    view.tick('Jamás negocio con mis excusas');
    assert.equal(baseNode.nodeValue, 'Jamás negocio con mis excusas', 'el texto de siempre se conserva');
    assert.ok(el.classList.contains('is-tip'), 'al empezar el turno sale un tip');
    assert.equal(tipEl.hidden, false);
    const firstText = tipEl.textContent;
    assert.ok(firstText.length > 5);

    now += 25000;
    view.tick('Jamás negocio con mis excusas');
    assert.ok(!el.classList.contains('is-tip'), 'a los 20 s vuelve el de siempre');
    assert.equal(tipEl.hidden, true);
    view.tick('Jamás negocio con mis excusas');
    assert.ok(!el.classList.contains('is-tip'), 'no sale otro antes de 20 min');

    el.listeners.click();
    assert.ok(el.classList.contains('is-tip'), 'tocar el texto muestra un tip');
    const tapped = tipEl.textContent;
    el.listeners.click();
    assert.notEqual(tipEl.textContent, tapped, 'tocar otra vez pasa al siguiente');

    let prevented = 0;
    el.listeners.keydown({ key: 'Tab', preventDefault: () => { prevented += 1; } });
    assert.equal(prevented, 0);
    el.listeners.keydown({ key: 'Enter', preventDefault: () => { prevented += 1; } });
    el.listeners.keydown({ key: ' ', preventDefault: () => { prevented += 1; } });
    assert.equal(prevented, 2);
  } finally {
    globalThis.document = realDocument;
    globalThis.getComputedStyle = realComputed;
  }
});

test('Tips del saludo: la app los pinta encima del texto de siempre sin reservar ni cambiar su alto', () => {
  const app = fs.readFileSync('js/app-main.js', 'utf8');
  assert.match(app, /greetingTips\.tick\(translateText\('Jamás negocio con mis excusas'\)\)/);
  assert.ok(!/greetingSubtitleEl\.textContent\s*=/.test(app), 'ya nadie borra el subtítulo con textContent');
  assert.match(app, /mountGreetingTips\(\{ el: greetingSubtitleEl, getContext: greetingTipContext/);
  const css = fs.readFileSync('css/app-shell.css', 'utf8');
  const block = css.slice(css.indexOf('/* tips del saludo */'), css.indexOf('/* fin tips del saludo */'));
  assert.ok(block.length > 100);
  assert.match(block, /#greetingSubtitle\.is-tip \{ visibility: hidden; \}/);
  assert.match(block, /\.greeting-tip \{ position: absolute;/);
  assert.ok(!/linear-gradient|min-height|[^-]height:\s*\d|margin/.test(block.replace(/line-height/g, '')), 'el bloque no cambia el alto del espacio');
  const view = fs.readFileSync('js/saludo-tips-view.js', 'utf8');
  assert.match(view, /setAttribute\('role', 'button'\)/);
  assert.match(view, /event\.key !== 'Enter' && event\.key !== ' '/);
});
