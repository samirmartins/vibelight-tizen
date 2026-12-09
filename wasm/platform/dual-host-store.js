// Unified 1-card-per-PC host registry combining WASM and WebRTC transports.
// Preserves all existing v5.0.1 WASM storage keys untouched; zero timers or network calls.
var DualHostStore = (function() {
  'use strict';
  var STORAGE_KEY = 'vibelight.dual-hosts.v1';
  var state = { version: 1, hosts: [] };

  function load() {
    try {
      var raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
      var parsed = raw ? JSON.parse(raw) : null;
      if (parsed && parsed.version === 1 && Array.isArray(parsed.hosts)) {
        state = { version: 1, hosts: parsed.hosts.filter(function(h) { return h && typeof h === 'object' && h.id; }) };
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

  function findMatch(opts) {
    var addr = normAddr(opts.address);
    for (var i = 0; i < state.hosts.length; i++) {
      var h = state.hosts[i];
      if (opts.serverUid && h.wasm && h.wasm.serverUid === opts.serverUid) return h;
      if (opts.gatewayId && h.webrtc && h.webrtc.gatewayId === opts.gatewayId) return h;
      if (addr && normAddr(h.address) === addr) return h;
    }
    return null;
  }

  function upsertWasm(record) {
    if (!record || !record.serverUid) return null;
    var entry = findMatch({ serverUid: record.serverUid, address: record.address });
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
    if (!record || !record.gatewayId) return null;
    var entry = findMatch({ gatewayId: record.gatewayId, address: record.address });
    if (!entry) {
      entry = { id: 'host-' + record.gatewayId, hostname: record.hostname || 'PC', address: record.address || '', wasm: null, webrtc: null };
      state.hosts.push(entry);
    }
    entry.webrtc = {
      gatewayId: String(record.gatewayId),
      hostname: String(record.hostname || entry.hostname || 'PC'),
      address: String(record.address || entry.address || ''),
      port: Number(record.port) || 8000,
      deviceKind: record.deviceKind === 'android' ? 'android' : 'pc',
      fingerprint: record.fingerprint ? String(record.fingerprint) : '',
      paired: !!record.paired
    };
    if (record.hostname) entry.hostname = String(record.hostname);
    if (record.address) entry.address = String(record.address);
    save();
    return decorate(entry);
  }

  function removeTransport(hostId, transport) {
    for (var i = 0; i < state.hosts.length; i++) {
      if (state.hosts[i].id !== hostId) continue;
      if (transport === 'wasm') state.hosts[i].wasm = null;
      else if (transport === 'webrtc') state.hosts[i].webrtc = null;
      if (!state.hosts[i].wasm && !state.hosts[i].webrtc) state.hosts.splice(i, 1);
      save();
      return true;
    }
    return false;
  }

  function removeHost(hostId) {
    var before = state.hosts.length;
    state.hosts = state.hosts.filter(function(h) { return h.id !== hostId; });
    if (state.hosts.length !== before) { save(); return true; }
    return false;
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

  return {
    STORAGE_KEY: STORAGE_KEY,
    list: list,
    get: get,
    upsertWasm: upsertWasm,
    upsertWebRtc: upsertWebRtc,
    removeTransport: removeTransport,
    removeHost: removeHost
  };
})();
