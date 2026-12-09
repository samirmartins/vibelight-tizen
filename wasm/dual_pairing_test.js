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

// 1. Grouping parallel discovery results by IP into a single candidate
{
  const merged = DualPairing.mergeCandidates(
    [{ address: '192.0.2.10', hostname: 'Gaming-PC', httpPort: 47989 }],
    [
      { address: '192.0.2.10', hostname: 'Gaming-PC', port: 8000, deviceKind: 'pc' },
      { address: '192.0.2.25', hostname: 'Pixel-9', port: 8000, deviceKind: 'android' }
    ]
  );
  assert.strictEqual(merged.length, 2);
  const pc = merged.find(c => c.address === '192.0.2.10');
  assert.strictEqual(pc.hasWasm, true);
  assert.strictEqual(pc.hasWebRtc, true);
  assert.strictEqual(pc.defaultMode, 'wasm');
  assert.deepStrictEqual(Array.from(DualPairing.modeOptions(pc).map(o => o.id)), ['wasm', 'webrtc', 'both']);

  const phone = merged.find(c => c.address === '192.0.2.25');
  assert.strictEqual(phone.hasWasm, false);
  assert.strictEqual(phone.hasWebRtc, true);
  assert.strictEqual(phone.defaultMode, 'webrtc');
  assert.deepStrictEqual(Array.from(DualPairing.modeOptions(phone).map(o => o.id)), ['webrtc']);
}

// 2. Direct flow decisions: WASM-only -> direct wasm; WebRTC-only -> direct webrtc; Both -> selector
{
  assert.strictEqual(DualPairing.decideFlow({ hasWasm: true, hasWebRtc: false }), 'direct-wasm');
  assert.strictEqual(DualPairing.decideFlow({ hasWasm: false, hasWebRtc: true }), 'direct-webrtc');
  assert.strictEqual(DualPairing.decideFlow({ hasWasm: true, hasWebRtc: true }), 'choose');
  assert.strictEqual(DualPairing.decideFlow({ hasWasm: false, hasWebRtc: false }), 'none');
}

// 3. Sequential dual-sync pairing runs WASM first, then WebRTC
{
  const order = [];
  DualPairing.runDualPair({
    pairWasm: () => { order.push('wasm'); return Promise.resolve({ serverUid: 'u1' }); },
    pairWebRtc: () => { order.push('webrtc'); return Promise.resolve({ gatewayId: 'g1' }); }
  }).then(result => {
    assert.deepStrictEqual(order, ['wasm', 'webrtc']);
    assert.strictEqual(result.wasm.serverUid, 'u1');
    assert.strictEqual(result.webrtc.gatewayId, 'g1');
    console.log('dual_pairing_test: candidate merge, direct-flow rules, WASM default and sequential dual-sync PASS');
  }).catch(err => {
    console.error(err);
    process.exit(1);
  });
}
