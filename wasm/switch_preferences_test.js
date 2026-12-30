'use strict';
const assert = require('assert');
const load = require('./fixtures/index-app.cjs');

// Independent contract for the storage keys and Material controls used by existing TVs.
const switches = {
  ipAddressFieldMode: true, sortAppsList: false, optimizeGames: true,
  rumbleFeedback: true, mouseEmulation: false, playHostAudio: false,
  hdrMode: false, fullRange: false, gameMode: false,
  framePacingExperimental: true, disableWarnings: false
};
const restored = load.restoreDefaults();
const ids = key => key === 'framePacingExperimental' ? 'framePacing' : key;
assert.deepStrictEqual(Object.keys(restored.stored).sort(), [...Object.keys(switches),
  'resolution', 'frameRate', 'bitrate', 'audioConfig', 'audioJitterMs', 'audioJitterDefaultRevision', 'videoCodec'].sort());

for (const [key, defaultOn] of Object.entries(switches)) {
  const id = ids(key), button = '#' + id + 'Btn', input = '#' + id + 'Switch';
  assert.strictEqual(restored.stored[key], defaultOn, key);
  assert.strictEqual(restored.switches[button], defaultOn, button);
  for (const value of [undefined, null, false, true, restored.stored[key]]) {
    assert.strictEqual(load.loadPreference(key, button, value), value ?? defaultOn, key + ' ' + value);
  }
  const writes = [], timers = [];
  const {app, handlers} = load.attachListeners({
    platformVer: '8.0', storeData: (name, value) => writes.push([name, value]),
    setTimeout(fn, delay) { assert.strictEqual(delay, 100); timers.push(fn); },
    snackbarLogLong() {}
  });
  const click = handlers[input + ' click'];
  assert.strictEqual(typeof click, 'function', input);
  let checked;
  app.$ = selector => ({
    data() { return {'#selectCodec': 'HEVC', '#hevc': 'HEVC', '#h264': 'H264', '#av1': 'AV1'}[selector]; },
    parent() { assert.strictEqual(selector, input); return this; },
    hasClass(name) { assert.strictEqual(name, 'is-checked'); return checked; }
  });
  for (const next of [false, true]) {
    checked = !next;
    click();
    assert.strictEqual(writes.length, 0, 'wait for Material to update the switch');
    checked = next;
    while (timers.length) timers.shift()();
    assert.deepStrictEqual(writes.splice(0), [[key, next]], input);
    assert.strictEqual(load.loadPreference(key, button, next), next, 'reopen ' + key);
  }
  if (key === 'hdrMode') {
    const warnings = [], query = app.$;
    app.snackbarLog = text => warnings.push(text);
    for (const codec of ['H264', 'AV1', 'unknown']) {
      checked = true;
      app.$ = selector => {
        const element = query(selector);
        if (selector === '#selectCodec') element.data = () => codec;
        element.removeClass = name => { assert.strictEqual(name, 'is-checked'); checked = false; };
        return element;
      };
      click();
      while (timers.length) timers.shift()();
      assert.deepStrictEqual(writes.splice(0), [[key, codec === 'AV1']]);
    }
    assert.deepStrictEqual(warnings, ['H.264 codec does not support the HDR profile.',
      'Selected codec does not support the HDR profile.']);
  }
}

// Missing, malformed and failed reads are not equivalent to explicit choices.
for (const result of [{status:'missing'}, {status:'ok', value:{}}, {status:'error', code:'read'}]) {
  const writes = [], states = {}, chain = load.chain();
  const app = load({
    $: () => chain, storeData: key => writes.push(key),
    getData(key, done) { if (Object.hasOwn(switches, key)) done(result); },
    document: {getElementById: () => chain, querySelector: id => ({MaterialSwitch: {
      on() { states[id] = true; }, off() { states[id] = false; }
    }})}
  });
  app.loadUserDataCb();
  assert.deepStrictEqual(states, restored.switches);
  assert.deepStrictEqual(writes, []);
}
assert.strictEqual(load.loadPreference('framePacingExperimental', '#framePacingBtn', 'true'), false);
assert.strictEqual(load.loadPreference('ipAddressFieldMode', '#ipAddressFieldModeBtn', 0), true);
assert.strictEqual(load.loadPreference('rumbleFeedback', '#rumbleFeedbackBtn', 0), false);
assert.strictEqual(load.loadPreference('mouseEmulation', '#mouseEmulationBtn', 1), true);
console.log('switch_preferences_test: 11 switches, defaults, writes, reload and failed reads PASS');
