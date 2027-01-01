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

async function checkStartup(limitMs, depthMs, keepMs, delayed = false) {
  const {control, pcm, render, data} = await start(48000, 10, limitMs);
  if (delayed) {
    for (const depth of [0, control[6] + 1]) {
      control[1] = depth;
      render();
      assert.equal(control[11], 0);
      assert.equal(control[0], 0);
      assert.equal(control[9], 0);
      assert(data.every(ch => ch.every(v => v === 0)));
    }
  }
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

async function checkStableRecovery(rate, packetMs, limitMs) {
  const {control, render, node} = await start(rate, packetMs, limitMs);
  const floor = control[6], maximum = control[14];
  const blocks = seconds => Math.ceil(rate * seconds / node.bufferSize);
  function play(count) {
    for (let i = 0; i < count; ++i) {
      control[1] = control[0] + control[6] + 2;
      render();
    }
  }
  control[6] = maximum;
  play(blocks(60) - 1);
  assert.equal(control[6], maximum, 'wait a full minute after activation');
  play(1);
  assert.equal(control[6], maximum - 120);
  play(blocks(30) - 1);
  assert.equal(control[6], maximum - 120, 'keep the 2.5 ms step');
  play(1);
  assert.equal(control[6], maximum - 240, 'recover 5 ms after 90 stable seconds');
  assert.equal(control[4], 0);
  for (let i = 0; i < 10 && control[11]; ++i) render();
  assert.equal(control[4], 1);
  assert.equal(control[6], maximum, 'restore 5 ms on starvation');
  play(blocks(60) - 1);
  assert.equal(control[6], maximum, 'starvation restarts the full grace period');
  play(1);
  assert.equal(control[6], maximum - 120);
  control[15] = control[1];
  ++control[12];
  render();
  assert.equal(control[16], control[12]);
  play(blocks(60) - 1);
  assert.equal(control[6], maximum - 120, 'producer reset restarts the full grace period');
  play(1 + blocks(30) * Math.ceil((maximum - floor) / 120));
  assert.equal(control[6], floor, 'stop at the rate-specific fallback floor');
  assert.equal(control[4], 1, 'no additional starvation');
}

async function checkBufferedGaps() {
  // After reaching the ceiling, the queue masks a 40 ms interruption every
  // 90 seconds. Successful callbacks alone do not imply steady delivery.
  const {control, render, audio, node, packet} = await start(48000, 10);
  control[6] = control[14];
  const period = node.bufferSize / 48;
  let nextReport = 0;
  for (let i = 0; i * period < 930000; ++i) {
    const now = i * period;
    const gap = Math.floor(now / 90000) * 90000;
    const arrival = gap && now < gap + 40 ? gap - 0.01 : now;
    let last = Math.floor(arrival / 10 + 1e-7);
    if (last % 2 && arrival < last * 10 + 2) --last;
    control[1] = (last + 1) * packet;
    if (now >= nextReport) {
      audio.publishPipelinePosition(now);
      nextReport += 100;
    }
    render();
  }
  assert.equal(control[4], 0, 'periodic short gaps must not drain the adaptive reserve');
  assert(control[6] < control[14], 'still recover between gaps');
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
  await checkBufferedGaps();
  await checkStableRecovery(48000, 10, 100);
  await checkStableRecovery(44100, 5, 50);
  await checkStartup(100, 300, 40);
  await checkStartup(100, 300, 40, true);
  await checkStartup(100, 100, 100, true);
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
  console.log('audio_fallback_test: handoff, startup, recovery, 288 gap schedules and 96 jitter schedules OK');
})().catch(error => { console.error(error); process.exitCode = 1; });
