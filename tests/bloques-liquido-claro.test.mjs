import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../css/app-core.css', import.meta.url), 'utf8');

test('bloques: el liquido se nota en modo claro y el oscuro no cambia', () => {
  for (const tema of [':root:not(.theme-dark)', 'html.theme-light']) {
    assert.ok(css.includes(`${tema} .sblk-item { --liquid-alpha: .15; }`), tema);
  }
  assert.match(css, /--liquid-alpha: \.07;\n\s*\/\* Riel/);
});
