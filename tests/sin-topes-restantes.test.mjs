import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { preserveCallRecords } from '../js/call-records.js';
import { importBackupFile } from '../js/backup-recovery.js';

test('una llamada conserva todas las versiones oficiales anteriores, sin tope de 12', () => {
  let call = { id: 'c1', source: 'live', startISO: '2026-10-21T14:00:00.000Z', endISO: '2026-10-21T14:07:00.000Z', durationMin: 7, pay: '0.84', customerId: 'Propio' };
  for (let i = 1; i <= 40; i++) {
    const incoming = { ...call, source: 'import', endISO: new Date(Date.parse('2026-10-21T14:07:00.000Z') + i * 60000).toISOString(), durationMin: 7 + i, pay: String(0.84 + i / 100) };
    call = preserveCallRecords(incoming, call, `2026-10-22T00:${String(i).padStart(2, '0')}:00.000Z`);
  }
  assert.equal(call.records.changes.length, 39);
});

test('el historial de versiones se acorta solo si la llamada pasaría del límite de 64 KiB de la nube', () => {
  const prior = { startISO: '2026-10-21T14:00:00.000Z', endISO: '2026-10-21T14:07:00.000Z', durationMin: 7, pay: '0.84', customerId: 'Propio' };
  const changes = Array.from({ length: 2000 }, (_, i) => ({ startISO: prior.startISO, endISO: prior.endISO, durationMin: i, pay: 1, customerId: '1', receivedAt: `v${i}` }));
  const previous = { id: 'c2', source: 'import', ...prior, records: { propio: { ...prior, pay: 0.84 }, changes } };
  const next = preserveCallRecords({ ...previous, durationMin: 9, endISO: '2026-10-21T14:09:00.000Z' }, previous, 'ahora');
  assert.ok(JSON.stringify(next).length <= 65536);
  assert.ok(next.records.changes.length > 100 && next.records.changes.length < 2001);
  assert.equal(next.records.changes.at(-1).durationMin, 7);
});

test('Importar JSON no rechaza un archivo por su tamaño', () => {
  let read = 0, toasts = [];
  const previous = globalThis.FileReader;
  globalThis.FileReader = class { readAsText() { read++; } };
  try {
    const owner = { state: {}, settings: {}, calls: [] };
    const context = { translateText: x => x, toast: m => toasts.push(m), data: () => owner, account: () => 'a', validFinanceSettings: () => true };
    importBackupFile(context, { size: 64 * 1024 * 1024 }, 8 * 1024 * 1024);
  } catch (error) {
    assert.fail('no debía fallar por el tamaño: ' + error.message);
  } finally { globalThis.FileReader = previous; }
  assert.equal(toasts.some(m => /excede el tama/.test(m)), false);
  assert.equal(read, 1);
});

test('el CSV de Mochi y el JSON ya no traen topes de tamaño de archivo', () => {
  assert.doesNotMatch(readFileSync(new URL('../js/mochi-import.js', import.meta.url), 'utf8'), /MAX_FILE_BYTES/);
  assert.doesNotMatch(readFileSync(new URL('../js/app-main.js', import.meta.url), 'utf8'), /MAX_IMPORT_JSON_BYTES/);
});
