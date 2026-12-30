// A paired WebRTC host as the Library sees any PC: the same small surface a WASM host has (online, paired, connect, games
// list, covers), over the engine's GatewayClient. The Library keeps numeric ids; a gateway's ids are strings (a package name),
// so each host has a stable table from one to the other, saved with the TV's settings.
// No timers, no sockets until connect(); close() releases them.
var WebRtcHost = (function() {
  'use strict';
  var IDS_KEY = 'vibelight.webrtc.appids.v1';
  // All host instances sharing a TV store must see assignments even after a failed write.
  var stores = new WeakMap();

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
    function table() {
      var store = stores.get(deps.storage);
      if (!store) {
        store = {data: readTables(deps.storage), indexes: new Map(), dirty: false};
        stores.set(deps.storage, store);
      }
      if (store.indexes.has(key)) return store.indexes.get(key);
      var saved = store.data.hosts[key];
      var mine = {next: 1, map: Object.create(null)};
      var reverse = new Map();
      if (saved && saved.map && typeof saved.map === 'object') {
        if (Number.isInteger(saved.next) && saved.next > 0) mine.next = saved.next;
        Object.keys(saved.map).forEach(function(name) {
          var id = saved.map[name];
          if (!Number.isInteger(id) || id <= 0 || id > 0xffffffff || reverse.has(id)) return;
          mine.map[name] = id;
          reverse.set(id, name);
          mine.next = Math.max(mine.next, id + 1);
        });
      }
      store.data.hosts[key] = mine;
      var index = {store: store, mine: mine, reverse: reverse};
      store.indexes.set(key, index);
      return index;
    }

    function numericId(index, name) {
      var mine = index.mine;
      if (mine.map[name] === undefined) {
        // Never recycle an ID: it may still own a profile or a favorite.
        if (mine.next > 0xffffffff) throw new Error('No more game identifiers available.');
        mine.map[name] = mine.next++;
        index.reverse.set(mine.map[name], name);
        index.store.dirty = true;
      }
      return mine.map[name];
    }

    function stringIdFor(number) {
      return table().reverse.get(Number(number)) || null;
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
          var index = table(), list = [];
          host.currentGame = 0;
          (message.apps || []).forEach(function(app) {
            if (!app || typeof app.id !== 'string' || !app.id || typeof app.title !== 'string' || !app.title) return;
            var number = numericId(index, app.id);
            list.push({ id: number, title: app.title });
            if (app.running === true) host.currentGame = number;
          });
          if (index.store.dirty) {
            try {
              deps.storage.setItem(IDS_KEY, JSON.stringify(index.store.data));
              index.store.dirty = false;
            } catch (e) { /* Keep the live mapping and retry on the next catalog. */ }
          }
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
