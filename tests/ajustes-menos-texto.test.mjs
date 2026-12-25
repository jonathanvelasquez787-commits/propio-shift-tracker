import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const html = read('app.html');

test('ajustes menos texto: el sonido de los seis avisos queda a la vista, en la fila', () => {
  for (const id of ['shiftAlarm', 'breakStartAlarm', 'breakEndAlarm', 'callEndedAlarm', 'callPastedAlarm', 'callManualAlarm']) {
    const select = html.indexOf(`<select id="${id}SoundInput"`);
    const row = html.lastIndexOf('notif-sound', select);
    assert.ok(row > 0 && select - row < 300, `${id}: sonido en la fila`);
    assert.ok(row > html.lastIndexOf('</details>', select), `${id}: fuera de ✎`);
  }
});

test('ajustes menos texto: elegir sonido propio abre ✎ para subirlo', () => {
  assert.match(read('js/app-main.js'), /e\.target\.value === 'custom'\) e\.target\.closest\('\.notif-row'\)\.querySelector\('details'\)\.open = true/);
});

test('ajustes menos texto: las copias recuperables no se repiten y Ver muestra las acciones', () => {
  assert.doesNotMatch(html, /settingsRecoveryCopies/);
  assert.doesNotMatch(read('js/boot.js'), /injectRecoveryCopies|recoveryCopySelect/);
  assert.match(read('js/backup-recovery.js'), /copy\.counts\?\.events \?\? snapshotCounts\(copy\.snapshot\)\[1\]/);
});

test('ajustes menos texto: guardado en cuatro líneas y la ayuda plegada', () => {
  const sync = html.slice(html.indexOf('id="accountSyncDetails"'), html.indexOf('/setPanelGeneral'));
  assert.equal(sync.match(/class="sync-line"/g)?.length, 4);
  assert.match(sync, /<details class="set-fold"><summary>¿Cómo funciona\?/);
  assert.doesNotMatch(html, /Instalar la app no crea otro respaldo|Cómo se aplican tarifa y moneda/);
});
