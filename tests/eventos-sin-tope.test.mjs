import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { parse } from 'acorn';

function functions(file, names) {
  const source = fs.readFileSync(new URL(file, import.meta.url), 'utf8');
  const declarations = parse(source, { ecmaVersion: 'latest', sourceType: 'module' }).body
    .map(node => node.declaration || node).filter(node => node.type === 'FunctionDeclaration');
  return names.map(name => {
    const node = declarations.find(node => node.id.name === name);
    assert.ok(node, name);
    return source.slice(node.start, node.end);
  }).join('\n');
}

function harness() {
  const h = vm.createContext({ Date, Math, state: { events: [], shiftStartedAt: null }, currentShiftAccountingDayKey: () => '12/17/2026' });
  vm.runInContext(functions('../js/app-main.js', ['makeLocalId', 'setEvent']), h);
  return h;
}

test('setEvent ya no borra turnos y pausas viejos: pasados 500 eventos se conservan todos', () => {
  const h = harness();
  for (let index = 0; index < 1200; index++) {
    h.setEvent(index % 2 ? 'break' : 'shift', index % 2 ? 'Break iniciado' : 'Turno iniciado', '', 'manual', new Date(2026, 0, 1 + (index % 300), 8).toISOString());
  }
  assert.equal(h.state.events.length, 1200);
});

test('el evento más nuevo queda al frente y el más viejo sigue al final', () => {
  const h = harness();
  const first = h.setEvent('shift', 'Turno iniciado', '', 'manual', '2026-01-02T14:00:00.000Z');
  for (let index = 0; index < 600; index++) h.setEvent('break', 'Break iniciado', '', 'manual', '2026-06-01T14:00:00.000Z');
  const last = h.setEvent('shift', 'Turno terminado', '', 'manual', '2026-12-17T20:00:00.000Z');
  assert.equal(h.state.events.length, 602);
  assert.equal(h.state.events[0].id, last.id);
  assert.equal(h.state.events.at(-1).id, first.id);
});
