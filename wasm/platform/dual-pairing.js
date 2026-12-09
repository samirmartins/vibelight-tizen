// Pure rules for parallel WASM + WebRTC discovery merging and dual-sync pairing.
// No DOM, timers or network side effects at load.
var DualPairing = (function() {
  'use strict';

  function normAddr(addr) {
    return String(addr || '').trim().toLowerCase();
  }

  function mergeCandidates(wasmList, webrtcList) {
    var byAddr = Object.create(null);
    var order = [];

    function ensure(addr, hostname) {
      var key = normAddr(addr);
      if (!key) return null;
      if (!byAddr[key]) {
        byAddr[key] = {
          address: String(addr).trim(),
          hostname: String(hostname || addr).trim(),
          hasWasm: false,
          hasWebRtc: false,
          wasm: null,
          webrtc: null,
          deviceKind: 'pc',
          defaultMode: 'wasm'
        };
        order.push(byAddr[key]);
      } else if (hostname && (!byAddr[key].hostname || byAddr[key].hostname === byAddr[key].address)) {
        byAddr[key].hostname = String(hostname).trim();
      }
      return byAddr[key];
    }

    (Array.isArray(wasmList) ? wasmList : []).forEach(function(item) {
      if (!item || !item.address) return;
      var c = ensure(item.address, item.hostname);
      if (!c) return;
      c.hasWasm = true;
      c.wasm = Object.assign({ httpPort: 47989 }, item);
    });

    (Array.isArray(webrtcList) ? webrtcList : []).forEach(function(item) {
      if (!item || !item.address) return;
      var c = ensure(item.address, item.hostname);
      if (!c) return;
      c.hasWebRtc = true;
      c.webrtc = Object.assign({ port: 8000, deviceKind: 'pc' }, item);
      if (item.deviceKind === 'android' && !c.hasWasm) c.deviceKind = 'android';
    });

    order.forEach(function(c) {
      c.defaultMode = c.hasWasm ? 'wasm' : 'webrtc';
    });

    return order;
  }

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

  function runDualPair(hooks) {
    if (!hooks || typeof hooks.pairWasm !== 'function' || typeof hooks.pairWebRtc !== 'function') {
      return Promise.reject(new Error('Missing pairing hooks'));
    }
    return Promise.resolve().then(function() {
      return hooks.pairWasm();
    }).then(function(wasmResult) {
      return Promise.resolve(hooks.pairWebRtc()).then(function(webrtcResult) {
        return { wasm: wasmResult, webrtc: webrtcResult };
      });
    });
  }

  return {
    mergeCandidates: mergeCandidates,
    decideFlow: decideFlow,
    modeOptions: modeOptions,
    runDualPair: runDualPair
  };
})();
