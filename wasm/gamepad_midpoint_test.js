'use strict';
// Drive the actual WASM publisher with independent animation and timer clocks.
const fs = require('fs'), vm = require('vm');
const prelude = fs.readFileSync('wasm/fixtures/gamepad-snapshot-prelude.js', 'utf8');
for (const hz of [24, 30, 50, 60, 90, 120]) {
  vm.runInNewContext(prelude + '\n(' + scenario + ')();', {require, console, hz});
}
// Timer floors on older browsers must reduce the rate, not repeatedly miss deadlines.
for (const minimum of [1, 4, 8, 16]) {
  vm.runInNewContext(prelude + '\n(' + clamped + ')();', {require, console, minimum});
}
function clamped() {
  const period = 1000 / 60;
  let count = 0;
  context.navigator.getGamepads = () => { count++; return pads; };
  const run = () => {
    count = 0;
    for (let frame = 0; frame < 180; frame++) {
      const next = now + period;
      const before = count;
      rafCallback(now);
      assert.equal(count, before + 1);
      while (pending && pending.due < next) {
        const task = pending;
        pending = null;
        now = task.due;
        task.fn();
      }
      assert(count <= before + 5);
      now = next;
    }
    return count / 3;
  };
  let pending, serial = 0, floor = minimum;
  context.document = {hidden: false};
  context.setTimeout = (fn, delay) => {
    assert(!pending);
    pending = {fn, due: now + Math.max(floor, delay)};
    return ++serial;
  };
  context.clearTimeout = () => { pending = null; };
  context.startGamepadSnapshot(false);
  const rate = run();
  assert(rate >= ({1: 290, 4: 220, 8: 105, 16: 60})[minimum], 'timer floor ' + minimum + ' ms: ' + rate + ' Hz');
  if (minimum === 16) assert.equal(rate, 60);
  floor = 1;
  run();
  assert(run() > 270, 'restore the full rate after the timer recovers');
  context.stopGamepadSnapshot();
  assert(!pending);
}
function scenario() {
  let reads = 0, serial = 0, frame = 0;
  const period = 1000 / hz;
  const timers = new Map();
  context.document = {hidden: false};
  context.navigator.getGamepads = () => { reads++; return pads; };
  context.setTimeout = (fn, delay) => {
    timers.set(++serial, {fn, delay});
    return serial;
  };
  context.clearTimeout = id => timers.delete(id);
  function tick(interval = period, lag = 0) {
    frame += interval;
    now = frame + lag;
    const before = reads;
    rafCallback(frame);
    assert.equal(reads, before + 1, 'always sample on the original frame');
  }
  function pending() {
    assert.equal(timers.size, 1, 'one pending timer at ' + hz + ' Hz');
    const [id, task] = timers.entries().next().value;
    assert(task.delay >= 1, 'never queue a zero-delay catch-up read');
    return {id, task};
  }
  function fire(slot, lag = 0) {
    const {id, task} = pending();
    timers.delete(id);
    const due = frame + period * slot / 5;
    assert(Math.abs(now + task.delay - due) <= 0.51, 'follow each fifth of the measured frame');
    now = due + lag;
    task.fn();
  }
  function finishFrame(first = 1) {
    const before = reads;
    for (let slot = first; slot <= 4; slot++) fire(slot);
    assert.equal(reads - before, 5 - first);
    assert.equal(timers.size, 0, 'at most four extra reads per frame');
  }
  function settle() {
    // Allow one rate probe after a deliberately missed deadline.
    frame += 1000;
    for (let i = 0; i < 12; i++) {
      tick();
      if (timers.size) return;
    }
    assert.fail('missing timer after stable frames at ' + hz + ' Hz');
  }

  // Use a real saved PlayStation swap, including for a tap entirely between frames.
  context.localStorage = {getItem: () => null, setItem() {}};
  require('./fixtures/controller-profiles.cjs')(context);
  const mapping = context.ControllerMapping, config = mapping.get();
  mapping.assign(config, 'playstation', 0, 1);
  assert(context.ControllerProfiles.save(config, context.ControllerTuning.get()));
  mapping.prepareSession();
  context.startGamepadSnapshot(false);
  tick();
  assert.equal(timers.size, 0);
  settle();
  const digital = (snapshotPtr >> 2) + 2 + 7 + 8 + 17;
  const originalArray = context.Int32Array;
  context.Int32Array = function() { assert.fail('reuse mapped snapshot buffers during polling'); };
  pad.buttons[0].pressed = true;
  fire(1);
  assert.equal(heap32[digital], 0);
  assert.equal(heap32[digital + 1], 1);
  assert.equal(notifications, 2);
  pad.buttons[0].pressed = false;
  fire(2);
  assert.equal(heap32[digital + 1], 0);
  finishFrame(3);
  tick();
  finishFrame();
  assert.equal(notifications, 3, 'identical data never wakes the worker');
  context.Int32Array = originalArray;

  tick();
  const beforeLate = reads;
  fire(1, period * 0.7);
  assert.equal(timers.size, 0);
  assert.equal(reads, beforeLate, 'skip a callback close to the next frame');
  tick();
  assert.equal(timers.size, 0, 'back off after late delivery');
  settle();
  tick();
  assert.equal(timers.size, 0, 'next frame supersedes an unserved timer');
  for (let i = 0; i < 10; i++) {
    tick(i % 2 ? period : period * 2);
    assert.equal(timers.size, 0, 'no extra work during irregular frames');
  }
  settle();
  fire(1);
  fire(2, period * 0.15);
  assert.equal(timers.size, 0, 'late subframe timers cancel all remaining reads');
  settle();
  finishFrame();
  tick(period, period * 0.6);
  assert.equal(timers.size, 0, 'skip when the frame itself ran late');
  settle();
  context.document.hidden = true;
  const beforeHidden = reads;
  fire(1);
  assert.equal(timers.size, 0);
  assert.equal(reads, beforeHidden);
  context.document.hidden = false;
  settle();
  pads = [];
  fire(1);
  assert.equal(timers.size, 0, 'disconnect cancels the remaining reads');
  for (let i = 0; i < 10; i++) tick();
  assert.equal(timers.size, 0, 'no extra work without a controller');
  pads = [null, pad];
  settle();
  fire(1);
  fire(2);
  const stale = pending().task.fn;
  context.stopGamepadSnapshot();
  assert.equal(timers.size, 0);
  assert.equal(rumbleCalls.pop().type, 'reset', 'stopping the first stream resets the actuator');
  context.startGamepadSnapshot(true);
  settle();
  const beforeStale = reads;
  stale();
  assert.equal(reads, beforeStale, 'stopped session cannot publish into a new one');
  Atomics.store(heap32, rumblePtr >> 2, 0x12345678);
  finishFrame();
  assert.equal(rumbleCalls.length, 0);
  tick();
  const rumble = [...timers.values()].filter(task => task.delay === 0);
  assert.equal(rumble.length, 1, 'only the original animation frame schedules rumble');
  timers.clear();
  rumble[0].fn();
  assert.equal(rumbleCalls.length, 1);
  context.stopGamepadSnapshot();

  // Older environments must retain the frame read without the timer path.
  for (const missing of ['setTimeout', 'clearTimeout', 'performance']) {
    const saved = context[missing];
    context[missing] = undefined;
    context.startGamepadSnapshot(false);
    for (let i = 0; i < 12; i++) tick();
    assert.equal(timers.size, 0, 'frame-only fallback without ' + missing);
    context.stopGamepadSnapshot();
    context[missing] = saved;
  }
}
console.log('gamepad_midpoint_test: adaptive input, lifecycle, mapping and rumble PASS');
