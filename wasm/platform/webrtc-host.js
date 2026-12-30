// A paired WebRTC host as the Library sees any PC: the same small surface a WASM host has (online, paired, connect, games
// list, covers), over the engine's GatewayClient. The Library keeps numeric ids; a gateway's ids are strings (a package name),
// so each host has a stable table from one to the other, saved with the TV's settings.
// No timers, no sockets until connect(); close() releases them.
var WebRtcHost = (function() {
  'use strict';
  var IDS_KEY = 'vibelight.webrtc.appids.v1';
  var MAX_IDS = 1024;

  function readTables(storage) {
    try {
      var parsed = JSON.parse(storage.getItem(IDS_KEY) || 'null');
      if (parsed && parsed.version === 1 && parsed.hosts && typeof parsed.hosts === 'object') return parsed;
    } catch (e) {}
    return { version: 1, hosts: {} };
  }

  function create(deps) {
    var runtime = deps.runtime;
    var entry = deps.entry;
    var fingerprint = entry.webrtc.fingerprint;
    var key = fingerprint.slice(0, 16);
    var client = null;
    var sourceId = null;
    var reverse = {};

    function table() {
      var all = readTables(deps.storage);
      var mine = all.hosts[key];
      if (!mine || typeof mine.map !== 'object' || !(mine.next >= 1)) mine = { next: 1, map: {} };
      if (Object.keys(mine.map).length > MAX_IDS) mine = { next: 1, map: {} }; // a runaway list starts again rather than grow
      return { all: all, mine: mine };
    }

    function numericId(stringId) {
      var t = table();
      if (!Object.prototype.hasOwnProperty.call(t.mine.map, stringId)) {
        t.mine.map[stringId] = t.mine.next++;
        t.all.hosts[key] = t.mine;
        try { deps.storage.setItem(IDS_KEY, JSON.stringify(t.all)); } catch (e) {}
      }
      var number = t.mine.map[stringId];
      reverse[number] = stringId;
      return number;
    }

    function stringIdFor(number) {
      if (Object.prototype.hasOwnProperty.call(reverse, number)) return reverse[number];
      var t = table();
      for (var name in t.mine.map) if (t.mine.map[name] === number) { reverse[number] = name; return name; }
      return null;
    }

    function dropClient() {
      var previous = client;
      client = null;
      host.online = false;
      if (previous) { try { previous.close(); } catch (e) {} }
    }

    var host = {
      external: true,
      webrtcOnly: true,
      serverUid: 'rtc-' + key,
      hostname: entry.hostname,
      address: entry.webrtc.address,
      port: entry.webrtc.port,
      deviceKind: entry.deviceKind,
      dualId: entry.id,
      paired: true,
      online: false,
      ppkstr: '',
      _authenticatedOnline: true,
      currentGame: 0,
      macAddress: '',
      wakeMacOverride: '',
      httpPort: 0,
      _memCachedApplist: null,

      // Resolves with the address once the gateway has accepted this TV; the scope (a menu visit) may end meanwhile.
      connect: function(scope) {
        dropClient();
        var credential = deps.trust.load(fingerprint);
        if (!credential) { host.online = false; return Promise.reject(new Error('This TV no longer holds the credential for this host.')); }
        var current = new runtime.GatewayClient.GatewayClient(new runtime.NativeWebSocket.NativeWebSocketNetwork());
        client = current;
        host.address = credential.host;
        host.port = credential.port;
        return current.connect(credential).then(function(status) {
          if (client !== current) throw new Error('Menu request cancelled');
          if (scope && scope.active === false) { dropClient(); throw new Error('Menu request cancelled'); }
          if (status && status.deviceKind === 'android') {
            dropClient();
            throw new Error('Gateway connection failed.');
          }
          host.online = true;
          return credential.host;
        }, function(error) {
          if (client === current) dropClient();
          var failure = new Error(error && error.message ? error.message : 'Gateway connection failed.');
          failure.code = error && error.code;
          failure.unreachable = !!(error && (error.code === 'gateway-unreachable' || error.code === 'gateway-timeout'));
          throw failure;
        });
      },

      getAppListWithCacheFlush: function(scope) {
        if (!client) return Promise.reject(new Error('Not connected to this host.'));
        var current = client;
        return current.listApps().then(function(message) {
          if (current !== client || (scope && scope.active === false)) throw new Error('Menu request cancelled');
          sourceId = message.sourceId || null;
          var list = [];
          host.currentGame = 0;
          (message.apps || []).forEach(function(app) {
            if (!app || typeof app.id !== 'string' || !app.id || typeof app.title !== 'string' || !app.title) return;
            var number = numericId(app.id);
            list.push({ id: number, title: app.title });
            if (app.running === true) host.currentGame = number;
          });
          host._memCachedApplist = list;
          return list;
        });
      },

      // "Quit Running App" asks what is running, its name, and then to end it: the same three calls a PC answers.
      refreshServerInfo: function() {
        return host.getAppListWithCacheFlush().then(function() { return host; });
      },

      getAppById: function(number) {
        var wanted = Number(number);
        return Promise.resolve((host._memCachedApplist || []).filter(function(app) { return app.id === wanted; })[0] || null);
      },

      quitApp: function() {
        if (!client) return Promise.reject(new Error('Not connected to this host.'));
        var current = client;
        return current.endHostGame().then(function() { if (current === client) host.currentGame = 0; });
      },

      // Covers need the network: a "cache only" request has nothing to give.
      getBoxArt: function(number, scope, cacheOnly) {
        var stringId = stringIdFor(Number(number));
        if (cacheOnly === true || !client || stringId === null) return Promise.reject(new Error('No cover available.'));
        var current = client;
        return current.artwork(stringId, sourceId || undefined).then(function(cover) {
          if (current !== client || (scope && scope.active === false)) throw new Error('Menu request cancelled');
          if (!cover || !cover.available || typeof cover.data !== 'string') throw new Error('No cover available.');
          return 'data:' + cover.mimeType + ';base64,' + cover.data;
        });
      },

      appIdFor: stringIdFor,
      gateway: function() { return client; },
      sendWOL: function() { return Promise.reject(new Error('Wake-on-LAN is not available for this host.')); },
      close: dropClient
    };
    return host;
  }

  return { create: create };
})();
