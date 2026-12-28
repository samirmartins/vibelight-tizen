// Unified 1-card-per-PC host registry combining WASM and WebRTC transports.
// Preserves all existing v5.0.1 WASM storage keys untouched; zero timers or network calls.
// A WebRTC gateway is identified by its fingerprint (what the TV pins), never by its address; its credential lives in the
// engine's own trust store, so nothing secret is kept here.
var DualHostStore = (function() {
  'use strict';
  var STORAGE_KEY = 'vibelight.dual-hosts.v1';
  var FINGERPRINT = /^[0-9a-f]{64}$/;
  var state = { version: 1, hosts: [] };

  function load() {
    try {
      var raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
      var parsed = raw ? JSON.parse(raw) : null;
      if (parsed && parsed.version === 1 && Array.isArray(parsed.hosts)) {
        state = { version: 1, hosts: parsed.hosts.filter(function(h) { return h && typeof h === 'object' && h.id; }) };
        // Entries made before the fingerprint identity had only an invented id and never held a credential: they cannot work.
        state.hosts.forEach(function(h) {
          if (h.webrtc && !FINGERPRINT.test(String(h.webrtc.fingerprint || ''))) h.webrtc = null;
        });
        state.hosts = state.hosts.filter(function(h) { return h.wasm || h.webrtc; });
        // Candidates previously grouped by IP alone. Split unproven links without revoking either pairing.
        var detached = [], renamed = false;
        state.hosts.forEach(function(h) {
          if (!h.wasm && h.webrtc) {
            var id = 'gateway-' + h.webrtc.fingerprint;
            if (h.id !== id) { h.id = id; renamed = true; }
            return;
          }
          if (!h.wasm || !h.webrtc) return;
          if (h.webrtc.deviceKind !== 'android' && h.webrtc.wasmUid === h.wasm.serverUid) return;
          detached.push(gatewayEntry(h.webrtc));
          delete h.webrtc.wasmUid;
          h.webrtc = null;
          h.hostname = h.wasm.hostname;
          h.address = h.wasm.address;
        });
        if (detached.length) state.hosts = state.hosts.concat(detached);
        if (detached.length || renamed) save();
      }
    } catch (e) {
      state = { version: 1, hosts: [] };
    }
  }

  function save() {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      }
    } catch (e) {}
  }

  function gatewayEntry(record) {
    var rtc = Object.assign({}, record);
    delete rtc.wasmUid;
    return { id: 'gateway-' + rtc.fingerprint, hostname: rtc.hostname || 'PC', address: rtc.address || '', wasm: null, webrtc: rtc };
  }

  function badgeFor(entry) {
    var hasWasm = !!entry.wasm;
    var hasRtc = !!entry.webrtc;
    if (hasWasm && hasRtc) return 'WASM · WebRTC';
    if (hasRtc) return entry.webrtc.deviceKind === 'android' ? 'Android · WebRTC' : 'WebRTC';
    return 'WASM';
  }

  function decorate(entry) {
    var hasWasm = !!entry.wasm;
    var hasRtc = !!entry.webrtc;
    return {
      id: entry.id,
      hostname: entry.hostname || (entry.wasm && entry.wasm.hostname) || (entry.webrtc && entry.webrtc.hostname) || 'PC',
      address: entry.address || (entry.wasm && entry.wasm.address) || (entry.webrtc && entry.webrtc.address) || '',
      wasm: entry.wasm ? Object.assign({}, entry.wasm) : null,
      webrtc: entry.webrtc ? Object.assign({}, entry.webrtc) : null,
      deviceKind: entry.webrtc && entry.webrtc.deviceKind === 'android' ? 'android' : 'pc',
      badge: badgeFor(entry),
      defaultTransport: hasWasm ? 'wasm' : 'webrtc',
      canSwitch: hasWasm && hasRtc
    };
  }

  // Each protocol has its own identity. A shared address is never an association.
  function findMatch(opts) {
    return state.hosts.find(function(h) {
      return (opts.fingerprint && h.webrtc && h.webrtc.fingerprint === opts.fingerprint) ||
        (opts.serverUid && h.wasm && h.wasm.serverUid === opts.serverUid);
    }) || null;
  }

  function upsertWasm(record) {
    if (!record || !record.serverUid) return null;
    var entry = findMatch({ serverUid: String(record.serverUid) });
    if (!entry) {
      entry = { id: 'host-' + record.serverUid, hostname: record.hostname || 'PC', address: record.address || '', wasm: null, webrtc: null };
      state.hosts.push(entry);
    }
    entry.wasm = {
      serverUid: String(record.serverUid),
      hostname: String(record.hostname || entry.hostname || 'PC'),
      address: String(record.address || entry.address || ''),
      httpPort: Number(record.httpPort) || 47989,
      paired: !!record.paired
    };
    if (record.hostname) entry.hostname = String(record.hostname);
    if (record.address) entry.address = String(record.address);
    save();
    return decorate(entry);
  }

  function upsertWebRtc(record) {
    if (!record || !FINGERPRINT.test(String(record.fingerprint || ''))) return null;
    var entry = findMatch({ fingerprint: record.fingerprint });
    // Only a successful explicit PC pairing can supply this WASM identity; never steal another link.
    var linked = record.deviceKind !== 'android' && record.paired && record.wasmUid ?
      findMatch({ serverUid: String(record.wasmUid) }) : null;
    if (linked && linked.wasm.paired && (!linked.webrtc || linked === entry) && (!entry || !entry.wasm || entry === linked)) {
      if (entry && entry !== linked) state.hosts.splice(state.hosts.indexOf(entry), 1);
      entry = linked;
    }
    if (entry && entry.wasm && record.deviceKind === 'android') {
      // A re-pair that identifies an Android gateway must not retain the PC association.
      entry.webrtc = null;
      entry.hostname = entry.wasm.hostname;
      entry.address = entry.wasm.address;
      entry = null;
    }
    if (!entry) {
      entry = gatewayEntry(record);
      state.hosts.push(entry);
    }
    entry.webrtc = {
      fingerprint: String(record.fingerprint),
      hostname: String(record.hostname || entry.hostname || 'PC'),
      address: String(record.address || entry.address || ''),
      port: Number(record.port) || 8000,
      deviceKind: record.deviceKind === 'android' ? 'android' : 'pc',
      paired: !!record.paired
    };
    if (entry.wasm) entry.webrtc.wasmUid = entry.wasm.serverUid;
    if (record.hostname && !entry.wasm) entry.hostname = String(record.hostname);
    if (record.address && !entry.wasm) entry.address = String(record.address);
    save();
    return decorate(entry);
  }

  // The gateway answered from somewhere else (the router gave the PC a new address): same card, new place.
  function updateAddress(fingerprint, address, port) {
    for (var i = 0; i < state.hosts.length; i++) {
      var h = state.hosts[i];
      if (!h.webrtc || h.webrtc.fingerprint !== fingerprint || !address) continue;
      h.webrtc.address = String(address);
      if (Number(port) > 0) h.webrtc.port = Number(port);
      if (!h.wasm) h.address = String(address);
      save();
      return true;
    }
    return false;
  }

  function forget(webrtc) {
    if (webrtc && typeof api.onForgetWebRtc === 'function') {
      try { api.onForgetWebRtc(webrtc.fingerprint); } catch (e) {}
    }
  }

  function removeTransport(hostId, transport) {
    for (var i = 0; i < state.hosts.length; i++) {
      if (state.hosts[i].id !== hostId) continue;
      if (transport === 'wasm') {
        state.hosts[i].wasm = null;
        if (state.hosts[i].webrtc) {
          delete state.hosts[i].webrtc.wasmUid;
          state.hosts[i].id = 'gateway-' + state.hosts[i].webrtc.fingerprint;
          state.hosts[i].hostname = state.hosts[i].webrtc.hostname;
          state.hosts[i].address = state.hosts[i].webrtc.address;
        }
      }
      else if (transport === 'webrtc') { forget(state.hosts[i].webrtc); state.hosts[i].webrtc = null; }
      if (!state.hosts[i].wasm && !state.hosts[i].webrtc) state.hosts.splice(i, 1);
      save();
      return true;
    }
    return false;
  }

  function removeHost(hostId) {
    var removed = state.hosts.filter(function(h) { return h.id === hostId; });
    if (!removed.length) return false;
    removed.forEach(function(h) { forget(h.webrtc); });
    state.hosts = state.hosts.filter(function(h) { return h.id !== hostId; });
    save();
    return true;
  }

  // A WebRTC side only means something while the TV still holds its credential; the engine's trust store is the judge.
  function reconcile(hasCredential) {
    var changed = false;
    state.hosts.forEach(function(h) {
      if (h.webrtc && !hasCredential(h.webrtc.fingerprint)) { h.webrtc = null; changed = true; }
    });
    var before = state.hosts.length;
    state.hosts = state.hosts.filter(function(h) { return h.wasm || h.webrtc; });
    if (changed || state.hosts.length !== before) save();
    return changed;
  }

  function get(hostId) {
    for (var i = 0; i < state.hosts.length; i++) {
      if (state.hosts[i].id === hostId) return decorate(state.hosts[i]);
    }
    return null;
  }

  function list() {
    return state.hosts.map(decorate);
  }

  load();

  var api = {
    STORAGE_KEY: STORAGE_KEY,
    list: list,
    get: get,
    upsertWasm: upsertWasm,
    upsertWebRtc: upsertWebRtc,
    updateAddress: updateAddress,
    removeTransport: removeTransport,
    removeHost: removeHost,
    reconcile: reconcile,
    // Set by the bridge: forgets the engine's credential for a gateway that is no longer listed.
    onForgetWebRtc: null
  };
  return api;
})();
