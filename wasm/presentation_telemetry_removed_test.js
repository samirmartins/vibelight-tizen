'use strict';
// The first presentation observer and the overlay's audio line had no caller since v4.0.7: the overlay and the
// diagnosis measure presentation themselves in diagnostics.js. Their code, the unguarded stop calls at the end of a
// stream and when the app is hidden, and the unused 'overlay' audio consumer are gone; nothing may bring them back.
const assert = require('assert'), fs = require('fs'), path = require('path'), vm = require('vm');

const REMOVED = ['startVideoPresentationObserver', 'stopVideoPresentationObserver', 'getDisplayTelemetryCompact',
  'getDisplayTelemetryLines', 'getAudioTelemetryLine', '_getPresentedFrameDrops', '_recordPresentationInterval',
  '_resetPresentationStats', '_presentationVideo', '_presentationRequest', '_presentationSupported',
  '_presentationGeneration', '_presentationLastTime', '_presentationLastFrame', '_presentationIntervals',
  '_presentationIntervalCount', '_presentationIntervalIndex'];
const isTestFile = file => /(?:^|\/)(?:fixtures\/|[^/]*_test\.[a-z]+$)/.test(file);
const walk = directory => fs.readdirSync(directory, {withFileTypes: true}).flatMap(entry => {
  const full = path.join(directory, entry.name);
  return entry.isDirectory() ? (full === 'wasm/static' ? [] : walk(full)) : [full];
});
const appFiles = walk('wasm').filter(file => /\.(?:js|html|cpp|hpp|h|c)$/.test(file) && !isTestFile(file));
assert(appFiles.includes('wasm/platform/display.js') && appFiles.includes('wasm/index.html'));
for (const file of appFiles) {
  const text = fs.readFileSync(file, 'utf8');
  for (const name of REMOVED) assert(!text.includes(name), name + ' must not exist in ' + file);
  assert(!/setAudioTelemetryEnabled\(\s*['"]overlay['"]/.test(text), "the 'overlay' audio consumer must not exist in " + file);
}

// What stays: the refresh estimator, and the measurement the overlay and the diagnosis really use.
const display = {console: {log() {}}, Date, Math, isFinite}; display.window = display;
vm.createContext(display); vm.runInContext(fs.readFileSync('wasm/platform/display.js', 'utf8'), display);
for (const kept of ['startDisplayRefreshEstimator', 'stopDisplayRefreshEstimator', 'getDisplayRefreshRateX100', 'setDisplayStreamReference'])
  assert.strictEqual(typeof display[kept], 'function', kept + ' stays');
for (const gone of REMOVED.filter(name => !name.startsWith('_presentation')))
  assert.strictEqual(typeof display[gone], 'undefined', gone + ' is gone from display.js');
assert(fs.readFileSync('wasm/platform/diagnostics.js', 'utf8').includes('requestVideoFrameCallback'), 'the overlay and diagnosis keep their own presentation measurement');

// Audio keeps one telemetry consumer, the diagnosis, and ignores any other name.
const audio = {console: {log() {}}, Atomics, Math, isFinite, Date, performance: {now: () => 0}}; audio.window = audio;
vm.createContext(audio); vm.runInContext(fs.readFileSync('wasm/platform/audio.js', 'utf8'), audio);
assert.strictEqual(typeof audio.getAudioTelemetryLine, 'undefined');
audio.setAudioTelemetryEnabled('overlay', true);
assert.strictEqual(audio._audTelemetryMask, 0, "an 'overlay' consumer no longer exists");
audio.setAudioTelemetryEnabled('diagnostics', true);
assert.strictEqual(audio._audTelemetryMask, 1);
audio.setAudioTelemetryEnabled('diagnostics', false);
assert.strictEqual(audio._audTelemetryMask, 0);
console.log('presentation_telemetry_removed_test: unused presentation observer, overlay audio line and their stop calls stay removed; diagnosis consumer and measurement stay PASS');
