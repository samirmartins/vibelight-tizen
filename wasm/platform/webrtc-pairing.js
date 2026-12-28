// Pairing a TV with a WebRTC host: one attempt at a time, driven by the engine's own PairingController (the same code the
// PC gateway's conversation is tested against), reporting to a view. No DOM, no timers of its own; nothing is stored
// until the owner has approved on the host.
//   var flow = WebRtcPairing.create({runtime, store, trust, ui, canPair});
//   flow.pair({address, port, name?}) -> Promise<{status:'paired', record} | {status:'cancelled'} | {status:'failed', code}>
// ui: probing(target), compare(info, go, stop), connecting(), code({code, fingerprint}), paired(record), failed(code), close()
var WebRtcPairing = (function() {
  'use strict';

  // The certificate as a person can read it aloud and compare it with the host's own screen: sixteen groups of four.
  function groups(fingerprint) {
    var out = [];
    for (var i = 0; i + 4 <= fingerprint.length; i += 4) out.push(fingerprint.slice(i, i + 4));
    return out;
  }

  function create(deps) {
    var active = null;

    function pair(target) {
      if (active) return Promise.resolve({ status: 'failed', code: 'pairing-busy' });
      if (typeof deps.canPair === 'function' && !deps.canPair()) {
        deps.ui.failed('pairing-not-now');
        return Promise.resolve({ status: 'failed', code: 'pairing-not-now' });
      }
      var runtime = deps.runtime;
      var op = { cancelled: false, pairing: null, decide: null };
      active = op;
      var ui = deps.ui;
      var pairing = new runtime.PairingController.PairingController(
        new runtime.NativeWebSocket.NativeWebSocketNetwork(), deps.trust, deps.canPair || function() { return true; },
        { onState: function(state) {
          if (op.cancelled) return;
          if (state.state === 'connecting') ui.connecting();
          else if (state.state === 'authorize-on-pc') ui.code({ code: state.code, fingerprint: state.fingerprint });
        } });
      op.pairing = pairing;
      ui.probing(target);

      function finish(result) {
        active = null;
        if (result.status === 'failed') ui.failed(result.code);
        else ui.close();
        return result;
      }

      return pairing.probe(target.address, target.port || 8000).then(function(candidate) {
        if (op.cancelled) return { status: 'cancelled' };
        if (target.expectedFingerprint && candidate.fingerprint !== target.expectedFingerprint) {
          pairing.cancel();
          return { status: 'failed', code: 'certificate-mismatch' };
        }
        var info = { fingerprint: candidate.fingerprint, groups: groups(candidate.fingerprint), name: candidate.name || target.name || target.address,
                     deviceKind: candidate.deviceKind === 'android' ? 'android' : 'pc', address: target.address };
        return new Promise(function(resolve) {
          op.decide = resolve;
          ui.compare(info, function() { resolve(true); }, function() { resolve(false); });
        }).then(function(approved) {
          op.decide = null;
          if (!approved || op.cancelled) { pairing.cancel(); return { status: 'cancelled' }; }
          return pairing.confirm().then(function(trusted) {
            var record = deps.store.upsertWebRtc({
              fingerprint: trusted.fingerprint, hostname: info.name, address: trusted.host, port: trusted.port,
              deviceKind: info.deviceKind, paired: true,
              wasmUid: info.deviceKind === 'pc' && target.expectedFingerprint === trusted.fingerprint ? target.wasmUid : null
            });
            if (!record) return { status: 'failed', code: 'pairing-response' };
            ui.paired(record);
            return { status: 'paired', record: record };
          });
        });
      }).catch(function(error) {
        var code = error && error.code ? String(error.code) : 'pairing-response';
        if (op.cancelled || code === 'pairing-cancelled') return { status: 'cancelled' };
        return { status: 'failed', code: code };
      }).then(finish);
    }

    function cancel() {
      var op = active;
      if (!op || op.cancelled) return;
      op.cancelled = true;
      if (op.decide) op.decide(false);
      else if (op.pairing) op.pairing.cancel();
    }

    return { pair: pair, cancel: cancel, busy: function() { return !!active; } };
  }

  return { create: create, groups: groups };
})();
