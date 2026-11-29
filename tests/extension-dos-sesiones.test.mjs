import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('dos sesiones: el cuadro explica por que Google pide la cuenta, solo cuando se puede conectar', () => {
  const box = fs.readFileSync(new URL('../js/extension-box.js', import.meta.url), 'utf8');
  assert.match(box, /extBoxWorkerWhy/);
  assert.match(box, /ext-box-why/);
  assert.match(box, /workerStep\.hidden = !ws\.canConnect/);
  assert.match(box, /workerStep\.append\(workerWhy, workerLogin\)/);
  assert.match(box, /conn\.append\(workerStep\)/);
});

test('dos sesiones: la pantalla de entrada tiene un solo inicio de sesion', () => {
  const boot = fs.readFileSync(new URL('../js/boot.js', import.meta.url), 'utf8');
  assert.doesNotMatch(boot, /worker-login-offer|login-steps|bootLoginSteps/);
  assert.equal((boot.match(/await signInWithGoogleInExtension\(\)/g) || []).length, 1);
});
