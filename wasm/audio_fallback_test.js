'use strict';
// Exercise the production ScriptProcessor on a virtual clock. Each decoded
// packet arrives as a unit, independently of the browser callback boundary.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const scheduler = vm.compileFunction(fs.readFileSync('wasm/platform/audio.js', 'utf8') +
  '\nreturn {configureAudioScheduler, publishPipelinePosition};', ['window', 'Module', 'AudioWorkletNode']);

async function start(rate, packetMs, limitMs = 100, Worklet) {
  const capacity = 65536, channels = 2, sourceRate = 48000;
  const memory = new SharedArrayBuffer(128 + capacity * channels * 2);
  const control = new Int32Array(memory, 0, 18);
  const packet = packetMs * sourceRate / 1000;
  control[2] = 7;
  control[6] = control[13] = 2 * packet;
  control[14] = limitMs * sourceRate / 1000;
  const pcm = new Int16Array(memory, 128).fill(8192);
  let node;
  const ctx = {
    sampleRate: rate, state: 'running', destination: {maxChannelCount: channels},
    createScriptProcessor(size, inputs, outputs) {
      assert.equal(inputs, 0);
      assert.equal(outputs, channels);
      node = {
        bufferSize: size, connect() {}, disconnect() {},
        // ScriptProcessorNode fixes channelCount to its input count at creation.
        get channelCount() { return inputs; },
        set channelCount(value) {
          if (value !== inputs) throw new DOMException('Fixed input count', 'NotSupportedError');
        }
      };
      return node;
    }
  };
  if (Worklet) ctx.audioWorklet = {addModule: async () => {}};
  const audio = scheduler({_mlAudioCtx: ctx}, {
    HEAP32: new Int32Array(memory), HEAP16: new Int16Array(memory)
  }, Worklet);
  audio.configureAudioScheduler(limitMs, 0, 128, capacity, channels, sourceRate, 7);
  await new Promise(resolve => setImmediate(resolve));
  const data = Array.from({length: channels}, () => new Float32Array(1024));
  const event = {outputBuffer: {length: data[0].length, sampleRate: rate,
    numberOfChannels: channels, getChannelData: ch => data[ch]}};
  return {control, audio, node, capacity, packet, sourceRate, data, pcm,
    render: () => node.onaudioprocess(event)};
}

async function checkPacketGaps(rate, packetMs, limitMs, phase) {
  const {control, packet, node, render, data} = await start(rate, packetMs, limitMs);
  const period = node.bufferSize * 1000 / rate;
  for (let i = 0; i * period < 6000; ++i) {
    const now = (i + phase) * period;
    const gap = [1190, 2230, 3470, 4710].find(t => now >= t && now < t + 80);
    const last = Math.floor((gap ? gap - 0.01 : now) / packetMs + 1e-7);
    control[1] = (last + 1) * packet;
    render();
    assert(control[0] <= control[1], rate + ' Hz read past the producer at ' + now + ' ms');
    assert.equal(control[9], control[0], 'count only available source frames');
    if (!control[11]) assert(data.every(ch => ch[ch.length - 1] === 0), 'silence on starvation');
  }
  assert(control[4] > 0 && control[11], 'playback resumes after packet gaps');
}

async function checkHandoff(rate, adaptiveTarget, expected) {
  let active;
  class Worklet {
    constructor() { active = this; this.port = {postMessage() {}}; }
    connect() {}
    disconnect() {}
  }
  const {control, render, capacity, pcm, data, audio} = await start(rate, 10, 50, Worklet);
  assert.equal(control[3], 1);
  assert.equal(control[6], 960, 'worklet starts with its original two packets');
  control[6] = adaptiveTarget;
  control[0] = -4096;
  control[1] = control[0] + 14400;
  control[9] = 48000;
  control[11] = 1;
  audio.publishPipelinePosition(1000);
  control[10] = 2500;
  pcm.fill(-8192, (capacity - 4096) * 2);
  active.onprocessorerror();
  assert.equal(control[3], 2, 'fallback starts after a worklet error with fixed input channels');
  assert.equal(control[6], expected);
  assert.equal(control[13], 960, 'native initial target is immutable');
  assert.equal(control[14], 2400, 'selected ceiling is immutable');
  assert.equal(control[17], 0, 'handoff released the consumer gate');
  render();
  const skipped = control[0] + 4096 - (control[9] - 48000);
  assert(skipped > 0 && 14400 - skipped >= expected + 2, 'retain the adaptive prefill across wrap');
  assert(data.every(ch => ch.every(v => v === 0.25)), 'no stale audio after handoff');
  assert.equal(control[4], 0);
  audio.publishPipelinePosition(1200);
  assert.equal(control[10], 0, 'recalibrate the servo after skipping old audio');
}

async function checkStartup(limitMs, depthMs, keepMs) {
  const {control, pcm, render, data} = await start(48000, 10, limitMs);
  const skipped = (depthMs - keepMs) * 48;
  pcm.fill(-8192, 0, skipped * 2);
  control[1] = depthMs * 48;
  render();
  assert.equal(control[0] - control[9], skipped, 'never count skipped frames as rendered');
  assert(data.every(ch => ch.every(v => v === 0.25)), 'start on fresh PCM');
  control[1] = control[0] + 14400;
  render();
  assert.equal(control[0] - control[9], skipped, 'no trimming in steady playback');
  for (let i = 0; i < 20 && control[11]; ++i) render();
  assert.equal(control[4], 1);
  control[1] = control[0] + 14400;
  render();
  assert.equal(control[0] - control[9], skipped, 'no repeated trimming after a dropout');
}

async function stream(rate, packetMs, phase, jitterMs, seconds) {
  const {control, audio, node, capacity, packet, sourceRate, data, render} = await start(rate, packetMs);
  assert.equal(control[3], 2);
  assert.equal(node.bufferSize, 1024);
  const startingTarget = control[6];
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
    render();
    if (first < 0 && data[0][0]) first = now;
    if (first >= 0 && data.some(ch => ch[0] !== 0.25 || ch[ch.length - 1] !== 0.25)) ++silentBlocks;
  }
  assert(first >= 0 && first <= 2 * period + packetMs + jitterMs, 'bounded prefill');
  assert(control[0] > (seconds - 1) * sourceRate, 'playback advances');
  if (seconds > 60) assert.equal(control[6], startingTarget, 'stable playback retains the fallback floor');
  return {underruns: control[4], silentBlocks};
}

(async () => {
  await checkStartup(100, 300, 40);
  await checkStartup(100, 100, 100);
  await checkStartup(500, 300, 300);
  for (const rate of [16000, 22050, 24000, 32000, 44100, 48000]) {
    for (const ms of [5, 10]) for (const limit of [50, 100]) {
      for (let i = 0; i < 12; ++i) await checkPacketGaps(rate, ms, limit, i / 12);
    }
  }
  await checkHandoff(48000, 960, 1504);  // One 1024-frame block plus 480 source frames.
  await checkHandoff(48000, 1920, 1920); // Preserve a higher adaptive target.
  await checkHandoff(22050, 960, 2400);  // Even a long callback respects the ceiling.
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
  console.log('audio_fallback_test: worklet handoff, target limits, 96 schedules and stable 5/10 ms playback OK');
})().catch(error => { console.error(error); process.exitCode = 1; });
