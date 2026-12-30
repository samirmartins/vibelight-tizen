// The TV's glue for WebRTC hosts: Add Host routing, the pairing dialog, the mode selector, the cards and menus of hosts
// that only speak WebRTC. The conversation itself belongs to the engine (VibeLightWebRtc, see webrtc-pairing.js); this file
// shows it and keeps the host list. Strictly lazy: loading it creates no sockets, timers, workers or peer connections.
var WebRtcBridge = (function() {
  'use strict';
  var PROBE_MS = 10000;
  var flow = null;
  var cachedTrust = null;
  var viewOpen = false;

  function el(id) {
    return typeof document !== 'undefined' && document ? document.getElementById(id) : null;
  }

  function tr(text) {
    return typeof MenuI18n !== 'undefined' && MenuI18n && typeof MenuI18n.text === 'function' ? MenuI18n.text(text) : text;
  }

  function say(text) {
    if (typeof snackbarLogLong === 'function') snackbarLogLong(text);
  }

  function runtime() {
    return typeof VibeLightWebRtc !== 'undefined' ? VibeLightWebRtc : null;
  }

  function enabled() {
    return !!runtime() && typeof DualHostStore !== 'undefined' && typeof WebRtcPairing !== 'undefined';
  }

  function inGame() {
    return typeof isInGame !== 'undefined' && isInGame === true;
  }

  // The engine's own store of credentials (deviceId + token per gateway): the single place a secret lives.
  function trust() {
    var rt = runtime();
    if (!rt) return null;
    if (!cachedTrust) cachedTrust = new rt.TrustStore.TrustStore(localStorage);
    return cachedTrust;
  }

  // A host the owner removes takes its credential with it: the host list tells the engine's store, which holds the token.
  function linkStores() {
    if (typeof DualHostStore === 'undefined' || DualHostStore.onForgetWebRtc || !runtime()) return;
    DualHostStore.onForgetWebRtc = function(fingerprint) {
      var t = trust();
      if (t) t.forget(fingerprint);
      if (hostsByFingerprint[fingerprint]) {
        hostsByFingerprint[fingerprint].close();
        delete hostsByFingerprint[fingerprint];
      }
    };
  }

  function hasCredential(fingerprint) {
    try { return !!trust().load(fingerprint); } catch (e) { return false; }
  }

  // ---- the dialog (#dualPairingDialog of index.html) -----------------------------------------------------------------

  function parts() {
    return { overlay: el('dualPairingDialogOverlay'), dialog: el('dualPairingDialog'), title: el('dualPairingTitle'), body: el('dualPairingBody'), actions: el('dualPairingActions') };
  }

  function line(className, text) {
    var node = document.createElement('span');
    node.className = className;
    node.textContent = text;
    return node;
  }

  // spec: { title, lines: [text], groups: [text], code: text, actions: [{id, label, primary, onClick}] }
  function show(spec) {
    var d = parts();
    if (!d.dialog || !d.body || !d.actions) return false;
    if (d.title) d.title.textContent = spec.title || 'WebRTC';
    d.body.textContent = '';
    (spec.lines || []).forEach(function(text) { d.body.appendChild(line('pairing-line', text)); });
    if (spec.groups) {
      var wrap = document.createElement('span');
      wrap.className = 'pairing-fingerprint';
      spec.groups.forEach(function(group) { wrap.appendChild(line('pairing-fingerprint-group', group)); });
      d.body.appendChild(wrap);
    }
    if (spec.code) d.body.appendChild(line('pairing-code', spec.code));
    d.actions.textContent = '';
    (spec.actions || []).forEach(function(action, index) {
      var button = document.createElement('button');
      button.type = 'button';
      button.id = action.id;
      button.className = 'mdl-button mdl-js-button mdl-button--raised' + (action.primary ? ' mdl-button--colored' : '');
      button.textContent = action.label;
      button.onclick = action.onClick;
      d.actions.appendChild(button);
    });
    if (!viewOpen) {
      viewOpen = true;
      if (d.overlay) d.overlay.style.display = 'flex';
      if (typeof window !== 'undefined') window.isDialogOpen = true;
      if (typeof MenuDialogs !== 'undefined' && typeof Views !== 'undefined' && Views.DualPairingDialog) {
        try { MenuDialogs.prepare(d.dialog, 'dualPairCancel', Views.DualPairingDialog); } catch (e) {}
      }
      try { d.dialog.showModal(); } catch (e) {}
      if (typeof Navigation !== 'undefined' && typeof Views !== 'undefined' && Views.DualPairingDialog) Navigation.push(Views.DualPairingDialog);
    }
    // The remote uses the list index, even when DOM focus moves to a new button.
    if (typeof Views !== 'undefined' && Views.DualPairingDialog && Views.DualPairingDialog.view) Views.DualPairingDialog.view.reset();
    var first = d.actions.querySelector('button');
    if (first && typeof first.focus === 'function') first.focus();
    return true;
  }

  function closeDialog() {
    var d = parts();
    if (!viewOpen) return;
    viewOpen = false;
    if (d.overlay) d.overlay.style.display = 'none';
    if (d.dialog && d.dialog.open) { try { d.dialog.close(); } catch (e) {} }
    if (typeof window !== 'undefined') window.isDialogOpen = false;
    if (typeof Navigation !== 'undefined' && typeof Views !== 'undefined' && Views.DualPairingDialog && Navigation.isCurrent && Navigation.isCurrent(Views.DualPairingDialog)) Navigation.pop();
  }

  function buttonLabel(text) { return tr(text); }

  // ---- the pairing view -----------------------------------------------------------------------------------------------

  function errorText(code) {
    if (code === 'pairing-busy') return tr('A pairing is already open.');
    if (code === 'pairing-not-now') return tr('Stop streaming before pairing another device.');
    var rt = runtime();
    try { return tr(new rt.ConnectionErrors.ConnectionError(code).message); } catch (e) { return tr('Gateway connection failed. Close and reopen the app, then retry.'); }
  }

  function pairingView() {
    function cancelButton() {
      return { id: 'dualPairCancel', label: buttonLabel('Cancel'), onClick: function() { if (flow) flow.cancel(); } };
    }
    return {
      probing: function(target) {
        show({ title: tr('Pair with WebRTC'), lines: [(target.name || target.address) + ' (' + target.address + ')', tr('Checking the host...')], actions: [cancelButton()] });
      },
      compare: function(info, go, stop) {
        show({
          title: tr('Compare the certificate'),
          lines: [info.name + ' (' + info.address + ')', tr('The same SHA-256 must be shown on the host. Continue only if it matches.')],
          groups: info.groups,
          actions: [
            { id: 'dualPairContinue', label: buttonLabel('Continue'), primary: true, onClick: go },
            { id: 'dualPairCancel', label: buttonLabel('Cancel'), onClick: stop }
          ]
        });
      },
      connecting: function() {
        show({ title: tr('Pair with WebRTC'), lines: [tr('Connecting...')], actions: [cancelButton()] });
      },
      code: function(info) {
        show({ title: tr('Approve on the host'), lines: [tr('On the host, approve the request that shows this code.')], code: String(info.code || '').toUpperCase(), actions: [cancelButton()] });
      },
      paired: function(record) {
        say(tr('Paired with {0}.').replace('{0}', record && record.hostname ? record.hostname : ''));
      },
      failed: function(code) {
        show({ title: tr('Pairing did not finish'), lines: [errorText(code)], actions: [{ id: 'dualPairCancel', label: buttonLabel('OK'), primary: true, onClick: closeDialog }] });
      },
      close: closeDialog
    };
  }

  function getFlow() {
    if (!flow) {
      flow = WebRtcPairing.create({ runtime: runtime(), store: DualHostStore, trust: trust(), ui: pairingView(), canPair: function() { return !inGame(); } });
    }
    return flow;
  }

  // Tests replace the flow to exercise routing without a network.
  function setFlowForTest(replacement) { flow = replacement; }

  // Pairs with a WebRTC host: {address, port, name?} -> {status, ...}. The card appears when it is done.
  function pairWebRtc(target) {
    return getFlow().pair(target).then(function(result) {
      if (result && result.status === 'paired') { renderStoredWebRtcHosts(); selectPairedCard(result.record); }
      return result;
    });
  }

  // Pairing redraws the grid (the card it started from is replaced): the selection follows the paired host and stays
  // visible, so OK opens its library. Without this no card shows the focus.
  function selectPairedCard(record) {
    var grid = el('host-grid');
    if (!grid || !record || !record.webrtc || typeof Views === 'undefined' || !Views.Hosts) return;
    var fingerprint = record.webrtc.fingerprint.slice(0, 16);
    var found = el('host-container-found-' + fingerprint);
    if (found) found.remove();
    discovered = discovered.filter(function(item) { return item.fingerprint !== record.webrtc.fingerprint; });
    var card = el(record.wasm ? 'host-container-' + record.wasm.serverUid : 'host-container-rtc-' + fingerprint);
    var cards = Array.prototype.slice.call(grid.children);
    var index = cards.indexOf(card);
    if (index < 0) return;
    cards.forEach(function(item) { item.classList.remove('hovered'); });
    Views.Hosts.view.index = index;
    if (typeof Navigation !== 'undefined' && Navigation.isCurrent && Navigation.isCurrent(Views.Hosts)) card.classList.add('hovered');
  }

  // ---- finding out whether an address also speaks WebRTC ------------------------------------------------------------

  // A refused gateway must still allow WASM pairing. Only private
  // addresses are probed (the engine refuses the rest).
  function probeForAddHost(address, port, attempt) {
    var rt = runtime();
    if (!rt || !address) return Promise.resolve(null);
    var target = Number(port) > 0 && Number(port) <= 65535 ? Number(port) : 8000;
    var network = new rt.NativeWebSocket.NativeWebSocketNetwork();
    if (attempt) attempt.cancel = function() { network.close(); };
    return network.request('probe', { host: String(address), port: target }, PROBE_MS).then(function(hello) {
      return { address: String(address), port: target, fingerprint: hello.fingerprint, deviceKind: hello.deviceKind === 'android' ? 'android' : 'pc', name: hello.name || null };
    }, function(error) {
      if (attempt) attempt.error = errorText(error && error.code || 'gateway-unreachable');
      return null;
    }).finally(function() {
      if (attempt) attempt.cancel = null;
      network.close();
    });
  }

  // ---- choosing how to pair ---------------------------------------------------------------------------------------------

  function openDualModeDialog(candidate, callbacks) {
    var options = typeof DualPairing !== 'undefined' ? DualPairing.modeOptions(candidate) : [];
    var actions = options.map(function(option, index) {
      return {
        id: 'dualPairOpt-' + option.id, label: buttonLabel(option.label), primary: index === 0,
        onClick: function() {
          closeDialog();
          if (option.id === 'wasm' && callbacks.onWasm) callbacks.onWasm();
          else if (option.id === 'webrtc' && callbacks.onWebRtc) callbacks.onWebRtc();
          else if (option.id === 'both' && callbacks.onBoth) callbacks.onBoth();
        }
      };
    });
    actions.push({ id: 'dualPairCancel', label: buttonLabel('Cancel'), onClick: function() { closeDialog(); if (callbacks.onCancel) callbacks.onCancel(); } });
    if (!show({ title: tr('How do you want to pair?'), lines: [(candidate.hostname || candidate.address) + ' (' + candidate.address + ')'], actions: actions })) {
      if (callbacks.onWasm) callbacks.onWasm();
    }
  }

  function outcomeMessage(code) {
    if (code === 'cancelled') return tr('WASM is paired. WebRTC was not paired; use Add WebRTC sync in the PC menu to try again.');
    return tr('WASM is paired. WebRTC did not pair:') + ' ' + errorText(code) + ' ' + tr('Use Add WebRTC sync in the PC menu to try again.');
  }

  // What Add Host does once it knows what answered. ctx: {address, wasmOk, rtc, startWasm(): Promise<host|null>, onNone()}.
  // WASM-only PCs behave exactly as before; nothing here runs unless a WebRTC host also answered.
  function routeAddHost(ctx) {
    var rtc = ctx.rtc && ctx.rtc.deviceKind !== 'android' ? ctx.rtc : null;
    var candidate = {
      address: ctx.address, hostname: (rtc && rtc.name) || ctx.address, hasWasm: !!ctx.wasmOk, hasWebRtc: !!rtc,
      wasm: ctx.wasmOk ? { address: ctx.address } : null, webrtc: rtc
    };
    var kind = typeof DualPairing !== 'undefined' ? DualPairing.decideFlow(candidate) : (ctx.wasmOk ? 'direct-wasm' : 'none');
    var target = rtc ? { address: rtc.address || ctx.address, port: rtc.port || 8000, name: rtc.name || null, expectedFingerprint: rtc.fingerprint, greeting: rtc } : null;
    if (kind === 'direct-wasm') return Promise.resolve(ctx.startWasm()).then(function(host) { return { status: 'wasm', wasm: host }; });
    if (kind === 'direct-webrtc') return pairWebRtc(target).then(function(result) { return { status: result.status === 'paired' ? 'webrtc' : result.status, webrtc: result }; });
    if (kind === 'none') {
      if (typeof ctx.onNone === 'function') ctx.onNone();
      return Promise.resolve({ status: 'none' });
    }
    return new Promise(function(resolve) {
      openDualModeDialog(candidate, {
        onWasm: function() { Promise.resolve(ctx.startWasm()).then(function(host) { resolve({ status: 'wasm', wasm: host }); }); },
        onWebRtc: function() { pairWebRtc(target).then(function(result) { resolve({ status: result.status === 'paired' ? 'webrtc' : result.status, webrtc: result }); }); },
        onBoth: function() {
          DualPairing.runDualPair({
            pairWasm: function() { return ctx.startWasm(); },
            pairWebRtc: function(host) {
              return pairWebRtc(Object.assign({}, target, { wasmUid: host.paired && rtc.deviceKind === 'pc' ? host.serverUid : null }));
            }
          }).then(function(outcome) {
            if (outcome.status === 'wasm-only' && outcome.code !== undefined) say(outcomeMessage(outcome.code));
            resolve(outcome);
          });
        },
        onCancel: function() { resolve({ status: 'cancelled' }); }
      });
    });
  }

  // ---- cards -------------------------------------------------------------------------------------------------------------

  function setBadge(node, badge) {
    var title = node.querySelector('.host-title');
    if (!title) return;
    var tag = title.querySelector('.host-transport-tag');
    if (!tag) {
      tag = document.createElement('span');
      tag.className = 'host-transport-tag';
      tag.setAttribute('data-i18n-skip', 'true');
      title.appendChild(tag);
    }
    if (tag.getAttribute('aria-label') === badge) return;
    tag.setAttribute('aria-label', badge);
    tag.textContent = '';
    badge.split(' · ').forEach(function(text) {
      var label = document.createElement('span');
      label.className = 'host-transport-label';
      label.textContent = text;
      tag.appendChild(label);
    });
  }

  // PC cards made by the WASM code get their badge from the shared list.
  function decorateHostCard(cardElement, wasmHost) {
    if (!cardElement || !wasmHost) return;
    var node = cardElement[0] || cardElement;
    var dual = typeof DualHostStore !== 'undefined'
      ? DualHostStore.upsertWasm({ serverUid: wasmHost.serverUid, hostname: wasmHost.hostname, address: wasmHost.address, httpPort: wasmHost.httpPort, paired: wasmHost.paired })
      : null;
    setBadge(node, dual ? dual.badge : 'WASM');
  }

  // A host that only speaks WebRTC is not an NvHTTP object, but its menu and card are built like a PC's, so styles and the
  // D-pad treat them alike.
  function rtcHost(entry) {
    return { serverUid: 'rtc-' + entry.webrtc.fingerprint.slice(0, 16), hostname: entry.hostname, address: entry.address, online: true, paired: true, webrtcOnly: true, dualId: entry.id, deviceKind: entry.deviceKind };
  }

  function buildCard(entry) {
    var host = rtcHost(entry);
    var card = document.createElement('div');
    card.id = 'host-container-' + host.serverUid;
    card.className = 'host-container mdl-card mdl-shadow--4dp webrtc-host-card';
    card.setAttribute('role', 'link');
    card.tabIndex = 0;
    card.setAttribute('aria-label', entry.hostname);
    card.setAttribute('data-webrtc-host', entry.id);
    var cell = document.createElement('div');
    cell.id = 'host-' + host.serverUid;
    cell.className = 'mdl-card__title mdl-card--expand';
    var title = document.createElement('div');
    title.className = 'host-title mdl-card__title-text';
    var text = document.createElement('span');
    text.className = 'host-text' + (entry.hostname.length <= 26 ? ' disable-animation' : '');
    text.textContent = entry.hostname;
    title.appendChild(text);
    cell.appendChild(title);
    var menu = document.createElement('div');
    menu.id = 'hostMenuButton-' + host.serverUid;
    menu.className = 'host-menu';
    menu.setAttribute('role', 'button');
    menu.tabIndex = 0;
    menu.setAttribute('aria-label', entry.hostname + ' menu');
    var status = document.createElement('i');
    status.id = 'host-status-' + host.serverUid;
    status.className = 'material-icons host-center-icon';
    card.appendChild(cell);
    card.appendChild(menu);
    card.appendChild(status);
    var hint = document.createElement('span');
    hint.className = 'host-wake-hint';
    hint.textContent = 'Paired';
    card.appendChild(hint);
    setBadge(card, entry.badge);
    card.onclick = function() { openWebRtcLibrary(DualHostStore.get(entry.id) || entry); };
    menu.onclick = function(event) {
      if (event && event.stopPropagation) event.stopPropagation();
      if (typeof hostMenuDialog === 'function') hostMenuDialog(rtcHost(DualHostStore.get(entry.id) || entry));
    };
    return card;
  }

  // Keeps the Hosts grid in step with the shared list: cards for WebRTC-only hosts, the badge of the others, nothing
  // for a host whose credential the TV no longer holds.
  function renderStoredWebRtcHosts(options) {
    if (typeof DualHostStore === 'undefined') return;
    linkStores();
    bindBadge();
    var grid = el('host-grid');
    if (!grid) return;
    var judge = options && typeof options.hasCredential === 'function' ? options.hasCredential : (runtime() ? hasCredential : null);
    if (judge) DualHostStore.reconcile(judge);
    var wanted = {};
    DualHostStore.list().forEach(function(entry) {
      if (entry.wasm) {
        var existing = el('host-container-' + entry.wasm.serverUid);
        if (existing) setBadge(existing, entry.badge);
        return;
      }
      if (!entry.webrtc) return;
      var id = 'host-container-rtc-' + entry.webrtc.fingerprint.slice(0, 16);
      wanted[id] = true;
      var current = el(id);
      if (current) {
        var name = current.querySelector('.host-text');
        if (name && name.textContent !== entry.hostname) name.textContent = entry.hostname;
        setBadge(current, entry.badge);
        return;
      }
      grid.appendChild(buildCard(entry));
    });
    grid.querySelectorAll('.webrtc-host-card').forEach(function(card) {
      if (!wanted[card.id]) card.remove();
    });
  }

  // ---- menus -------------------------------------------------------------------------------------------------------------

  function forgetAndRefresh(entryId) {
    DualHostStore.removeHost(entryId);
    renderStoredWebRtcHosts();
    // The card under the focus is gone: go back to the first one, as deleting a PC does.
    if (typeof Views !== 'undefined' && Views.Hosts && typeof Navigation !== 'undefined' && Navigation.isCurrent && Navigation.isCurrent(Views.Hosts)) {
      Views.Hosts.view.reset();
      Navigation.switch();
    }
  }

  // The menu of a card that only speaks WebRTC (hostMenuDialog shows it).
  function menuActionsFor(host) {
    linkStores();
    var entry = host && (host.webrtc ? host : (host.dualId ? DualHostStore.get(host.dualId) : null));
    if (!entry) return [];
    var key = (entry.hostname || 'host');
    return [
      { id: 'openWebRtc-' + key, class: 'host-menu-button', text: 'Open via WebRTC', action: function() { openWebRtcLibrary(entry); } },
      { id: 'forgetWebRtc-' + key, class: 'host-menu-button', text: 'Forget this host', action: function() { forgetAndRefresh(entry.id); } }
    ];
  }

  // The owner deleted a PC the WASM way: its WASM side goes, a WebRTC side keeps its own card and credential.
  function onWasmHostRemoved(wasmHost) {
    linkStores();
    if (typeof DualHostStore === 'undefined' || !wasmHost) return;
    var dual = DualHostStore.list().find(function(h) { return h.wasm && h.wasm.serverUid === wasmHost.serverUid; });
    if (dual) DualHostStore.removeTransport(dual.id, 'wasm');
    renderStoredWebRtcHosts();
  }

  // "Delete all hosts" empties the grid, WebRTC hosts included (their credentials go with them).
  function onAllHostsRemoved() {
    linkStores();
    if (typeof DualHostStore === 'undefined') return;
    DualHostStore.list().forEach(function(entry) { DualHostStore.removeHost(entry.id); });
    renderStoredWebRtcHosts();
  }

  function count() {
    return typeof DualHostStore === 'undefined' ? 0 : DualHostStore.list().filter(function(h) { return !h.wasm && h.webrtc; }).length;
  }

  // Extra items on the menu of a WASM PC card.
  function extraHostMenuActions(wasmHost) {
    linkStores();
    if (!wasmHost || typeof DualHostStore === 'undefined') return [];
    var dual = DualHostStore.list().find(function(h) { return h.wasm && h.wasm.serverUid === wasmHost.serverUid; });
    var key = wasmHost.hostname;
    if (dual && dual.webrtc) {
      return [
        { id: 'openWebRtc-' + key, class: 'host-menu-button', text: 'Open via WebRTC', action: function() { openWebRtcLibrary(dual); } },
        { id: 'removeWebRtc-' + key, class: 'host-menu-button', text: 'Remove WebRTC', action: function() { DualHostStore.removeTransport(dual.id, 'webrtc'); renderStoredWebRtcHosts(); } }
      ];
    }
    if (!wasmHost.address) return [];
    return [{
      id: 'addWebRtcSync-' + key, class: 'host-menu-button', text: 'Add WebRTC sync',
      action: function() {
        probeForAddHost(wasmHost.address, wasmHost.rtcPort || 8000).then(function(found) {
          if (!found) { say(tr('No WebRTC gateway was found on this PC.')); return; }
          pairWebRtc({ address: found.address, port: found.port, name: found.name, expectedFingerprint: found.fingerprint,
            wasmUid: found.deviceKind === 'pc' && dual && dual.wasm.paired ? dual.wasm.serverUid : null });
        });
      }
    }];
  }

  // ---- Find PCs: gateways on the TV's own network ------------------------------------------------------------------

  var discovered = [];
  var activeDiscovery = null;
  var discoveryNetwork = null;

  function cancelDiscovery() {
    if (!activeDiscovery) return;
    var controller = activeDiscovery;
    activeDiscovery = null;
    controller.cancel();
  }

  function foundCardId(host) { return 'host-container-found-' + host.fingerprint.slice(0, 16); }

  function buildFoundCard(id) {
    var card = document.createElement('div');
    card.id = id;
    card.className = 'host-container mdl-card mdl-shadow--4dp webrtc-found-card';
    card.setAttribute('role', 'link');
    card.tabIndex = 0;
    var cell = document.createElement('div');
    cell.className = 'mdl-card__title mdl-card--expand';
    var title = document.createElement('div');
    title.className = 'host-title mdl-card__title-text';
    var text = document.createElement('span');
    text.className = 'host-text disable-animation';
    title.appendChild(text);
    cell.appendChild(title);
    var status = document.createElement('i');
    status.className = 'material-icons host-center-icon';
    card.appendChild(cell);
    card.appendChild(status);
    var hint = document.createElement('span');
    hint.className = 'host-wake-hint';
    hint.textContent = 'Found · Pair';
    card.appendChild(hint);
    return card;
  }

  function renderDiscovered() {
    var grid = el('host-grid');
    if (!grid) return;
    var view = typeof Views !== 'undefined' && Views.Hosts && Views.Hosts.view;
    var selected = view && grid.children[view.index];
    var wanted = {};
    discovered.forEach(function(host) {
      var id = foundCardId(host);
      wanted[id] = true;
      // Keep the DOM node and focus, but always pair with the latest endpoint.
      var existing = el(id);
      var card = existing || buildFoundCard(id);
      card.setAttribute('aria-label', host.name);
      card.querySelector('.host-text').textContent = host.name;
      setBadge(card, 'WebRTC');
      card.onclick = function() {
        pairWebRtc({ address: host.host, port: host.port, name: host.name, expectedFingerprint: host.fingerprint,
          greeting: Object.assign({address: host.host}, host) }).then(function(result) {
          if (result && result.status === 'paired') {
            discovered = discovered.filter(function(item) { return item.fingerprint !== host.fingerprint; });
            renderDiscovered();
          }
        });
      };
      if (!existing) grid.appendChild(card);
    });
    grid.querySelectorAll('.webrtc-found-card').forEach(function(card) { if (!wanted[card.id]) card.remove(); });
    if (selected && grid.children[view.index] !== selected) {
      var index = Array.prototype.indexOf.call(grid.children, selected);
      view.index = Math.max(0, index);
      if (index < 0 && grid.children.length && typeof Navigation !== 'undefined' && Navigation.isCurrent(Views.Hosts)) {
        grid.children[0].classList.add('hovered');
        if (Navigation.switch) Navigation.switch();
      }
    }
  }

  // Looks for gateways on the TV's network. Ones already paired are only brought up to date (a PC that moved keeps its card
  // and its credential, at its new address); new ones appear as cards to pair. Resolves with how many new ones were found.
  function discoverGateways(options) {
    var rt = runtime();
    if (!rt || typeof DualHostStore === 'undefined') return Promise.resolve(0);
    cancelDiscovery();
    var network = options && options.network;
    if (!network) {
      if (!discoveryNetwork) discoveryNetwork = new rt.LanDiscovery.NativeGatewayDiscovery();
      network = discoveryNetwork;
    }
    var networkInfo = (options && options.networkInfo) || rt.tvNetworkInfo;
    var responding = new Set();
    var processed = {};
    var fresh = {};
    var automatic = options && options.automatic;
    var previous = automatic ? discovered : [];
    var controller = new rt.DiscoveryController.DiscoveryController(network, function() {
      return Promise.resolve(networkInfo()).then(function(info) {
        return Object.assign({}, info, { known: DualHostStore.list().filter(function(entry) { return !!entry.webrtc; })
          .map(function(entry) { return { host: entry.webrtc.address, port: entry.webrtc.port }; }) });
      });
    }, function() { return !inGame() && !(document && document.hidden); }, {
      onState: function(state) {
        if (activeDiscovery !== controller) return;
        update(state.hosts || [], state.state === 'failed' ? undefined : state.complete);
        if (options && typeof options.onProgress === 'function') {
          options.onProgress({ count: discovered.length, phase: state.phase, complete: state.complete, code: state.code });
        }
      }
    });
    function update(hosts, complete) {
      var changed = false;
      hosts.forEach(function(host) {
        if (!host.fingerprint || host.deviceKind === 'android') return;
        // A fingerprint is the identity; repeated replies (including from a second stage) do not duplicate cards.
        var key = host.fingerprint + ':' + host.host + ':' + host.port;
        if (processed[key]) return;
        processed[key] = true;
        var known = DualHostStore.list().some(function(entry) { return entry.webrtc && entry.webrtc.fingerprint === host.fingerprint; });
        if (known) {
          responding.add(host.fingerprint);
          DualHostStore.updateAddress(host.fingerprint, host.host, host.port);
          try {
            var saved = trust().load(host.fingerprint);
            if (saved && (saved.host !== host.host || saved.port !== host.port)) trust().save({ host: host.host, port: host.port, fingerprint: saved.fingerprint, deviceId: saved.deviceId, token: saved.token });
          } catch (e) {}
          delete fresh[host.fingerprint];
        } else {
          fresh[host.fingerprint] = host;
        }
        changed = true;
      });
      if (complete !== undefined || changed) DualHostStore.list().forEach(function(entry) {
        if (!entry.webrtc || entry.wasm) return;
        var fingerprint = entry.webrtc.fingerprint;
        var card = el('host-container-rtc-' + fingerprint.slice(0,16));
        var hint = card && card.querySelector('.host-wake-hint');
        if (hint && (complete === true || responding.has(fingerprint)))
          hint.textContent = responding.has(fingerprint) ? 'Online' : 'Paired · Offline';
      });
      if (!changed && !(previous.length && complete !== undefined)) return;
      // Preserve cards during progress. A partial sweep may have skipped a PC,
      // so allow it one missed sweep before expiring its unpaired suggestion.
      var visible = Object.assign({}, fresh);
      previous.forEach(function(host) {
        if (visible[host.fingerprint] || complete === true) return;
        if (complete === undefined) visible[host.fingerprint] = host;
        else if (!host.missed) visible[host.fingerprint] = Object.assign({}, host, {missed: true});
      });
      discovered = Object.keys(visible).map(function(fingerprint) { return visible[fingerprint]; })
        .filter(function(host) { return !DualHostStore.list().some(function(entry) { return entry.webrtc && entry.webrtc.fingerprint === host.fingerprint; }); });
      renderDiscovered();
      renderStoredWebRtcHosts();
    }
    activeDiscovery = controller;
    if (!automatic) {
      discovered = [];
      renderDiscovered();
    }
    return Promise.resolve(controller.search()).then(function() {
      if (activeDiscovery !== controller) return 0;
      activeDiscovery = null;
      return discovered.length;
    }, function() {
      if (activeDiscovery === controller) activeDiscovery = null;
      return 0;
    });
  }

  // ---- the Library and the stream ---------------------------------------------------------------------------------------

  // A gateway that did not answer may only have moved: the scan finds it by its fingerprint and the card, the credential and the
  // host object follow it; `done` runs when its address changed so the Library asks again.
  function followMovedHost(host, done) {
    var before = host.address;
    var reported = false;
    function report() {
      var entry = DualHostStore.get(host.dualId);
      if (!reported && entry && entry.webrtc && entry.webrtc.address !== before && typeof done === 'function') {
        reported = true;
        done();
      }
    }
    return discoverGateways({ onProgress: report }).then(report);
  }

  // Settings that only the WASM path honours (frame pacing, game mode, audio jitter) are marked while a WebRTC host is open.
  function applySettingsModeBadges(transport) {
    var isWebRtc = transport === 'webrtc';
    ['framePacingMenu', 'gameModeMenu', 'audioJitterMenu'].forEach(function(menuId) {
      var container = el(menuId);
      if (!container) return;
      var existing = container.querySelector('.wasm-only-setting-note');
      if (isWebRtc && !existing) {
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

  // The badge on a PC that has both protocols switches the Library to the other one (the previous Library is left first).
  function switchTransport() {
    if (typeof TransportRouter === 'undefined' || inGame()) return Promise.resolve(false);
    var card = TransportRouter.host();
    if (!card || !card.canSwitch) return Promise.resolve(false);
    if (TransportRouter.current() === 'wasm') {
      var current = DualHostStore.get(card.id) || card;
      return openWebRtcLibrary(current);
    }
    var wasmHost = typeof hosts !== 'undefined' && card.wasm ? hosts[card.wasm.serverUid] : null;
    if (!wasmHost || typeof showApps !== 'function') return Promise.resolve(false);
    return Promise.resolve(showApps(wasmHost)).then(function() { return true; }, function() { return false; });
  }

  function bindBadge() {
    var badge = el('transportBadge');
    if (badge && !badge.__vibelightBound) {
      badge.__vibelightBound = true;
      badge.onclick = function() { switchTransport(); };
    }
  }

  var hostsByFingerprint = {};
  var session = null, androidSession = false;

  function hostFor(card) {
    var fingerprint = card.webrtc.fingerprint;
    linkStores();
    var existing = hostsByFingerprint[fingerprint];
    if (existing) {
      existing.hostname = card.hostname;
      existing.address = card.webrtc.address;
      existing.port = card.webrtc.port;
      existing.deviceKind = card.deviceKind;
      existing.dualId = card.id;
      return existing;
    }
    var host = WebRtcHost.create({ runtime: runtime(), trust: trust(), store: DualHostStore, storage: localStorage, entry: card });
    host.reviewAndroid = function(id, answer) { return reviewAndroid(host, id, answer); };
    host.play = function(numericId, audioReady, approved) { return playOn(host, numericId, approved); };
    hostsByFingerprint[fingerprint] = host;
    return host;
  }

  // Reopen only a currently paired gateway, never a stale cached address or credential.
  function preferredHost(uid) {
    if (!enabled() || typeof WebRtcHost === 'undefined') return null;
    var paired = DualHostStore.list().filter(function(card) {
      return card.webrtc && hasCredential(card.webrtc.fingerprint);
    });
    if (uid === null) return paired.length === 1 ? hostFor(paired[0]) : null;
    var matches = paired.filter(function(card) {
      return uid === 'rtc-' + card.webrtc.fingerprint.slice(0, 16);
    });
    return matches.length === 1 ? hostFor(matches[0]) : null;
  }

  // Opens the Library on a WebRTC host exactly as on a PC: the Library asks the host for its games and covers.
  function openWebRtcLibrary(card) {
    if (!enabled() || !card || !card.webrtc || card.webrtc.deviceKind === 'android' || typeof ConsoleLibrary === 'undefined' || typeof WebRtcHost === 'undefined') return Promise.resolve(false);
    if (inGame() || (typeof isDialogOpen !== 'undefined' && isDialogOpen === true)) return Promise.resolve(false);
    var host = hostFor(card);
    if (typeof Navigation !== 'undefined' && typeof Views !== 'undefined') Navigation.push(Views.Apps);
    var opened = typeof showApps === 'function' ? showApps(host) : ConsoleLibrary.open(host);
    return Promise.resolve(opened).then(function() {
      if (typeof Navigation !== 'undefined' && typeof Views !== 'undefined' && ConsoleLibrary.visible() &&
          (typeof isDialogOpen === 'undefined' || !isDialogOpen) && (!Navigation.isCurrent || !Navigation.isCurrent(Views.AppsNav))) Navigation.change(Views.Apps);
      return true;
    }, function() { return false; });
  }

  // The screen while a WebRTC stream owns it: what showStreamMode does for a WASM stream, without the WASM parts.
  function enterStreamScreen() {
    if (typeof stopSubnetScanner === 'function') stopSubnetScanner();
    ConsoleLibrary.suspend();
    var header = el('main-header');
    if (header) header.style.display = 'none';
    var content = el('main-content');
    if (content && content.children) {
      Array.prototype.forEach.call(content.children, function(child) {
        if (child.id === 'webrtcVideo') child.style.display = '';
        else if (child.id !== 'listener' && child.id !== 'loadingSpinner') child.style.display = 'none';
      });
    }
    isInGame = true;
    if (document.body && document.body.classList) document.body.classList.add('webrtc-stream');
    if (typeof stopPollingHosts === 'function') stopPollingHosts();
    if (typeof WakeHost !== 'undefined' && WakeHost.cancel) WakeHost.cancel();
    if (typeof Controller !== 'undefined' && Controller.stopWatching) Controller.stopWatching();
    if (typeof Navigation !== 'undefined' && Navigation.stop) Navigation.stop();
  }

  function leaveStreamScreen(host) {
    var video = el('webrtcVideo');
    if (video) video.hidden = true;
    if (document.body && document.body.classList) document.body.classList.remove('webrtc-stream');
    if (typeof StreamStartup !== 'undefined' && StreamStartup.active()) StreamStartup.finish();
    if (typeof AppLifecycle !== 'undefined' && AppLifecycle.deferMenu(host)) return;
    isInGame = false;
    if (typeof showAppsMode === 'function') showAppsMode();
    return typeof showApps === 'function' ? showApps(host) : ConsoleLibrary.open(host);
  }

  function sessionFor(host, initialNotice) {
    if (session) return session;
    var notices = initialNotice ? [initialNotice] : [];
    session = WebRtcSession.create({
      runtime: runtime(), video: el('webrtcVideo'), storage: localStorage, document: document,
      onState: function(state) {
        if (state === 'streaming' && host.deviceKind === 'android') host.captureRequired = false;
        if (typeof StreamStartup === 'undefined' || !StreamStartup.active()) return;
        if (state === 'streaming') {
          StreamStartup.finish();
          if (notices.length) say(tr(notices.join(' · ')));
        } else if (state === 'connecting') StreamStartup.stage(notices.length ? notices.join(' · ') : 'Starting video and audio...');
      },
      onNotice: function(message) {
        if (notices.indexOf(message) === -1) notices.push(message);
        say(tr(message));
      },
      onStatus: function(message) { say(tr(message)); },
      onError: function(message, problem) {
        if (host.deviceKind === 'android' && message === 'Allow screen capture on the phone, then start again')
          host.captureRequired = true;
        if (typeof StreamStartup !== 'undefined' && StreamStartup.active()) StreamStartup.finish();
        if (problem) say(tr('The chosen {0} cannot be streamed over WebRTC. Change it in Settings.').replace('{0}', tr(problem)));
        else say(tr(String(message)));
      },
      onEnded: function() {
        var ended = host;
        session = null;
        leaveStreamScreen(ended);
      }
    });
    return session;
  }

  // The Library's Play on a WebRTC host: the settings of the TV (and the PC's or game's profile, as for WASM) go to the host.
  function launchSettings(host, numericId) {
    var current = typeof currentWebRtcSettings === 'function' ? currentWebRtcSettings() :
      (typeof currentStreamSettings === 'function' ? currentStreamSettings() : null);
    if (!current) return null;
    var profile = typeof effectiveStreamProfile === 'function' ? effectiveStreamProfile(host, numericId, current) : null;
    return Object.assign({}, current, profile && profile.values);
  }

  function reviewAndroid(host, id, answer) {
    var gateway = host.gateway(), prefs = runtime().Preferences;
    var current = launchSettings(host, id);
    if (!gateway || !gateway.ready || !current) return false;
    var caps = gateway.capabilities;
    var plan = WebRtcSession.androidPlan(current, caps, prefs.defaults);
    if (!plan.problem && !plan.notice && !WebRtcSession.problemWith(current, prefs)) return false;
    var values = WebRtcSession.androidAlternative(current, caps, prefs);
    var lines = [], actions = [], settled = false;
    function option(key, label, value) {
      actions.push({id:key, label:tr(label), onClick:function() {
        if (settled) return;
        settled = true;
        closeDialog();
        answer(value);
      }});
    }
    if (values) {
      var fields = {resolution:'Resolution',frameRate:'Frame rate',codec:'Video codec',hdr:'HDR',audio:'Audio',
        bitrate:'Bitrate',fullRange:'Full range',playHostAudio:'Play audio on phone',optimizeGames:'Optimize games'};
      function display(key, value) {
        if (typeof value === 'boolean') return tr(value ? 'On' : 'Off');
        if (key === 'resolution') return value.replace(':','×');
        if (key === 'audio') return tr({'51Surround':'5.1','71Surround':'7.1'}[value] || value);
        return value + (key === 'frameRate' ? ' FPS' : key === 'bitrate' ? ' Mbps' : '');
      }
      Object.keys(fields).forEach(function(key) {
        if (String(current[key]) !== String(values[key])) lines.push(tr(fields[key]) + '   ' +
          display(key,current[key]) + ' → ' + display(key,values[key]));
      });
      option('androidOnce','Use once',values);
    } else lines.push(tr(plan.problem || 'No compatible settings available.'));
    option('androidEdit','Edit profile','edit');
    option('dualPairCancel','Cancel',null);
    return show({title:tr('Android stream settings'),lines:lines,actions:actions});
  }

  function playOn(host, numericId, approved) {
    var appId = host.appIdFor(Number(numericId));
    if (appId === null) {
      say(tr(host.deviceKind === 'android' ? 'This app is no longer available on the phone.' : 'This game is no longer available on the host.'));
      return Promise.resolve({ status: 'failed' });
    }
    var current = approved || launchSettings(host, numericId);
    if (!current) return Promise.resolve({ status: 'failed' });
    // Everything that can be refused before the screen changes hands is checked first: the Library stays where it is.
    var problem = WebRtcSession.problemWith(current, runtime().Preferences);
    if (problem) {
      say(tr('The chosen {0} cannot be streamed over WebRTC. Change it in Settings.').replace('{0}', tr(problem)));
      return Promise.resolve({ status: 'failed', problem: problem });
    }
    var gateway = host.gateway();
    if (!gateway || !gateway.ready) {
      say(tr(host.deviceKind === 'android' ? 'Phone unavailable. Check the host on your phone and refresh apps.' :
        'Not connected to this host. Use Refresh PC and library.'));
      return Promise.resolve({ status: 'failed' });
    }
    var notice = null;
    if (host.deviceKind === 'android') {
      var plan = WebRtcSession.androidPlan(current, gateway.capabilities, runtime().Preferences.defaults);
      if (plan.notice && !plan.problem) {
        say(tr('Check the Android stream settings and try again.'));
        return Promise.resolve({status:'failed'});
      }
      if (plan.problem) { say(tr(plan.problem)); return Promise.resolve({status:'failed', problem:plan.problem}); }
      current = plan.values; notice = plan.notice;
    }
    session = null;
    androidSession = host.deviceKind === 'android';
    var run = sessionFor(host, notice);
    enterStreamScreen();
    if (typeof StreamStartup !== 'undefined') {
      StreamStartup.begin(host, function() { run.stop(); });
      StreamStartup.external();
      StreamStartup.stage(notice || (androidSession ? 'Starting phone stream...' : 'Starting the game on the PC...'));
    }
    return run.start(host, appId, current);
  }

  function stopWebRtcStream() {
    return !!session && session.stop();
  }

  return {
    enabled: enabled,
    probeForAddHost: probeForAddHost,
    routeAddHost: routeAddHost,
    pairWebRtc: pairWebRtc,
    openDualModeDialog: openDualModeDialog,
    decorateHostCard: decorateHostCard,
    renderStoredWebRtcHosts: renderStoredWebRtcHosts,
    menuActionsFor: menuActionsFor,
    extraHostMenuActions: extraHostMenuActions,
    openWebRtcLibrary: openWebRtcLibrary,
    preferredHost: preferredHost,
    switchTransport: switchTransport,
    applySettingsModeBadges: applySettingsModeBadges,
    bindBadge: bindBadge,
    stopWebRtcStream: stopWebRtcStream,
    streamPending: function() { return !!session && session.pending(); },
    streamEnding: function() { return !!session && session.ending(); },
    endWebRtcHostGame: function() { return !!session && session.endHostGame(); },
    suppressStreamInput: function(on) { if (session) session.suppressInput(on); },
    sendStreamInput: function(message) { if (!session) throw new Error('No active stream'); session.sendInput(message); },
    toggleStreamStats: function() { return !!session && session.toggleStats(); },
    streamStatsVisible: function() { return !!session && session.statsVisible(); },
    streamStatsRecording: function() { return !!session && session.statsRecording(); },
    suspendWebRtcStream: function() { if (session) session.suspend(); },
    androidSession: function() { return androidSession; },
    streamActive: function() { return !!session && session.active(); },
    discoverGateways: discoverGateways,
    cancelDiscovery: cancelDiscovery,
    followMovedHost: followMovedHost,
    onWasmHostRemoved: onWasmHostRemoved,
    onAllHostsRemoved: onAllHostsRemoved,
    count: count,
    __setFlowForTest: setFlowForTest
  };
})();
