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

  function normAddr(addr) {
    return String(addr || '').trim().toLowerCase();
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

  // The same machine is found by identity first. By address only to join the two transports of one PC: an address that
  // already has a gateway never swallows another gateway (an IP can change hands).
  function findMatch(opts) {
    var addr = normAddr(opts.address);
    var i, h;
    for (i = 0; i < state.hosts.length; i++) {
      h = state.hosts[i];
      if (opts.fingerprint && h.webrtc && h.webrtc.fingerprint === opts.fingerprint) return h;
      if (opts.serverUid && h.wasm && h.wasm.serverUid === opts.serverUid) return h;
    }
    if (!addr) return null;
    for (i = 0; i < state.hosts.length; i++) {
      h = state.hosts[i];
      if (normAddr(h.address) !== addr) continue;
      if (opts.transport === 'webrtc' && !h.webrtc) return h;
      if (opts.transport === 'wasm' && !h.wasm) return h;
    }
    return null;
  }

  function upsertWasm(record) {
    if (!record || !record.serverUid) return null;
    var entry = findMatch({ serverUid: record.serverUid, address: record.address, transport: 'wasm' });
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
    var entry = findMatch({ fingerprint: record.fingerprint, address: record.address, transport: 'webrtc' });
    if (!entry) {
      entry = { id: 'host-' + record.fingerprint.slice(0, 16), hostname: record.hostname || 'PC', address: record.address || '', wasm: null, webrtc: null };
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
    if (record.hostname) entry.hostname = String(record.hostname);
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
      if (transport === 'wasm') state.hosts[i].wasm = null;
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
