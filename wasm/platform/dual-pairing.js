// Pure rules for choosing how to pair a host that answers on WASM, WebRTC or both, and for pairing both in order.
// No DOM, timers or network side effects at load.
var DualPairing = (function() {
  'use strict';

  function decideFlow(candidate) {
    if (!candidate) return 'none';
    if (candidate.hasWasm && candidate.hasWebRtc) return 'choose';
    if (candidate.hasWasm) return 'direct-wasm';
    if (candidate.hasWebRtc) return 'direct-webrtc';
    return 'none';
  }

  function modeOptions(candidate) {
    if (!candidate) return [];
    var out = [];
    if (candidate.hasWasm) {
      out.push({ id: 'wasm', label: 'WASM (Default)', recommended: true });
    }
    if (candidate.hasWebRtc) {
      out.push({ id: 'webrtc', label: 'WebRTC', recommended: !candidate.hasWasm });
    }
    if (candidate.hasWasm && candidate.hasWebRtc) {
      out.push({ id: 'both', label: 'Both (WASM + WebRTC)', recommended: false });
    }
    return out;
  }

  // WASM first (its PIN is the one every PC has), then WebRTC. Whatever happened is reported: a half-done pairing is never
  // hidden, and a failure on the second never undoes the first.
  //   status 'both' | 'wasm-only' (code says why WebRTC did not pair) | 'wasm-failed' (WebRTC was not attempted)
  function runDualPair(hooks) {
    if (!hooks || typeof hooks.pairWasm !== 'function' || typeof hooks.pairWebRtc !== 'function') {
      return Promise.reject(new Error('Missing pairing hooks'));
    }
    return Promise.resolve().then(function() {
      return hooks.pairWasm();
    }).then(function(wasmResult) {
      return wasmResult || null;
    }, function() {
      return null;
    }).then(function(wasmResult) {
      if (!wasmResult) return { status: 'wasm-failed', wasm: null, webrtc: null, code: 'wasm-failed' };
      return Promise.resolve().then(function() {
        return hooks.pairWebRtc(wasmResult);
      }).then(function(webrtcResult) {
        if (webrtcResult && webrtcResult.status === 'paired') return { status: 'both', wasm: wasmResult, webrtc: webrtcResult };
        var cancelled = !webrtcResult || webrtcResult.status === 'cancelled';
        return { status: 'wasm-only', wasm: wasmResult, webrtc: null, code: cancelled ? 'cancelled' : String(webrtcResult.code || 'pairing-response') };
      }, function() {
        return { status: 'wasm-only', wasm: wasmResult, webrtc: null, code: 'pairing-response' };
      });
    });
  }

  return {
    decideFlow: decideFlow,
    modeOptions: modeOptions,
    runDualPair: runDualPair
  };
})();
