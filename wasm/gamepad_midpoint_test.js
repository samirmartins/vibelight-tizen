'use strict';
// Drive the actual WASM publisher with independent animation and timer clocks.
const fs = require('fs'), vm = require('vm');
const prelude = fs.readFileSync('wasm/fixtures/gamepad-snapshot-prelude.js', 'utf8');
for (const hz of [30, 50, 60, 120]) {
  vm.runInNewContext(prelude + '\n(' + scenario + ')();', {require, console, hz});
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
    assert.equal(timers.size, 1, 'one extra read on steady frames at ' + hz + ' Hz');
    const [id, task] = timers.entries().next().value;
    assert(Math.abs(task.delay - period / 2) < 1, 'midpoint follows refresh rate');
    return {id, task};
  }
  function fire(fraction = 0.5) {
    const {id, task} = pending();
    timers.delete(id);
    now = frame + period * fraction;
    task.fn();
    assert.equal(timers.size, 0, 'no repeated or catch-up polling');
  }
  function settle() {
    for (let i = 0; i < 12; i++) {
      tick();
      if (timers.size) return;
    }
    assert.fail('missing midpoint after stable frames at ' + hz + ' Hz');
  }

  // Use a real saved PlayStation swap, including for a tap entirely between frames.
  context.localStorage = {getItem: () => null, setItem() {}};
  vm.runInContext(fs.readFileSync('wasm/platform/controller-mapping.js', 'utf8'), context);
  const mapping = context.ControllerMapping, config = mapping.get();
  mapping.assign(config, 'playstation', 0, 1);
  assert(mapping.save(config));
  mapping.prepareSession();
  context.startGamepadSnapshot(false);
  tick();
  assert.equal(timers.size, 0);
  settle();
  const digital = (snapshotPtr >> 2) + 2 + 7 + 8 + 17;
  const originalArray = context.Int32Array;
  context.Int32Array = function() { assert.fail('reuse mapped snapshot buffers during polling'); };
  pad.buttons[0].pressed = true;
  fire();
  assert.equal(heap32[digital], 0);
  assert.equal(heap32[digital + 1], 1);
  assert.equal(notifications, 2);
  pad.buttons[0].pressed = false;
  tick();
  assert.equal(heap32[digital + 1], 0);
  fire();
  assert.equal(notifications, 3, 'identical data never wakes the worker');
  context.Int32Array = originalArray;

  tick();
  const beforeLate = reads;
  fire(0.9);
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
  fire();
  tick(period, period * 0.6);
  assert.equal(timers.size, 0, 'skip when the frame itself ran late');
  settle();
  context.document.hidden = true;
  const beforeHidden = reads;
  fire();
  assert.equal(reads, beforeHidden);
  context.document.hidden = false;
  pads = [];
  for (let i = 0; i < 10; i++) tick();
  assert.equal(timers.size, 0, 'no extra work without a controller');
  pads = [null, pad];
  settle();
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
  fire();
  assert.equal(rumbleCalls.length, 0);
  tick();
  const rumble = [...timers.values()].filter(task => task.delay === 0);
  assert.equal(rumble.length, 1, 'only the original animation frame schedules rumble');
  rumble[0].fn();
  assert.equal(rumbleCalls.length, 1);
  context.stopGamepadSnapshot();
}
console.log('gamepad_midpoint_test: adaptive input, lifecycle, mapping and rumble PASS');
