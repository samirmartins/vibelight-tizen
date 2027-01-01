'use strict';

// Drive the production renderer in output frames, independently of wall time.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const capacity = 65536, sourceRate = 48000, packet = 480;
const worklet = vm.compileFunction(fs.readFileSync('wasm/platform/audio-worklet.js', 'utf8'),
  ['AudioWorkletProcessor', 'registerProcessor', 'sampleRate']);
const scheduler = vm.compileFunction(fs.readFileSync('wasm/platform/audio.js', 'utf8') +
  '\nreturn configureAudioScheduler;', ['window', 'Module', 'AudioWorkletNode']);

async function start(backend, rate, channels, limitMs) {
  const memory = new SharedArrayBuffer(128 + capacity * channels * 2);
  const c = new Int32Array(memory, 0, 18);
  c[0] = c[9] = -4096; // Cross the unsigned cursor boundary during warmup.
  c[2] = 7;
  c[6] = c[13] = 2 * packet;
  c[14] = limitMs * sourceRate / 1000;
  const pcm = new Int16Array(memory, 128);
  for (let i = 0; i < pcm.length; ++i) pcm[i] = (1 + i % channels) * 1024;
  const size = backend === 'Worklet' ? 128 : 1024;
  const out = Array.from({length: channels}, () => new Float32Array(size));
  let node;
  if (backend === 'ScriptProcessor') {
    const ctx = {sampleRate: rate, state: 'running', destination: {maxChannelCount: channels},
      createScriptProcessor(blockSize) {
        assert.equal(blockSize, size);
        node = {bufferSize: size, connect() {}};
        return node;
      }};
    const configure = scheduler({_mlAudioCtx: ctx},
      {HEAP32: new Int32Array(memory), HEAP16: new Int16Array(memory)});
    configure(limitMs, 0, 128, capacity, channels, sourceRate, 7);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(c[3], 2);
    const event = {outputBuffer: {length: size, sampleRate: rate,
      numberOfChannels: channels, getChannelData: ch => out[ch]}};
    return {c, size, out, render: () => node.onaudioprocess(event)};
  }
  worklet(class { constructor() { this.port = {}; } }, (_, Processor) => {
    node = new Processor();
  }, rate);
  c[3] = 1;
  node.port.onmessage({data: {type: 'init', memory, controlPtr: 0, pcmPtr: 128,
    capacityFrames: capacity, channels, sourceRate, generation: 7}});
  return {c, size, out, pcm, render: () => node.process([], [out])};
}

async function delayedStart(rate, channels, limitMs, depthMs, keepMs, targetMs = 20) {
  const {c, size, pcm, out, render} = await start('Worklet', rate, channels, limitMs);
  const read = c[0], consumed = c[9], skip = Math.round((depthMs - keepMs) * 48);
  const skipped = () => ((c[0] - read) - (c[9] - consumed)) >>> 0;
  c[6] = targetMs * 48;
  // Empty and partial pulls must not spend the one startup decision.
  for (const depth of [0, c[6] + 1]) {
    c[1] = read + depth;
    render();
    assert.equal(c[0], read);
    assert.equal(c[9], consumed);
    assert.equal(c[11], 0);
    assert(out.every(ch => ch.every(s => s === 0)));
  }
  // Mark old PCM on both sides of the ring boundary.
  for (let i = 0; i < skip; ++i) {
    const at = ((read + i) & (capacity - 1)) * channels;
    pcm.fill(-8192, at, at + channels);
  }
  c[1] = read + depthMs * 48;
  render();
  assert.equal(skipped(), skip, 'skip only stale startup frames at ' + depthMs + ' ms');
  assert.equal(c[11], 1);
  assert.equal(c[6], targetMs * 48);
  assert.equal(c[14], limitMs * 48);
  assert(Math.abs(c[9] - consumed - size * sourceRate / rate) <= 3, 'count only rendered PCM');
  out.forEach((ch, index) => assert(ch.every(s => s === (index + 1) / 32), 'fresh channel ' + index));
  c[1] = c[0] + 300 * 48;
  render();
  assert.equal(skipped(), skip, 'no trim on the next pull');
  for (let n = 0; c[11] && n * size < rate; ++n) render();
  assert.equal(c[4], 1);
  c[1] = c[0] + 300 * 48;
  render();
  assert.equal(skipped(), skip, 'no repeated trim after starvation');
}

async function startupReset() {
  const {c, render} = await start('Worklet', 48000, 2, 100);
  c[15] = c[1] = c[0] + 4800;
  c[12]++;
  render();
  assert.equal(c[16], c[12]);
  assert.equal(c[0], c[15]);
  const consumed = c[9];
  c[1] = c[0] + 14400;
  render();
  assert.equal(c[0] - c[15], c[9] - consumed, 'producer reset supersedes pending startup');
}

