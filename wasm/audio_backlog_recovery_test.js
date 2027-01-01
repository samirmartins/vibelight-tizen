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
  return {c, size, out, render: () => node.process([], [out])};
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
  if (backend === 'Worklet' && limitMs === 100) hold(300, 0.8);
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
