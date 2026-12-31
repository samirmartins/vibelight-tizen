'use strict';
// Exercise the production ScriptProcessor on a virtual clock. Each decoded
// packet arrives as a unit, independently of the browser callback boundary.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const scheduler = vm.compileFunction(fs.readFileSync('wasm/platform/audio.js', 'utf8') +
  '\nreturn {configureAudioScheduler, publishPipelinePosition};', ['window', 'Module']);

async function stream(rate, packetMs, phase, jitterMs, seconds) {
  const capacity = 65536, channels = 2, sourceRate = 48000;
  const memory = new SharedArrayBuffer(128 + capacity * channels * 2);
  const control = new Int32Array(memory, 0, 18);
  const packet = packetMs * sourceRate / 1000;
  control[2] = 7;
  control[6] = control[13] = 2 * packet;
  control[14] = sourceRate / 10;
  new Int16Array(memory, 128).fill(8192);
  let node;
  const ctx = {
    sampleRate: rate, state: 'running', destination: {maxChannelCount: channels},
    createScriptProcessor(size) {
      node = {bufferSize: size, connect() {}, disconnect() {}};
      return node;
    }
  };
  const audio = scheduler({_mlAudioCtx: ctx}, {
    HEAP32: new Int32Array(memory), HEAP16: new Int16Array(memory)
  });
  audio.configureAudioScheduler(100, 0, 128, capacity, channels, sourceRate, 7);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(control[3], 2);
  assert.equal(node.bufferSize, 1024);
  const startingTarget = control[6];
  const data = [new Float32Array(node.bufferSize), new Float32Array(node.bufferSize)];
  const outputBuffer = {length: node.bufferSize, sampleRate: rate,
    numberOfChannels: channels, getChannelData: ch => data[ch]};
  let nextReport = 0, first = -1, silentBlocks = 0;
  const period = node.bufferSize * 1000 / rate;
  for (let i = 0; i * period < seconds * 1000; ++i) {
    const now = (i + phase) * period;
    let last = Math.floor(now / packetMs + 1e-8);
    if (last % 2 && now + 1e-8 < last * packetMs + jitterMs) --last;
    control[1] = (last + 1) * packet;
    assert(control[1] - control[0] <= capacity);
    if (now >= nextReport) {
      audio.publishPipelinePosition(nextReport);
      nextReport += 100;
    }
    node.onaudioprocess({outputBuffer});
    if (first < 0 && data[0][0]) first = now;
    if (first >= 0 && data.some(ch => ch[0] !== 0.25 || ch[ch.length - 1] !== 0.25)) ++silentBlocks;
  }
  assert(first >= 0 && first <= 2 * period + packetMs + jitterMs, 'bounded prefill');
  assert(control[0] > (seconds - 1) * sourceRate, 'playback advances');
  if (seconds > 60) assert.equal(control[6], startingTarget, 'stable playback retains the fallback floor');
  return {underruns: control[4], silentBlocks};
}

(async () => {
  const failures = [];
  for (const rate of [44100, 48000]) for (const jitter of [0, 2]) {
    for (let i = 0; i < 24; ++i) {
      const result = await stream(rate, 10, i / 24, jitter, 10);
      if (result.underruns || result.silentBlocks) failures.push({rate, jitter, i, ...result});
    }
  }
  assert.equal(failures.length, 0, failures.length + '/96 interrupted, first ' + JSON.stringify(failures[0]));
  for (const rate of [44100, 48000, 96000]) for (const packet of [5, 10]) {
    assert.deepEqual(await stream(rate, packet, 0, 2, 65), {underruns: 0, silentBlocks: 0});
  }
  console.log('audio_fallback_test: 96 stereo schedules and stable playback with 5/10 ms packets OK');
})().catch(error => { console.error(error); process.exitCode = 1; });
