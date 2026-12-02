import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const worker = readFileSync('extension/propio-bridge/bridge-worker.js', 'utf8');

test('el trabajador manda el tipo y la hora de cada senal pendiente, sin mas datos', () => {
  assert.match(worker, /queueItems: state\.queue\.slice\(0, 50\)\.map\(item => \(\{ type: item\.event\.type, at: item\.event\.at \}\)\)/);
});
