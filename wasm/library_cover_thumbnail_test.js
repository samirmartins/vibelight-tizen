'use strict';
// A cover larger than the biggest box any Library layout shows it in is drawn once at that size, so drawing it
// (when it enters the screen) decodes 2-3x fewer pixels. Boxes: Split card 20% of the viewport wide, Grid card up to
// 16% of it (max 330 px) tall, Carousel 276 px square. The big cover keeps the original; a smaller cover is untouched.
const assert = require('assert');
const {fixture} = require('./fixtures/console-library.cjs');

function withThumbnails(f, sizes, viewport = 1920, options = {}) {
  const made = [], revoked = [], drawn = [];
  let serial = 0;
  f.c.innerWidth = viewport;
  f.c.Image = function() {
    const image = this;
    Object.defineProperty(image, 'src', {set(value) {
      image._src = value;
      const size = sizes(value);
      Promise.resolve().then(() => {
        if (!size) { if (image.onerror) image.onerror(); return; }
        image.naturalWidth = size[0]; image.naturalHeight = size[1]; if (image.onload) image.onload();
      });
    }, get() { return image._src; }});
  };
  f.c.URL = {createObjectURL(blob) { const url = 'blob:thumb-' + (++serial); made.push({url, blob}); return url; },
    revokeObjectURL(url) { revoked.push(url); }};
  const create = f.c.document.createElement;
  f.c.document.createElement = tag => tag !== 'canvas' ? create(tag) : {
    width: 0, height: 0,
    getContext() { const canvas = this; return {drawImage(image, x, y, w, h) { drawn.push({src: image._src, w, h, canvas: [canvas.width, canvas.height]}); }}; },
    toBlob(done, type) { Promise.resolve().then(() => done(options.noBlob ? null : {type})); }
  };
  return {made, revoked, drawn};
}
const img = (f, id) => f.card(id).querySelector('img').src;

(async () => {
  // 1080p: a 600x900 cover becomes 384x576 (Split's 20% width bound); the card shows the thumbnail.
  const f = fixture(3), t = withThumbnails(f, () => [600, 900]);
  await f.open(); await f.flush();
  assert.deepStrictEqual(t.drawn.map(d => d.canvas), [[384, 576], [384, 576], [384, 576]], 'each cover is drawn once at its biggest box');
  assert.deepStrictEqual([1, 2, 3].map(id => img(f, id)), ['blob:thumb-1', 'blob:thumb-2', 'blob:thumb-3']);
  assert(t.made.every(m => m.blob.type === 'image/png'), 'lossless thumbnail');

  // The big cover shows the original, not the thumbnail.
  f.c.document.documentElement = {getAttribute: name => name === 'data-library-layout' ? 'dashboard-tiles' : null};
  f.c.ConsoleLibrary.flushHeroArt();
  assert(/^data:image\/png;base64,fixture-1-/.test(f.node('libraryHeroArt').src), 'big cover uses the full-size original');

  // A renewed cover replaces the thumbnail and releases the old one; leaving the Library for a game releases them all.
  f.revision(); f.c.ConsoleLibrary.invalidateCovers(f.host); await f.open(); await f.flush();
  assert.deepStrictEqual(t.revoked.slice(0, 3).sort(), ['blob:thumb-1', 'blob:thumb-2', 'blob:thumb-3'], 'replaced thumbnails are released');
  const shown = [1, 2, 3].map(id => img(f, id));
  f.suspend();
  for (const url of shown) assert(t.revoked.includes(url), 'released when the grid is emptied for a stream: ' + url);

  // 720p viewport: the Carousel's 276 px square is the biggest box.
  const small = fixture(1), ts = withThumbnails(small, () => [600, 900], 1280);
  await small.open(); await small.flush();
  assert.deepStrictEqual(ts.drawn.map(d => d.canvas), [[276, 414]]);

  // A landscape cover keeps the Grid height bound (16% of 1920 = 307.2, rounded up to 308 px).
  const wide = fixture(1), tw = withThumbnails(wide, () => [1280, 720]);
  await wide.open(); await wide.flush();
  assert.deepStrictEqual(tw.drawn.map(d => d.canvas), [[548, 308]]);

  // Covers already smaller than every box, unreadable covers and failed encodes show the original.
  for (const [label, sizes, options] of [['small', () => [128, 180], {}], ['unreadable', () => null, {}], ['no blob', () => [600, 900], {noBlob: true}]]) {
    const g = fixture(1), tg = withThumbnails(g, sizes, 1920, options);
    await g.open(); await g.flush();
    assert(/^data:image\/png;base64,fixture-1-/.test(img(g, 1)), label + ': original shown');
    assert.strictEqual(tg.made.length, 0, label + ': no thumbnail kept');
  }
  console.log('library_cover_thumbnail_test: covers drawn once at their biggest box, big cover keeps the original, thumbnails released, small/failed covers untouched PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
