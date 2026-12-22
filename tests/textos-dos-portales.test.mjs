import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// El V1 dice «Start Calls» y el V2 «Go online»: lo que se lee no puede depender del botón de uno.
const files = ['js/automation-ui.js', 'js/extension-box.js', 'extension/propio-bridge/acw-pill.js',
  'extension/propio-bridge/bridge-worker.js', 'app.html', 'locales/es.json', 'locales/en.json'];

test('los textos sirven para los dos portales y no nombran el botón del V1', () => {
  for (const file of files) {
    const shown = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').split('\n')
      .filter(line => !/^\s*(\/\/|\*)/.test(line)).join('\n');
    assert.doesNotMatch(shown, /(Start|Stop) ?Calls/, file);
  }
});
