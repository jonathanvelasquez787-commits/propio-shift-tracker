import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {payReceiptAction} from '../js/pay-receipts.js';

const read = path => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('the official calendar image downloads only when its popup opens and always opens unzoomed', t => {
  const image = read('app.html').match(/<img id="officialCalendarImg"[^>]*>/)[0];
  assert.doesNotMatch(image, /\ssrc=/);
  const file = image.match(/data-src="\/([^"]+)"/)[1];
  assert.ok(fs.statSync(new URL(`../${file}`, import.meta.url)).size > 0);

  const attributes = { 'data-src': `/${file}` }, classes = new Set(), opened = [];
  let downloads = 0;
  const elements = {
    officialCalendarImg: { getAttribute: name => attributes[name] ?? null, setAttribute: (name, value) => { if (name === 'src') downloads++; attributes[name] = value; } },
    officialCalendarView: {
      classList: { toggle: (name, on) => on ? classes.add(name) : classes.delete(name), contains: name => classes.has(name) },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 500 }), scrollWidth: 880, scrollHeight: 1100, clientWidth: 400, clientHeight: 500,
    },
    officialCalendarZoomBtn: { setAttribute: (name, value) => { attributes[name] = value; } },
  };
  const prior = globalThis.document;
  globalThis.document = { getElementById: id => elements[id] };
  t.after(() => { if (prior === undefined) delete globalThis.document; else globalThis.document = prior; });
  const open = () => payReceiptAction({ openModal: id => opened.push(id) }, 'official');

  open();
  elements.officialCalendarZoomBtn.onclick({ detail: 1, clientX: 200, clientY: 250 });
  assert.equal(classes.has('is-zoomed'), true);
  assert.equal(attributes['aria-pressed'], 'true');
  assert.equal(elements.officialCalendarView.scrollLeft, 240);
  assert.equal(elements.officialCalendarView.scrollTop, 300);
  open();

  assert.equal(downloads, 1);
  assert.equal(attributes.src, `/${file}`);
  assert.deepEqual(opened, ['officialCalendarModal', 'officialCalendarModal']);
  assert.equal(classes.has('is-zoomed'), false);
  assert.equal(attributes['aria-pressed'], 'false');
});

test('the official calendar button sits in pay dates and its image ships with the web and the extension', () => {
  assert.match(read('js/pay-receipts.js'), /<button type="button" class="pd-official-btn" data-official-calendar>/);
  assert.match(read('js/app-main.js'), /closest\('\[data-official-calendar\]'\)\) usePayReceipts\('official'\)/);
  assert.match(read('scripts/build.mjs'), /path\.join\(out, 'img'\)/);
  assert.match(read('scripts/build-extension.mjs'), /path\.join\(out, 'img'\)/);
});
