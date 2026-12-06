import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { extensionAvailabilityModel, extensionBoxModel } from '../js/extension-box.js';

const state = passive => ({ ok: true, paired: true, mode: 'auto', preparation: { devicePassive: passive, resume: {}, spacing: {} } });

test('cuadro de la extension: el modelo sabe si esta PC esta en "Solo registro"', () => {
  assert.equal(extensionAvailabilityModel(state(true)).passive, true);
  assert.equal(extensionAvailabilityModel(state(false)).passive, false);
  assert.equal(extensionAvailabilityModel({ ok: true, paired: true, mode: 'auto', preparation: {} }).passive, false);
});

test('cuadro de la extension: el interruptor "Solo registro en esta PC" manda device-passive al worker', () => {
  const src = readFileSync(new URL('../js/extension-box.js', import.meta.url), 'utf8');
  assert.match(src, /toggleRow\('extBoxPassive', 'Solo registro en esta PC'/);
  assert.match(src, /passiveRow\.input\.addEventListener\('change', \(\) => act\(\{ kind: 'device-passive', enabled: passiveRow\.input\.checked \}\)\)/);
  assert.match(src, /connSec\.body\.append\(connHealth, passiveRow\.row\)/);
});

test('cuadro de la extension: el interruptor de iniciar el turno al entrar a Propio manda shift-on-entry y solo sale con el registro encendido', () => {
  const src = readFileSync(new URL('../js/extension-box.js', import.meta.url), 'utf8');
  assert.equal(extensionBoxModel({ paired: true, mode: 'auto' }).shiftOnEntry, true);
  assert.equal(extensionBoxModel({ paired: true, mode: 'auto', shiftOnEntry: false }).shiftOnEntry, false);
  assert.match(src, /toggleRow\('extBoxShift', 'Iniciar el turno al entrar a Propio'/);
  assert.match(src, /shiftRow\.row\.hidden = !m\.auto/);
  assert.match(src, /shiftRow\.input\.addEventListener\('change', \(\) => act\(\{ kind: 'shift-on-entry', enabled: shiftRow\.input\.checked \}\)\)/);
});

test('cuadro de la extension: el interruptor de terminar el turno al cerrar sesion en Propio manda shift-on-exit y va tras el de iniciar', () => {
  const src = readFileSync(new URL('../js/extension-box.js', import.meta.url), 'utf8');
  assert.equal(extensionBoxModel({ paired: true, mode: 'auto' }).shiftOnExit, true);
  assert.equal(extensionBoxModel({ paired: true, mode: 'auto', shiftOnExit: false }).shiftOnExit, false);
  assert.equal(extensionBoxModel(null).shiftOnExit, true);
  assert.match(src, /toggleRow\('extBoxShiftEnd', 'Terminar el turno al cerrar sesión en Propio'/);
  assert.match(src, /shiftEndRow\.row\.hidden = !m\.auto/);
  assert.match(src, /shiftEndRow\.input\.addEventListener\('change', \(\) => act\(\{ kind: 'shift-on-exit', enabled: shiftEndRow\.input\.checked \}\)\)/);
  assert.match(src, /rec, shiftRow\.row, shiftEndRow\.row, celebrateRow\.row/);
});

test('cuadro de la extension: las notas de permisos y modo todo cerrado viven en su propio expandible', () => {
  const src = readFileSync(new URL('../js/extension-box.js', import.meta.url), 'utf8');
  assert.match(src, /section\('extBoxDiagnostic', 'Permisos y modo todo cerrado', 'extBoxDiagOpen'\)/);
  assert.match(src, /diagSec\.body\.append\(spacingNote, availNote, leaseNote, closedNote, workerNote, workerLeaseNote, workerDataNote, workerPlanNote, workerBtns\)/);
  assert.doesNotMatch(src, /availBody\.append\([^)]*(availNote|leaseNote|closedNote|workerBtns)/);
  assert.match(src, /connSec\.wrap, diagSec\.wrap, histSec\.wrap/);
});
