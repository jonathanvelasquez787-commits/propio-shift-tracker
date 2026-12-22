import test from 'node:test';
import assert from 'node:assert/strict';

// Import dinámico: sin los archivos nuevos cada prueba falla por su cuenta.
const fetcher = () => import('../extension/propio-bridge/v2-history-fetch.js');
const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const two = number => String(number).padStart(2, '0');
const order = value => value.slice(6) + value.slice(0, 2) + value.slice(3, 5);

// DOM mínimo: etiqueta y [atributo="valor"] con descendientes.
function node(tag, attrs = {}, ...children) {
  const { onClick, ...rest } = attrs;
  const element = { tag, attrs: rest, parentElement: null, children, value: rest.value,
    getAttribute: name => rest[name] ?? null, click() { onClick?.(); },
    get textContent() { return (rest.text || '') + children.map(child => child.textContent).join(''); },
    all() { return children.flatMap(child => [child, ...child.all()]); },
    querySelectorAll(selector) {
      const parts = selector.match(/(?:\[[^\]]*\]|[^\s\[])+/g);
      const matches = (item, part) => {
        const name = part.match(/^[a-z]+/)?.[0];
        return (!name || item.tag === name) && [...part.matchAll(/\[([\w-]+)="([^"]*)"\]/g)].every(([, key, value]) => item.attrs[key] === value);
      };
      return element.all().filter(item => {
        let current = item.parentElement, index = parts.length - 2;
        if (!matches(item, parts.at(-1))) return false;
        for (; current && index >= 0; current = current.parentElement) if (matches(current, parts[index])) index--;
        return index < 0;
      });
    } };
  for (const child of children) child.parentElement = element;
  return element;
}

// Portal V2 falso: calendario con rango, Apply, tabla paginada y el botón de estado (que no se debe tocar).
function portal({ applied = ['12/02/2026', '12/20/2026'], rows = [], size = 2, extra = 0, disabled = [] } = {}) {
  const state = { applied: [...applied], draft: [], open: false, month: 2026 * 12 + 11, page: 1 }, log = [], listeners = {};
  const span = text => node('span', { text });
  function calendar() {
    const year = Math.floor(state.month / 12), month = state.month % 12;
    const cell = (date, more = {}) => node('td', {}, node('div', { role: 'button', text: String(date), ...more,
      onClick: () => { const value = `${two(month + 1)}/${two(date)}/${year}`; log.push(value); state.draft.push(value); } }));
    const days = Array.from({ length: new Date(year, month + 1, 0).getDate() }, (_, i) => i + 1);
    return node('div', { role: 'application', 'aria-label': `${MONTHS[month]} de ${year}` },
      node('button', { slot: 'previous', onClick: () => { state.month--; } }), node('button', { slot: 'next', onClick: () => { state.month++; } }),
      node('table', {}, node('tbody', {}, node('tr', {}, cell(9, { 'data-outside-month': 'true' }),
        ...days.map(date => cell(date, disabled.includes(`${two(month + 1)}/${two(date)}/${year}`) ? { 'aria-disabled': 'true' } : {}))))));
  }
  function body() {
    const found = rows.filter(row => order(row[1]) >= order(state.applied[0]) && order(row[1]) <= order(state.applied[1]));
    const pages = Math.ceil(found.length / size);
    const arrow = (label, off, move) => node('button', { 'aria-label': label, ...(off ? { disabled: '' } : {}), onClick: () => { log.push(label); state.page += move; } });
    return node('body', {},
      node('div', { 'data-slot': 'datepicker-wrapper' }, node('input', { value: state.applied.join(' – ') }),
        node('button', { 'aria-expanded': String(state.open), onClick: () => { log.push('calendario'); state.open = !state.open; state.draft = []; } })),
      ...(state.open ? [node('div', { 'data-slot': 'datepicker-popover' }, calendar(), node('button', { text: 'Apply',
        onClick: () => { log.push('Apply'); state.applied = state.draft.slice(-2); state.open = false; state.page = 1; } }))] : []),
      node('div', { 'data-slot': 'table-root' }, span('Results:'), span(`${found.length + extra} results`),
        node('table', { 'aria-label': 'Data table' },
          node('thead', {}, node('tr', {}, ...['Job Type', 'Call Date', 'Call start', 'Duration↕', 'Pay↕'].map(text => node('th', { text })))),
          node('tbody', {}, ...found.slice((state.page - 1) * size, state.page * size).map(row => node('tr', {}, ...row.map(text => node('td', { text })))))),
        ...(pages > 1 ? [node('div', { 'data-slot': 'pagination' }, arrow('Previous page', state.page === 1, -1),
          node('button', { 'aria-current': 'page', text: String(state.page) }), arrow('Next page', state.page === pages, 1))] : [])),
      node('button', { text: 'Go online', onClick: () => log.push('Go online') }));
  }
  const document = { querySelectorAll: selector => body().querySelectorAll(selector),
    addEventListener: (kind, fn) => { listeners[kind] = fn; }, removeEventListener: kind => { delete listeners[kind]; } };
  let clock = Date.parse('2026-12-21T18:00:00Z');
  const run = async (from, to, { onPause } = {}) => (await fetcher()).collectV2Range({ document, location: { pathname: '/portal' }, from, to,
    now: () => clock, pause: async ms => { clock += ms; onPause?.(); } });
  return { run, state, log, listeners, document };
}
const call = (date, start = '9:00 AM', minutes = 5) => ['Interpretation', date, start, `${minutes} min`, '$0.60'];
async function inHonduras(work) {
  const previous = process.env.TZ;
  process.env.TZ = 'America/Tegucigalpa';
  try { return await work(); } finally { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; }
}
const ROWS = [call('12/10/2026'), call('12/09/2026', '6:39 PM'), call('12/05/2026'), call('12/03/2026'), call('12/02/2026', '1:00 PM', 0),
  ['Translation', '12/01/2026', '9:00 AM', '5 min', '$0.60'], call('11/29/2026'), call('11/28/2026')];

test('V2 Traer: elige el rango en el calendario, recorre las páginas y repone las fechas', () => inHonduras(async () => {
  const p = portal({ rows: ROWS });
  const result = await p.run('11/29/2026', '12/09/2026');
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(result.records.map(record => record.callDate), ['12/09/2026', '12/05/2026', '12/03/2026', '11/29/2026']);
  assert.deepEqual([result.total, result.invalid, result.shown], [6, 0, ['11/29/2026', '12/09/2026']]);
  assert.deepEqual(result.records[0], { customerId: 'V2', callDate: '12/09/2026', callStart: '6:39 PM', durationMin: 5, billable: 'Yes', dropped: 'No', pay: '$0.60' });
  assert.deepEqual(p.log.filter(item => item.includes('/')).slice(0, 2), ['11/29/2026', '12/09/2026']);
  assert.equal(p.log.filter(item => item === 'Next page').length, 2);
  assert.deepEqual(p.state.applied, ['12/02/2026', '12/20/2026'], 'quedan las fechas que había');
  assert.equal(p.state.open, false);
  assert.ok(!p.log.includes('Go online'));
}));

test('V2 Traer: con las fechas ya puestas no abre el calendario', () => inHonduras(async () => {
  const p = portal({ rows: ROWS });
  const result = await p.run('12/02/2026', '12/20/2026');
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.records.length, 4);
  assert.ok(!p.log.includes('calendario'));
}));