async function burst(backend, rate, channels, drift) {
  const {c, size, out, render} = await start(backend, rate, channels, 100);
  const initialTarget = c[6];
  const label = backend + ' ' + rate + ' Hz, ' + channels + ' ch, ' + drift + ' ppm';
  const nominal = size * sourceRate / rate;
  c[10] = drift;
  let lastExcess = 0;
  for (let n = 0; n * size < 22 * rate; ++n) {
    const time = n * size / rate;
    // Two seconds of normal playback, then 30 extra packets arrive at once.
    c[1] = -4096 + (4 + Math.floor(n * nominal / packet) + (time >= 2 ? 30 : 0)) * packet;
    const before = c[0];
    if (((c[1] - before) >>> 0) > c[14]) lastExcess = time - 2;
    render();
    assert(((c[0] - before) >>> 0) <= Math.ceil(nominal * 1.02), 'bounded rate');
    assert.equal(c[0], c[9], 'no jump in the read cursor');
    assert.equal(c[6], initialTarget, 'unchanged target');
    for (let ch = 0; ch < channels; ++ch) {
      assert.equal(out[ch][size - 1], (ch + 1) / 32, 'continuous channel ' + ch);
    }
  }
  assert.equal(c[4], 0, 'no underrun');
  assert.equal(c[5], 0, 'no overrun');
  assert(lastExcess > 0 && lastExcess < 18, label + ': still over 100 ms at ' + lastExcess + ' s');
}

async function protection(backend, limitMs) {
  const {c, size, render} = await start(backend, 48000, 2, limitMs);
  function hold(ms, seconds, accelerated = false) {
    const before = c[9], blocks = Math.floor(seconds * sourceRate / size);
    for (let i = 0; i < blocks; i++) {
      c[1] = c[0] + ms * 48;
      render();
    }
    const extra = ((c[9] - before) >>> 0) - blocks * size * 1.0075;
    if (accelerated) assert(extra > 1, 'sustained backlog must accelerate');
    else assert(Math.abs(extra) <= 1, 'preserve normal rate at ' + ms + ' ms');
  }
  // More arrivals after the initial trim belong to the running servo.
  if (backend === 'Worklet' && limitMs === 100) hold(300, 0.8, true);
  hold(95, 0.5);
  if (limitMs === 500) {
    hold(300, 0.8); // Respect the user's larger reserve.
    return;
  }
  for (let i = 0; i < 4; ++i) {
    hold(160, 0.15);
    hold(95, 0.05); // Short excursions do not add up.
  }
  hold(300, 0.8, true);
  c[1] = c[0];
  render();
  assert.equal(c[4], 1);
  hold(300, 0.15); // A fresh window after starvation.
  hold(300, 0.8, true);
  c[15] = c[0];
  c[12]++;
  render();
  assert.equal(c[16], c[12]);
  hold(300, 0.8); // New epoch, no inherited recovery.
}

// A low output rate can make a block plus packet reserve larger than
// the selected ceiling. Ordinary packet delivery can then look excessive.
async function constrainedFallback(rate) {
  const {c, size, render} = await start('ScriptProcessor', rate, 2, 50);
  c[1] = c[0] + 55 * 48;
  render();
  assert.equal(c[6], c[14], 'no room above the block reserve');
  const before = c[9], blocks = 24;
  for (let i = 0; i < blocks; ++i) {
    c[1] = c[0] + 90 * 48;
    render();
  }
  const expected = blocks * size * sourceRate / rate * 1.0075;
  assert(Math.abs(((c[9] - before) >>> 0) - expected) <= 1,
    rate + ' Hz: preserve the normal servo when the reserve fills the ceiling');
}

(async () => {
  await startupReset();
  await delayedStart(48000, 2, 100, 300, 40);
  await delayedStart(44100, 6, 50, 60, 40);
  await delayedStart(96000, 8, 100, 300, 75 + 2 / 48, 75);
  await delayedStart(48000, 2, 100, 100, 100);
  await delayedStart(48000, 2, 500, 300, 300);
  for (const rate of [16000, 22050, 24000]) await constrainedFallback(rate);
  for (const backend of ['Worklet', 'ScriptProcessor']) {
    for (const [rate, channels, drift] of [[48000, 2, 0], [44100, 6, -2500], [96000, 8, 2500]]) {
      await burst(backend, rate, channels, drift);
    }
    await protection(backend, 100);
    await protection(backend, 500);
    console.log('audio_backlog_recovery_test: ' + backend + ' burst, transient, starvation and epoch recovery OK');
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
