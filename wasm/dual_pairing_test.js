'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const pairingPath = path.resolve(__dirname, 'platform/dual-pairing.js');
assert(fs.existsSync(pairingPath), 'dual-pairing.js must exist');

const ctx = { console };
vm.runInNewContext(fs.readFileSync(pairingPath, 'utf8'), ctx);
const DualPairing = ctx.DualPairing;

// 1. The selector: WASM first and recommended, WebRTC, then both; a WebRTC-only host (a gateway) has one choice
{
  const pc = { hasWasm: true, hasWebRtc: true };
  assert.deepStrictEqual(Array.from(DualPairing.modeOptions(pc).map(o => o.id)), ['wasm', 'webrtc', 'both']);
  const gateway = { hasWasm: false, hasWebRtc: true };
  assert.deepStrictEqual(Array.from(DualPairing.modeOptions(gateway).map(o => o.id)), ['webrtc']);
}

// 2. Direct flow decisions: WASM-only -> direct wasm; WebRTC-only -> direct webrtc; Both -> selector
{
  assert.strictEqual(DualPairing.decideFlow({ hasWasm: true, hasWebRtc: false }), 'direct-wasm');
  assert.strictEqual(DualPairing.decideFlow({ hasWasm: false, hasWebRtc: true }), 'direct-webrtc');
  assert.strictEqual(DualPairing.decideFlow({ hasWasm: true, hasWebRtc: true }), 'choose');
  assert.strictEqual(DualPairing.decideFlow({ hasWasm: false, hasWebRtc: false }), 'none');
}

// 3. Dual-sync pairing: WASM first, then WebRTC; every outcome is reported, a half-done pairing is never hidden
(async () => {
  const run = (wasm, webrtc, order = []) => DualPairing.runDualPair({
    pairWasm: () => { order.push('wasm'); return wasm(); },
    pairWebRtc: () => { order.push('webrtc'); return webrtc(); }
  }).then(r => JSON.parse(JSON.stringify(r)));

  // both succeed, in order
  let order = [];
  let r = await run(() => Promise.resolve({ serverUid: 'u1' }), () => Promise.resolve({ status: 'paired', record: { id: 'h' } }), order);
  assert.deepStrictEqual(order, ['wasm', 'webrtc']);
  assert.strictEqual(r.status, 'both'); assert.strictEqual(r.wasm.serverUid, 'u1'); assert.strictEqual(r.webrtc.record.id, 'h');

  // WASM fails or is cancelled: WebRTC is never attempted
  for (const wasm of [() => Promise.reject(new Error('pin')), () => Promise.resolve(null), () => Promise.resolve(false)]) {
    order = [];
    r = await run(wasm, () => Promise.resolve({ status: 'paired' }), order);
    assert.deepStrictEqual(order, ['wasm']); assert.strictEqual(r.status, 'wasm-failed'); assert.strictEqual(r.webrtc, null);
  }

  // WASM paired, WebRTC failed: the WASM pairing stays and the failure is reported with its code, so a retry can be offered
  r = await run(() => Promise.resolve({ serverUid: 'u1' }), () => Promise.resolve({ status: 'failed', code: 'pairing-denied' }));
  assert.strictEqual(r.status, 'wasm-only'); assert.strictEqual(r.code, 'pairing-denied'); assert.strictEqual(r.wasm.serverUid, 'u1');

  // WASM paired, WebRTC cancelled by the owner: not an error
  r = await run(() => Promise.resolve({ serverUid: 'u1' }), () => Promise.resolve({ status: 'cancelled' }));
  assert.strictEqual(r.status, 'wasm-only'); assert.strictEqual(r.code, 'cancelled');

  // WebRTC throws instead of reporting: still the same outcome, never an unhandled rejection
  r = await run(() => Promise.resolve({ serverUid: 'u1' }), () => Promise.reject(new Error('boom')));
  assert.strictEqual(r.status, 'wasm-only'); assert.strictEqual(r.code, 'pairing-response');

  // missing hooks are refused up front
  await assert.rejects(DualPairing.runDualPair({}), /Missing pairing hooks/);

  // 4. The selector's choices are translation keys (the English text), WASM first and recommended, in the order shown
  const both = DualPairing.modeOptions({ hasWasm: true, hasWebRtc: true });
  assert.deepStrictEqual(Array.from(both.map(o => o.label)), ['WASM (Default)', 'WebRTC', 'Both (WASM + WebRTC)']);
  assert.deepStrictEqual(Array.from(both.map(o => o.recommended)), [true, false, false]);
  assert.strictEqual(DualPairing.modeOptions({ hasWasm: false, hasWebRtc: true })[0].recommended, true);

  console.log('dual_pairing_test: direct-flow rules, WASM default, partial-failure outcomes and translation-key labels PASS');
})().catch(err => { console.error(err); process.exit(1); });
