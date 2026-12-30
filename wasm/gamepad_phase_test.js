'use strict';
// Compare observable button changes with the next frame-only read. The API
// can advance independently of rAF even if both have the same nominal rate.
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const prelude = fs.readFileSync('wasm/fixtures/gamepad-snapshot-prelude.js', 'utf8');

function exercise(hz, offset, active) {
  const frames = 600, period = 1000 / 60;
  const events = [];
  let seed = 503;
  for (let t = 501; active && t < frames * period - 200;) {
    events.push(t);
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    t += 60 + 40 * seed / 4294967296;
  }
  let seen = 0, pending = null, frame = false, reads = 0, extra = 0;
  const published = [], atFrame = [];
  const digital = (snapshotPtr >> 2) + 2 + 7 + 8 + 17;
  context.document = {hidden: false};
  context.setTimeout = (fn, ms) => {
    assert(!pending);
    pending = {fn, due: now + Math.max(1, ms)};
    return 1;
  };
  context.clearTimeout = () => { pending = null; };
  context.navigator.getGamepads = () => {
    reads++;
    if (!frame) extra++;
    const sample = (Math.floor(now * hz / 1000 - offset + 1e-9) + offset) * 1000 / hz;
    while (seen < events.length && events[seen] <= sample) seen++;
    if (frame && seen > atFrame.length) atFrame.push(now);
    // Identify the pad once, then simulate a browser with no timestamp updates.
    pad.timestamp = reads === 1 ? 1 : 0;
    pad.buttons[0].pressed = Boolean(seen % 2);
    pad.buttons[0].value = seen % 2;
    return pads;
  };
  context.Module._notifyGamepadSnapshot = () => {
    published.push({seen, button: heap32[digital], at: now});
  };
  context.startGamepadSnapshot(false);
  for (let i = 0; i < frames; i++) {
    frame = true;
    now = i * period;
    rafCallback(now);
    frame = false;
    while (pending && pending.due < (i + 1) * period) {
      const task = pending;
      pending = null;
      now = task.due;
      task.fn();
    }
  }
  assert.equal(reads - extra, frames);
  assert(extra > 0, 'exercise intermediate reads even with no input');
  assert.equal(published.length, events.length + 1, 'only initial state and real changes wake the worker');
  assert.equal(atFrame.length, events.length);
  let early = 0;
  events.forEach((event, i) => {
    const update = published[i + 1];
    assert.equal(update.seen, i + 1, 'no dropped or duplicated transitions');
    assert.equal(update.button, (i + 1) % 2);
    assert(update.at >= event && update.at <= atFrame[i], 'never later than the next frame');
    if (update.at < atFrame[i]) early++;
  });
  context.stopGamepadSnapshot();
  assert(!pending && !rafCallback);
  return early;
}

for (const [hz, offset, active] of [[60, 0, false], [60, 0, true], [60, .25, true],
  [60, .5, true], [60, .75, true], [120, 0, true], [250, 0, true]]) {
  const early = vm.runInNewContext(prelude + '\n(' + exercise + ')(hz, offset, active);',
    {require, hz, offset, active});
  if (!active || (hz === 60 && !offset)) assert.equal(early, 0, 'no gain with frame-locked data');
  else assert(early > 0, 'intermediate reads should pick up fresh data');
}
console.log('gamepad_phase_test: frame-locked, shifted, faster and idle inputs PASS');