test('V2 Traer: si las filas no cuadran con «N results» no se importa nada', () => inHonduras(async () => {
  assert.deepEqual(await portal({ rows: ROWS, extra: 1 }).run('11/29/2026', '12/09/2026'), { ok: false, reason: 'scan-failed' });
}));

test('V2 Traer: una fecha que el calendario no deja elegir no importa nada', () => inHonduras(async () => {
  const p = portal({ rows: ROWS, disabled: ['11/29/2026'] });
  assert.deepEqual(await p.run('11/29/2026', '12/09/2026'), { ok: false, reason: 'dates-not-applied' });
  assert.equal(p.state.open, false);
  assert.deepEqual(p.state.applied, ['12/02/2026', '12/20/2026']);
}));

test('V2 Traer: si la persona toca el portal se cancela y no se le mueve nada', () => inHonduras(async () => {
  const p = portal({ rows: ROWS });
  const onPause = () => { if (p.log.includes('Apply')) p.listeners.pointerdown?.({ isTrusted: true }); };
  assert.deepEqual(await p.run('11/29/2026', '12/09/2026', { onPause }), { ok: false, reason: 'user-interrupted' });
  assert.equal(p.log.filter(item => item === 'Apply').length, 1);
}));

test('V2 Traer: con horario de verano pide un día central de más y filtra por tu fecha', () => inHonduras(async () => {
  const rows = [call('07/02/2026', '9:00 AM'), call('07/02/2026', '12:30 AM'), call('07/01/2026', '10:00 AM'), call('07/01/2026', '12:30 AM')];
  const result = await portal({ rows }).run('07/01/2026', '07/01/2026');
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(result.shown, ['07/01/2026', '07/02/2026']);
  assert.deepEqual(result.records.map(record => `${record.callDate} ${record.callStart}`), ['07/01/2026 11:30 PM', '07/01/2026 9:00 AM']);
}));

test('V2 Traer: mientras corre, la lectura automática no manda filas', async () => {
  const { createV2Observer } = await import('../extension/propio-bridge/v2-portal-observer.js');
  const today = new Date(Date.now() - 2 * 86400000);
  const date = `${two(today.getMonth() + 1)}/${two(today.getDate())}/${today.getFullYear()}`;
  const p = portal({ applied: [date, date], rows: [call(date, '12:00 PM')] });
  const sent = [];
  let clock = 1000;
  const observer = createV2Observer({ document: p.document, location: { pathname: '/portal' }, documentId: 'v2-document-abcdef', now: () => clock,
    send: async packet => { sent.push(packet.kind); return { ok: true, historyEnabled: true }; } });
  const running = observer.collect({ from: date, to: date });
  assert.deepEqual(await observer.collect({ from: date, to: date }), { ok: false, reason: 'portal-busy' });
  for (let i = 0; i < 6; i++) { clock += 1000; await observer.sample(); }
  assert.ok(!sent.includes('portal-history'));
  assert.equal((await running).ok, true);
  for (let i = 0; i < 3; i++) { clock += 1000; await observer.sample(); }
  assert.ok(sent.includes('portal-history'), 'al terminar vuelve a leer');
});
