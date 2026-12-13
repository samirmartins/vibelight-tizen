'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const bundlePath = path.resolve(__dirname, 'platform/webrtc/webrtc-runtime.bundle.js');
assert(fs.existsSync(bundlePath), 'WebRTC ES2018 runtime bundle must exist');

const source = fs.readFileSync(bundlePath, 'utf8');
assert(!/\bexport\s+(default|const|let|var|function|class|\{)/.test(source), 'classic script must contain no export syntax');
assert(!/\bimport\s+[\w*{]/.test(source), 'classic script must contain no static import syntax');
assert(!/\?\.[A-Za-z_$\[(]/.test(source), 'Chromium 69 bundle must not contain optional chaining');
assert(!/[^?]\?\?[^?]/.test(source), 'Chromium 69 bundle must not contain nullish coalescing');

const sideEffects = [];
const sandbox = {
  console,
  Math,
  Date,
  JSON,
  Map,
  Set,
  Promise,
  Uint8Array,
  Int32Array,
  Float32Array,
  DataView,
  ArrayBuffer,
  TextEncoder,
  TextDecoder,
  URL,
  URLSearchParams,
  WebSocket: function() { sideEffects.push('WebSocket'); throw new Error('unexpected WebSocket'); },
  RTCPeerConnection: function() { sideEffects.push('RTCPeerConnection'); throw new Error('unexpected RTCPeerConnection'); },
  Worker: function() { sideEffects.push('Worker'); throw new Error('unexpected Worker'); },
  fetch: function() { sideEffects.push('fetch'); throw new Error('unexpected fetch'); },
  setTimeout: function() { sideEffects.push('setTimeout'); return 1; },
  setInterval: function() { sideEffects.push('setInterval'); return 1; },
  clearTimeout: function() {},
  clearInterval: function() {},
  window: {},
  document: { addEventListener: function() { sideEffects.push('document.addEventListener'); } }
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
sandbox.self = sandbox;

vm.runInNewContext(source, sandbox, { filename: 'webrtc-runtime.bundle.js' });

assert.deepStrictEqual(sideEffects, [], 'loading WebRTC bundle must have zero side effects or background timers');
assert(sandbox.VibeLightWebRtc && typeof sandbox.VibeLightWebRtc === 'object', 'bundle exposes VibeLightWebRtc namespace');

const requiredExports = [
  'GatewayClient',
  'SessionController',
  'PairingController',
  'DiscoveryController',
  'LanDiscovery',
  'TrustStore',
  'MediaNegotiation',
  'GameplayInput',
  'DiagnosticsSampler',
  'WebRtcMedia',
  'ConnectionErrors',
  'NativeWebSocket',
  'ControllerMapping',
  'Preferences'
];
for (const name of requiredExports) {
  assert(sandbox.VibeLightWebRtc[name], 'VibeLightWebRtc must export ' + name);
}

console.log('webrtc_runtime_isolation_test: Chromium 69 syntax, zero-cost load isolation and core exports PASS');
