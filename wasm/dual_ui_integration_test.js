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
for (const module of ['webrtc-host.js', 'webrtc-session.js']) {
  const script = 'src="platform/' + module + '"';
  assert(html.includes(script) && html.indexOf(script) < html.indexOf('src="platform/webrtc-bridge.js"'),
    'index.html must load ' + module + ' before the bridge that uses it');
}

const indexJs = fs.readFileSync(path.resolve(__dirname, 'platform/index.js'), 'utf8');
assert(indexJs.includes('WebRtcBridge'), 'index.js must wire short hooks to WebRtcBridge');

// What index.js, navigation.js and the page must do for the bridge to be reachable at all (behaviour is tested by
// webrtc-tests/webrtc-bridge-ui.test.mjs against the real engine; these are the connections it cannot see).
for (const hook of ['WebRtcBridge.probeForAddHost', 'WebRtcBridge.routeAddHost', 'WebRtcBridge.discoverGateways', 'WebRtcBridge.onWasmHostRemoved',
    'WebRtcBridge.onAllHostsRemoved', 'WebRtcBridge.menuActionsFor', 'WebRtcBridge.extraHostMenuActions', 'WebRtcBridge.renderStoredWebRtcHosts', 'WebRtcBridge.decorateHostCard']) {
  assert(indexJs.includes(hook), 'index.js must call ' + hook);
}
const navigation = fs.readFileSync(path.resolve(__dirname, 'platform/navigation.js'), 'utf8');
assert(/DualPairingDialog:\s*\{/.test(navigation), 'the pairing dialog needs its own D-pad view');
assert(navigation.includes("button.host-menu-button"), 'the host menu list must come from the buttons it really has, so added items are reachable');
assert(/class:[^\n]+menuOption\.class/.test(indexJs), 'the host menu must render the class used by D-pad navigation');
assert(html.indexOf('platform/webrtc-pairing.js') > html.indexOf('platform/dual-pairing.js') && html.indexOf('platform/webrtc-pairing.js') < html.indexOf('platform/webrtc-bridge.js'),
  'webrtc-pairing.js loads after dual-pairing.js and before the bridge');

// Zero side effects on load, and the surface the rest of the app calls
const sideEffects = [];
const ctx = {
  console,
  setTimeout: () => { sideEffects.push('setTimeout'); return 1; },
  clearTimeout: () => {},
  WebSocket: function() { sideEffects.push('WebSocket'); },
  RTCPeerConnection: function() { sideEffects.push('RTCPeerConnection'); },
  document: { getElementById: () => null, createElement: () => ({}) }
};
vm.runInNewContext(fs.readFileSync(bridgePath, 'utf8'), ctx);
assert.deepStrictEqual(sideEffects, [], 'loading webrtc-bridge.js must have zero side effects');
for (const name of ['enabled', 'probeForAddHost', 'routeAddHost', 'pairWebRtc', 'openDualModeDialog', 'decorateHostCard', 'renderStoredWebRtcHosts',
    'menuActionsFor', 'extraHostMenuActions', 'discoverGateways', 'onWasmHostRemoved', 'onAllHostsRemoved', 'count', 'openWebRtcLibrary']) {
  assert.strictEqual(typeof ctx.WebRtcBridge[name], 'function', name);
}
assert.strictEqual(ctx.WebRtcBridge.enabled(), false, 'without the engine bundle the bridge reports it is off');

console.log('dual_ui_integration_test: bridge zero-cost load, hooks in index.js and navigation.js, dialog markup and script order PASS');
