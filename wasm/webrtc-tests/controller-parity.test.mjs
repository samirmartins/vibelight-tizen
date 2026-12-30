import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {loadTv} from './helpers/tv-env.mjs';
import * as source from '../platform/webrtc/src/controller-mapping.mjs';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const scripts = [...html.matchAll(/src="(platform\/(?:gamepad|controller-(?:identity|rules|mapping|tuning|profiles))\.js)"/g)]
  .map(match => match[1]);
function tv(withPublisher) {
  const events = {}, pads = [];
  const {context} = loadTv({
    scripts: scripts.filter(file => withPublisher || file !== 'platform/gamepad.js'),
    globals: {
      navigator: {getGamepads: () => pads},
      addEventListener(name, fn) { (events[name] ??= []).push(fn); },
      document: {hidden: true, addEventListener() {}, getElementById: () => null}
    }
  });
  return {context, connect(pad) {
    if (pads[0]) {
      const old = pads.pop();
      for (const fn of events.gamepaddisconnected) fn({gamepad: old});
      assert.equal(context.ControllerIdentity.familyAt(0), 'unknown');
    }
    pads.push(pad);
    for (const fn of events.gamepadconnected) fn({gamepad: pad});
  }};
}

test('the publisher, menu fallback and both WebRTC builds agree when a slot is reused', () => {
  const native = tv(true), fallback = tv(false);
  const names = ['unknown', 'xbox', 'playstation', 'nintendo'];
  for (const [id, type] of [
    ['Xbox (Vendor: 0x054C Product: 1234)', 2], ['054c-0ce6-Generic', 2],
    ['HID\\VID_057E&PID_2009', 3], ['Pro Controller (Vendor: 045e Product: 0b13)', 1],
    ['Joy-Con (R)', 3], ['045E:0b13', 1], ['Sony Xbox Switch', 2], ['XInput Pro Controller', 1],
    ['Generic 054c control', 0], ['Product: 054c Vendor: 1234', 0], ['Vendor: 054c0', 0],
    ['DualSense', 2], ['', 0], ['Nintendo Switch Pro Controller', 3]
  ]) {
    const pad = {index: 0, id, connected: true};
    assert.equal(native.context._gpControllerType(pad), type, id);
    for (const app of [native, fallback]) {
      app.connect(pad);
      assert.equal(app.context.ControllerIdentity.familyAt(0), names[type], id);
      assert.equal(app.context.ControllerIdentity.detect(id), names[type], id);
    }
    for (const engine of [source, native.context.VibeLightWebRtc.ControllerMapping]) {
      assert.equal(engine.controllerFamily(pad), type ? names[type] : null, id);
    }
  }
});

test('all three layouts agree on permutations, trigger pairs and reserved Guide', () => {
  const {context} = tv(false), mapping = context.ControllerMapping;
  for (const engine of [source, context.VibeLightWebRtc.ControllerMapping]) {
    for (const family of ['xbox', 'playstation', 'nintendo']) {
      const a = mapping.defaults(), b = engine.mappingDefaults();
      for (let from = 0; from <= 16; from++) for (let to = 0; to <= 16; to++) {
        const allowed = from !== 16 && to !== 16 && [6, 7].includes(from) === [6, 7].includes(to);
        assert.equal(mapping.assign(a, family, from, to), allowed);
        assert.equal(engine.assignMapping(b, from, to, family), allowed);
        assert.deepEqual(Array.from(a.profiles[family].map), Array.from(b.profiles[family].map));
        assert.equal(a.profiles[family].map[16], 16);
      }
      assert(mapping.valid(a) && engine.validMapping(a));
      for (const corrupt of [
        map => map.pop(), map => map.push(17), map => { map[1] = 0; },
        map => { map[2] = 1.5; }, map => { map[0] = 17; },
        map => { [map[0], map[6]] = [6, 0]; }, map => { [map[0], map[16]] = [16, 0]; }
      ]) {
        const bad = mapping.defaults();
        corrupt(bad.profiles[family].map);
        assert.equal(mapping.valid(bad), false);
        assert.equal(engine.validMapping(bad), false);
      }
    }
  }
});

test('a missing button in any family prevents saving the entire layout', () => {
  const {context} = tv(false), mapping = context.ControllerMapping;
  const engines = [source, context.VibeLightWebRtc.ControllerMapping];
  const before = new Map(context.localStorage.map);
  for (const family of source.families) for (let i = 0; i < 17; i++) {
    const bad = mapping.defaults();
    delete bad.profiles[family].map[i];
    assert.equal(mapping.valid(bad), false);
    assert.equal(context.ControllerProfiles.save(bad, context.ControllerTuning.get()), false);
    for (const engine of engines) {
      assert.equal(engine.validMapping(bad), false, family + ' missing button ' + i);
      const web = new engine.ControllerMapping(context.localStorage);
      assert.throws(() => web.save(bad), /Mapping/);
    }
  }
  assert.deepEqual(context.localStorage.map, before);
});

test('editing or resetting a malformed layout never changes a profile', () => {
  const {context} = tv(false), mapping = context.ControllerMapping;
  for (const engine of [source, context.VibeLightWebRtc.ControllerMapping]) {
    const web = new engine.ControllerMapping(context.localStorage);
    for (const corrupt of [
      value => { value.profiles.xbox.map[1] = 0; },
      value => { delete value.profiles.xbox.map[1]; },
      value => { delete value.profiles.xbox.map; },
      value => { delete value.profiles.nintendo; },
      value => { value.profiles = Object.create(value.profiles); },
      value => { value.profiles.xbox = Object.create(value.profiles.xbox); },
      value => { value.profiles.playstation.map[8] = 6; },
      value => { value.version = 1; }
    ]) {
      const bad = mapping.defaults();
      corrupt(bad);
      const before = structuredClone(bad);
      assert.equal(mapping.valid(bad), false);
      assert.equal(engine.validMapping(bad), false);
      assert.equal(mapping.assign(bad, 'xbox', 0, 1), false);
      assert.equal(mapping.reset(bad, 'xbox'), false);
      assert.equal(engine.assignMapping(bad, 0, 1, 'xbox'), false);
      assert.equal(web.reset(bad, 'xbox'), false);
      assert.deepEqual(structuredClone(bad), before);
    }
    const valid = mapping.defaults();
    assert.equal(mapping.assign(valid, 'constructor', 0, 1), false);
    assert.equal(mapping.reset(valid, 'constructor'), false);
    assert.equal(engine.assignMapping(valid, 0, 1, 'constructor'), false);
    assert.equal(web.reset(valid, 'constructor'), false);
  }
});
