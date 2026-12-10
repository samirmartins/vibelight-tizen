'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const bridgePath = path.resolve(__dirname, 'platform/webrtc-bridge.js');
assert(fs.existsSync(bridgePath), 'webrtc-bridge.js must exist');

const html = fs.readFileSync(path.resolve(__dirname, 'index.html'), 'utf8');
assert(html.includes('id="dualPairingDialog"'), 'index.html must include #dualPairingDialog');
assert(html.includes('platform/webrtc-bridge.js'), 'index.html must load platform/webrtc-bridge.js');

const indexJs = fs.readFileSync(path.resolve(__dirname, 'platform/index.js'), 'utf8');
assert(indexJs.includes('WebRtcBridge'), 'index.js must wire short hooks to WebRtcBridge');

// Verify zero side effects on load + settings badges + host card tag helpers
const sideEffects = [];
const classes = new Set();
const attrs = {};
const nodes = {
  framePacingMenu: { dataset: {}, querySelector: () => null, appendChild: n => { nodes._appended = n; } },
  gameModeMenu: { dataset: {}, querySelector: () => null, appendChild: () => {} },
  audioJitterMenu: { dataset: {}, querySelector: () => null, appendChild: () => {} },
  webrtcVideo: { hidden: true, srcObject: null, pause: () => {} }
};
const ctx = {
  console,
  setTimeout: () => { sideEffects.push('setTimeout'); return 1; },
  clearTimeout: () => {},
  WebSocket: function() { sideEffects.push('WebSocket'); },
  RTCPeerConnection: function() { sideEffects.push('RTCPeerConnection'); },
  document: {
    getElementById: id => nodes[id] || null,
    createElement: tag => ({ tagName: tag, className: '', textContent: '', remove: () => {}, setAttribute: (k, v) => { attrs[k] = v; }, classList: { add: c => classes.add(c), remove: c => classes.delete(c) } })
  }
};
vm.runInNewContext(fs.readFileSync(bridgePath, 'utf8'), ctx);
assert.deepStrictEqual(sideEffects, [], 'loading webrtc-bridge.js must have zero side effects');
assert(ctx.WebRtcBridge && typeof ctx.WebRtcBridge.applySettingsModeBadges === 'function');
assert(typeof ctx.WebRtcBridge.probeGateway === 'function');
assert(typeof ctx.WebRtcBridge.startWebRtcStream === 'function');
assert(typeof ctx.WebRtcBridge.stopWebRtcStream === 'function');
assert(typeof ctx.WebRtcBridge.handleAddHostProbe === 'function');
assert(typeof ctx.WebRtcBridge.extraHostMenuActions === 'function');

ctx.WebRtcBridge.applySettingsModeBadges('webrtc');
assert(nodes._appended && nodes._appended.className === 'wasm-only-setting-note', 'WASM-only settings get badge in WebRTC mode');

console.log('dual_ui_integration_test: WebRtcBridge zero-cost load, #dualPairingDialog, index.js hooks and WASM-only badges PASS');
