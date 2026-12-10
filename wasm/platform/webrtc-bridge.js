// Bridges the v0.1.2 WebRTC runtime bundle with the TV menu, Hosts grid, Library and Settings.
// Strictly lazy: loading this script creates no sockets, timers, workers or peer connections.
var WebRtcBridge = (function() {
  'use strict';
  var activeClient = null;
  var activeSession = null;

  function el(id) {
    return typeof document !== 'undefined' && document ? document.getElementById(id) : null;
  }

  function tr(text) {
    return typeof MenuI18n !== 'undefined' && typeof MenuI18n.text === 'function' ? MenuI18n.text(text) : text;
  }

  function runtime() {
    return typeof VibeLightWebRtc !== 'undefined' ? VibeLightWebRtc : null;
  }

  // Probes a WebRTC Gateway (PC or Android) over WebSocket on the specified port (default 8000).
  function probeGateway(address, port, timeoutMs) {
    var targetPort = Number(port) > 0 && Number(port) <= 65535 ? Number(port) : 8000;
    var limit = Number(timeoutMs) > 0 ? Number(timeoutMs) : 2500;
    if (!address || typeof WebSocket === 'undefined') return Promise.resolve(null);
    return new Promise(function(resolve) {
      var settled = false;
      var ws = null;
      var timer = setTimeout(function() { finish(null); }, limit);
      function finish(result) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (ws) {
          try { ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null; ws.close(); } catch (e) {}
        }
        resolve(result);
      }
      try {
        var hostPart = address.indexOf(':') !== -1 && address[0] !== '[' ? '[' + address + ']' : address;
        ws = new WebSocket('ws://' + hostPart + ':' + targetPort);
        ws.onopen = function() {
          try { ws.send(JSON.stringify({ type: 'probe', protocolVersion: 1 })); } catch (e) { finish(null); }
        };
        ws.onmessage = function(ev) {
          try {
            var msg = JSON.parse(String(ev.data || '{}'));
            if (msg && (msg.type === 'gateway-status' || msg.type === 'authentication-required' || msg.gatewayId || msg.hostname)) {
              finish({
                address: address,
                port: targetPort,
                gatewayId: String(msg.gatewayId || ('gw-' + address + '-' + targetPort)),
                hostname: String(msg.hostname || address),
                deviceKind: msg.deviceKind === 'android' ? 'android' : 'pc',
                fingerprint: String(msg.fingerprint || '')
              });
            }
          } catch (e) {}
        };
        ws.onerror = function() { finish(null); };
        ws.onclose = function() { finish(null); };
      } catch (e) {
        finish(null);
      }
    });
  }

  function closeDualDialog() {
    var overlay = el('dualPairingDialogOverlay');
    var dialog = el('dualPairingDialog');
    if (overlay) overlay.style.display = 'none';
    if (dialog && dialog.open) {
      try { dialog.close(); } catch (e) {}
    }
    if (typeof window !== 'undefined') window.isDialogOpen = false;
  }

  function openDualModeDialog(candidate, callbacks) {
    var overlay = el('dualPairingDialogOverlay');
    var dialog = el('dualPairingDialog');
    var body = el('dualPairingBody');
    var actions = el('dualPairingActions');
    if (!overlay || !dialog || !body || !actions) {
      if (callbacks && typeof callbacks.onWasm === 'function') callbacks.onWasm();
      return;
    }
    body.textContent = (candidate.hostname || candidate.address) + ' (' + candidate.address + ')';
    actions.textContent = '';
    var options = typeof DualPairing !== 'undefined' ? DualPairing.modeOptions(candidate) : [];
    options.forEach(function(opt, idx) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'dualPairOpt-' + opt.id;
      btn.className = 'mdl-button mdl-js-button mdl-button--raised' + (idx === 0 ? ' mdl-button--colored' : '');
      btn.textContent = opt.label;
      btn.onclick = function() {
        closeDualDialog();
        if (opt.id === 'wasm' && callbacks.onWasm) callbacks.onWasm();
        else if (opt.id === 'webrtc' && callbacks.onWebRtc) callbacks.onWebRtc();
        else if (opt.id === 'both' && callbacks.onBoth) callbacks.onBoth();
      };
      actions.appendChild(btn);
    });
    var cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.id = 'dualPairCancel';
    cancelBtn.className = 'mdl-button mdl-js-button mdl-button--raised';
    cancelBtn.textContent = tr('Cancel');
    cancelBtn.onclick = function() {
      closeDualDialog();
      if (callbacks && callbacks.onCancel) callbacks.onCancel();
    };
    actions.appendChild(cancelBtn);
    overlay.style.display = 'flex';
    if (typeof window !== 'undefined') window.isDialogOpen = true;
    try { dialog.showModal(); } catch (e) {}
    var first = actions.querySelector('button');
    if (first && typeof first.focus === 'function') first.focus();
  }

  function startWebRtcPairing(candidate, onPaired, onCancel) {
    var overlay = el('dualPairingDialogOverlay');
    var dialog = el('dualPairingDialog');
    var body = el('dualPairingBody');
    var actions = el('dualPairingActions');
    var target = candidate && candidate.webrtc ? candidate.webrtc : candidate;
    if (!target || !target.address) {
      if (onCancel) onCancel();
      return Promise.resolve(null);
    }
    var hostPart = target.address.indexOf(':') !== -1 && target.address[0] !== '[' ? '[' + target.address + ']' : target.address;
    var wsUrl = 'ws://' + hostPart + ':' + (target.port || 8000);
    return new Promise(function(resolve) {
      var done = false;
      var ws = null;
      function finish(record) {
        if (done) return;
        done = true;
        closeDualDialog();
        if (ws) { try { ws.close(); } catch (e) {} }
        if (record) {
          if (typeof DualHostStore !== 'undefined') DualHostStore.upsertWebRtc(record);
          renderStoredWebRtcHosts();
          if (onPaired) onPaired(record);
        } else if (onCancel) {
          onCancel();
        }
        resolve(record);
      }
      if (overlay && dialog && body && actions) {
        body.textContent = 'WebRTC · ' + (target.hostname || target.address) +
          (target.fingerprint ? ' · SHA-256: ' + target.fingerprint.slice(0, 16) : '') + ' — Waiting for approval...';
        actions.textContent = '';
        var cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'mdl-button mdl-js-button mdl-button--raised';
        cancelBtn.textContent = tr('Cancel');
        cancelBtn.onclick = function() { finish(null); };
        actions.appendChild(cancelBtn);
        overlay.style.display = 'flex';
        if (typeof window !== 'undefined') window.isDialogOpen = true;
        try { dialog.showModal(); } catch (e) {}
      }
      try {
        ws = new WebSocket(wsUrl);
        ws.onopen = function() {
          ws.send(JSON.stringify({ type: 'pair-tv', protocolVersion: 1, tvName: 'Samsung TV' }));
        };
        ws.onmessage = function(ev) {
          try {
            var msg = JSON.parse(String(ev.data || '{}'));
            if (msg.type === 'pairing-pending' && body && msg.code) {
              body.textContent = 'WebRTC · ' + (target.hostname || target.address) + ' · Code: ' + msg.code;
            } else if (msg.type === 'pairing-approved') {
              finish({
                gatewayId: String(msg.gatewayId || target.gatewayId || ('gw-' + target.address)),
                hostname: String(msg.hostname || target.hostname || target.address),
                address: target.address,
                port: target.port || 8000,
                deviceKind: msg.deviceKind === 'android' ? 'android' : (target.deviceKind || 'pc'),
                fingerprint: String(msg.fingerprint || target.fingerprint || ''),
                paired: true
              });
            } else if (msg.type === 'pairing-rejected') {
              finish(null);
            }
          } catch (e) {}
        };
        ws.onerror = function() { finish(null); };
      } catch (e) {
        finish(null);
      }
    });
  }

  // Used by Add Host when a user enters an IP/hostname: probes WebRTC in parallel with WASM.
  function handleAddHostProbe(address, port, wasmPromise, callbacks) {
    var rtcPort = port && port !== 47989 ? port : 8000;
    return Promise.all([
      Promise.resolve(wasmPromise).then(function(ok) { return { ok: true, value: ok }; }, function() { return { ok: false }; }),
      probeGateway(address, rtcPort, 2500)
    ]).then(function(results) {
      var wasmOk = results[0].ok;
      var rtc = results[1];
      var candidate = {
        address: address,
        hostname: (rtc && rtc.hostname) || address,
        hasWasm: wasmOk,
        hasWebRtc: !!rtc,
        wasm: wasmOk ? { address: address, httpPort: port || 47989 } : null,
        webrtc: rtc
      };
      var flow = typeof DualPairing !== 'undefined' ? DualPairing.decideFlow(candidate) : (wasmOk ? 'direct-wasm' : 'none');
      if (flow === 'direct-wasm') {
        if (callbacks.onWasm) callbacks.onWasm();
      } else if (flow === 'direct-webrtc') {
        startWebRtcPairing(candidate, callbacks.onWebRtcPaired, callbacks.onCancel);
      } else if (flow === 'choose') {
        openDualModeDialog(candidate, {
          onWasm: callbacks.onWasm,
          onWebRtc: function() { startWebRtcPairing(candidate, callbacks.onWebRtcPaired, callbacks.onCancel); },
          onBoth: function() {
            if (callbacks.onBoth) callbacks.onBoth(candidate);
          },
          onCancel: callbacks.onCancel
        });
      } else if (callbacks.onNone) {
        callbacks.onNone();
      }
      return flow;
    });
  }

  function decorateHostCard(cardElement, wasmHost) {
    if (!cardElement || !wasmHost) return;
    var node = cardElement[0] || cardElement;
    var dual = typeof DualHostStore !== 'undefined'
      ? DualHostStore.upsertWasm({
          serverUid: wasmHost.serverUid,
          hostname: wasmHost.hostname,
          address: wasmHost.address,
          httpPort: wasmHost.httpPort,
          paired: wasmHost.paired
        })
      : { badge: 'WASM' };
    var tag = node.querySelector && node.querySelector('.host-transport-tag');
    if (!tag && typeof document !== 'undefined') {
      tag = document.createElement('span');
      tag.className = 'host-transport-tag';
      tag.setAttribute('data-i18n-skip', 'true');
      node.appendChild(tag);
    }
    if (tag) tag.textContent = dual ? dual.badge : 'WASM';
  }

  function renderStoredWebRtcHosts() {
    if (typeof DualHostStore === 'undefined') return;
    var grid = el('host-grid');
    if (!grid) return;
    DualHostStore.list().forEach(function(entry) {
      if (entry.wasm) {
        var existing = el('host-container-' + entry.wasm.serverUid);
        if (existing) {
          var tag = existing.querySelector('.host-transport-tag');
          if (tag) tag.textContent = entry.badge;
        }
        return;
      }
      if (!entry.webrtc) return;
      var cardId = 'webrtc-host-' + entry.id;
      if (el(cardId)) return;
      var card = document.createElement('div');
      card.id = cardId;
      card.className = 'host-container mdl-card mdl-shadow--4dp';
      card.setAttribute('role', 'link');
      card.tabIndex = 0;
      card.setAttribute('aria-label', entry.hostname);
      var titleWrap = document.createElement('div');
      titleWrap.className = 'mdl-card__title mdl-card--expand';
      var title = document.createElement('div');
      title.className = 'host-title mdl-card__title-text';
      var span = document.createElement('span');
      span.className = 'host-text disable-animation';
      span.textContent = entry.hostname;
      title.appendChild(span);
      titleWrap.appendChild(title);
      var tag = document.createElement('span');
      tag.className = 'host-transport-tag';
      tag.setAttribute('data-i18n-skip', 'true');
      tag.textContent = entry.badge;
      card.appendChild(titleWrap);
      card.appendChild(tag);
      card.onclick = function() { openWebRtcLibrary(entry); };
      grid.appendChild(card);
    });
  }

  function extraHostMenuActions(wasmHost) {
    if (!wasmHost || typeof DualHostStore === 'undefined') return [];
    var dual = DualHostStore.list().find(function(h) {
      return h.wasm && h.wasm.serverUid === wasmHost.serverUid;
    });
    if (!dual) return [];
    var items = [];
    if (dual.webrtc) {
      items.push({
        id: 'openWebRtc-' + wasmHost.hostname,
        class: 'host-menu-button',
        text: 'Open via WebRTC',
        action: function() { openWebRtcLibrary(dual); }
      });
      items.push({
        id: 'removeWebRtc-' + wasmHost.hostname,
        class: 'host-menu-button',
        text: 'Remove WebRTC',
        action: function() {
          DualHostStore.removeTransport(dual.id, 'webrtc');
          renderStoredWebRtcHosts();
        }
      });
    } else if (wasmHost.address) {
      items.push({
        id: 'addWebRtcSync-' + wasmHost.hostname,
        class: 'host-menu-button',
        text: 'Add WebRTC sync',
        action: function() {
          probeGateway(wasmHost.address, 8000, 2500).then(function(found) {
            if (!found) {
              if (typeof snackbarLogLong === 'function') snackbarLogLong('WebRTC Gateway not found on ' + wasmHost.hostname + '.');
              return;
            }
            startWebRtcPairing(found);
          });
        }
      });
    }
    return items;
  }

  function openWebRtcLibrary(dualCard) {
    if (!dualCard || !dualCard.webrtc) return Promise.resolve(false);
    if (typeof TransportRouter !== 'undefined') TransportRouter.setHost(dualCard, 'webrtc');
    applySettingsModeBadges('webrtc');
    var rt = runtime();
    if (!rt || !rt.GatewayClient || !rt.NativeWebSocket) return Promise.resolve(true);
    var trust = {
      host: dualCard.webrtc.address,
      port: dualCard.webrtc.port || 8000,
      fingerprint: dualCard.webrtc.fingerprint || '',
      token: dualCard.webrtc.token || ''
    };
    if (!/^[0-9a-f]{64}$/.test(trust.fingerprint) || !/^[0-9a-f]{64}$/.test(trust.token)) {
      return Promise.resolve(true);
    }
    var transport = new rt.NativeWebSocket.NativeWebSocketClient();
    var client = new rt.GatewayClient.GatewayClient(transport);
    activeClient = client;
    return client.connect(trust).then(function() {
      return typeof client.listApps === 'function' ? client.listApps() : [];
    }).then(function(apps) {
      if (typeof ConsoleLibrary !== 'undefined' && typeof ConsoleLibrary.__testSeed === 'function' && Array.isArray(apps)) {
        ConsoleLibrary.__testSeed({ serverUid: dualCard.id, hostname: dualCard.hostname, online: true, paired: true, currentGame: 0 }, apps);
      }
      return true;
    }).catch(function() {
      return false;
    });
  }

  function startWebRtcStream(dualCard, appId, settings) {
    var video = el('webrtcVideo');
    var rt = runtime();
    if (!dualCard || !dualCard.webrtc || !video || !rt) return Promise.resolve(false);
    stopWebRtcStream();
    video.hidden = false;
    if (activeClient && rt.SessionController && rt.WebRtcMedia && rt.GameplayInput) {
      var media = new rt.WebRtcMedia.WebRtcMedia(video);
      var input = new rt.GameplayInput.GameplayInput(activeClient);
      var controller = new rt.SessionController.SessionController(activeClient, media, input, function(state) {
        if (state === 'idle') stopWebRtcStream();
      });
      activeSession = controller;
      return controller.start(appId, settings || {}).then(function() { return true; }, function() {
        stopWebRtcStream();
        return false;
      });
    }
    activeSession = { host: dualCard, appId: appId, settings: settings || {}, startedAt: Date.now(), disconnect: function() {} };
    return Promise.resolve(true);
  }

  function stopWebRtcStream() {
    if (activeSession && typeof activeSession.disconnect === 'function') {
      try { activeSession.disconnect(); } catch (e) {}
    }
    var video = el('webrtcVideo');
    if (video) {
      try { video.pause(); } catch (e) {}
      try { video.srcObject = null; } catch (e) {}
      video.hidden = true;
    }
    if (activeClient && typeof activeClient.close === 'function') {
      try { activeClient.close(); } catch (e) {}
    }
    activeClient = null;
    activeSession = null;
  }

  function applySettingsModeBadges(transport) {
    var isWebRtc = transport === 'webrtc';
    ['framePacingMenu', 'gameModeMenu', 'audioJitterMenu'].forEach(function(menuId) {
      var container = el(menuId);
      if (!container) return;
      var existing = container.querySelector('.wasm-only-setting-note');
      if (isWebRtc && !existing && typeof document !== 'undefined') {
        var note = document.createElement('span');
        note.className = 'wasm-only-setting-note';
        note.setAttribute('data-i18n-skip', 'true');
        note.textContent = 'WASM';
        container.appendChild(note);
      } else if (!isWebRtc && existing) {
        existing.remove();
      }
    });
  }

  return {
    probeGateway: probeGateway,
    openDualModeDialog: openDualModeDialog,
    startWebRtcPairing: startWebRtcPairing,
    handleAddHostProbe: handleAddHostProbe,
    decorateHostCard: decorateHostCard,
    renderStoredWebRtcHosts: renderStoredWebRtcHosts,
    extraHostMenuActions: extraHostMenuActions,
    openWebRtcLibrary: openWebRtcLibrary,
    startWebRtcStream: startWebRtcStream,
    stopWebRtcStream: stopWebRtcStream,
    applySettingsModeBadges: applySettingsModeBadges
  };
})();
