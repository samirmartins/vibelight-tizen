'use strict';
// A cover larger than the biggest box any Library layout shows it in is drawn once at that size, so drawing it
// (when it enters the screen) decodes 2-3x fewer pixels. Boxes: Split card 20% of the viewport wide, Grid card up to
// 16% of it (max 330 px) tall, Carousel 276 px square. The big cover keeps the original; a smaller cover is untouched.
const assert = require('assert');
const {fixture} = require('./fixtures/console-library.cjs');

function withThumbnails(f, sizes, viewport = 1920, options = {}) {
  const made = [], revoked = [], drawn = [], pendingBlobs = [];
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
    toBlob(done, type) {
      const finish = () => done(options.noBlob ? null : {type, size: options.blobSize || 100});
      if (options.delayBlob) pendingBlobs.push(finish); else Promise.resolve().then(finish);
    }
  };
  return {made, revoked, drawn, pendingBlobs};
}
const img = (f, id) => f.card(id).querySelector('img').src;

(async () => {
  const warm = fixture(1, () => 'data:image/png;base64,YWJj');
  const blobs = withThumbnails(warm, () => [128,180]);
  await warm.open(); warm.suspend();
  let encoded = 0;
  warm.c.btoa = () => { encoded++; return 'YWJj'; };
  await warm.open(); await warm.flush();
  assert.equal(encoded,0,'warm PNG cache avoids base64 reconstruction');
  assert.equal(blobs.made.length,1);
  assert.equal(blobs.made[0].blob.size,3);
  assert.equal(img(warm,1),blobs.made[0].url);
  warm.suspend();
  assert.deepEqual(blobs.revoked,[blobs.made[0].url]);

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

  const restored = fixture(3);
  restored.c.document.documentElement = f.c.document.documentElement;
  await restored.open();
  restored.c.ConsoleLibrary.flushHeroArt();
  const original = restored.node('libraryHeroArt').src;
  restored.node('libraryFavorites').click();
  restored.node('libraryAll').click();
  await restored.flush();
  assert(original && restored.node('libraryHeroArt').src === original, 'restore the full cover from a warm cache');
  restored.suspend();
  assert(!restored.node('libraryHeroArt').src, 'release the large image before streaming');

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
  // A large library initially loads only the viewport and adjacent row; scrolling automatically loads the new cards.
  const scrolling = fixture(100);
  const st = withThumbnails(scrolling, () => [600, 900], 1920, {blobSize: 4 * 1024 * 1024});
  let top = 0, measured = 0;
  scrolling.c.innerHeight = 800;
  const grid = scrolling.node('game-grid');
  grid.getBoundingClientRect = () => ({left: 0, top: 0, right: 1920, bottom: 800, width: 1920, height: 800});
  const make = scrolling.c.document.createElement;
  scrolling.c.document.createElement = tag => {
    const card = make(tag);
    if (tag === 'button') card.getBoundingClientRect = () => {
      measured++;
      const index = Number(card.dataset.appId) - 1, y = Math.floor(index / 4) * 400 - top;
      return {left: (index % 4) * 400, top: y, right: (index % 4) * 400 + 400, bottom: y + 400, width: 400, height: 400};
    };
    return card;
  };
  const listeners = {};
  scrolling.c.document.addEventListener = (kind, fn) => { listeners[kind] = fn; };
  const stepTimers = async () => {
    for (const [id, timer] of [...scrolling.timers]) {
      if (timer.ms <= 100) { scrolling.timers.delete(id); timer.fn(); }
    }
    await scrolling.flush();
  };
  await scrolling.open(); await scrolling.flush();
  assert.deepStrictEqual(scrolling.calls.slice(0, 2).map(c => c.appId), [1, 2], 'selected and visible art first');
  assert(!scrolling.calls.some(c => c.appId > 16), 'far offscreen art is not fetched');
  assert(st.made.filter(m => !st.revoked.includes(m.url)).reduce((n, m) => n + m.blob.size, 0) <= 32 * 1024 * 1024,
    'retained thumbnail blobs never exceed 32 MiB');
  measured = 0;
  top = 8000; listeners.scroll(); await stepTimers();
  assert(measured < 40, "scroll only measures the viewport, buffer and binary search probes");
  assert(scrolling.calls.some(c => c.appId === 81), 'scrolling alone loads the new viewport');
  scrolling.c.ConsoleLibrary.select(81); await stepTimers();
  assert(scrolling.calls.some(c => c.appId === 81), 'newly selected and scrolled art loads without manual refresh');
  assert(/^blob:thumb-/.test(img(scrolling, 81)), 'selected cover becomes visible at the same resolution');
  assert(st.made.filter(m => !st.revoked.includes(m.url)).reduce((n, m) => n + m.blob.size, 0) <= 32 * 1024 * 1024,
    'budget holds after navigation');
  assert(![...grid.children].some(card => st.revoked.includes(card.querySelector('img').src)), 'no card points at revoked URL');
  top = 0; scrolling.c.ConsoleLibrary.select(1); listeners.scroll(); await stepTimers();
  assert(/^blob:thumb-/.test(img(scrolling, 1)) || /^data:image/.test(img(scrolling, 1)), 'return automatically restores evicted cover');
  scrolling.suspend();
  assert.strictEqual(st.made.filter(m => !st.revoked.includes(m.url)).length, 0, 'all object URLs released for gameplay');
  assert.strictEqual(scrolling.timers.size, 0, 'no cover timer while streaming');

  // Full HD and 4K use the same pre-existing size rule, not a reduced-quality budget workaround.
  const fourK = fixture(1), tk = withThumbnails(fourK, () => [1200, 1800], 3840);
  await fourK.open(); await fourK.flush();
  assert.deepStrictEqual(tk.drawn.map(d => d.canvas), [[768, 1152]]);
  fourK.suspend();

  // Pending image encodes may finish after a stream starts; they must not create object URLs then.
  const late = fixture(3), tl = withThumbnails(late, () => [600, 900], 1920, {delayBlob: true});
  await late.open(); await late.flush();
  assert(tl.pendingBlobs.length > 0);
  late.suspend(); tl.pendingBlobs.forEach(finish => finish()); await late.flush();
  assert.strictEqual(tl.made.length, 0, 'late thumbnail encode after suspend is discarded');
  assert.strictEqual(late.timers.size, 0);

  console.log('library_cover_thumbnail_test: covers drawn once at their biggest box, big cover keeps the original, thumbnails released, small/failed covers untouched PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
