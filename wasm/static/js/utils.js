// Safely wraps IPv6 addresses in brackets for URL construction.
// IPv4 addresses and DNS hostnames do not contain colons, so they are untouched.
function formatAddressForUrl(address) {
  if (address && address.indexOf(':') !== -1 && address.indexOf('[') === -1) {
    return '[' + address + ']';
  }
  return address;
}

// For the few legacy dialogs that intentionally retain static <br> markup.
function escapeHTML(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, function(c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

// Loopback metadata refers to the PC itself, not an address reachable by the TV.
function isLoopbackHost(address) {
  var value = String(address || '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  return value === 'localhost' || value.endsWith('.localhost') ||
    /^127\./.test(value) || value === '::1' || value === '0:0:0:0:0:0:0:1' ||
    /^::ffff:127\./.test(value);
}

function guuid() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c) {
    var r = Math.random() * 16 | 0,
      v = c == 'x' ? r : (r & 0x3 | 0x8);
    return v.toString(16);
  });
}

function uniqueid() {
  return 'xxxxxxxxxxxxxxxx'.replace(/[x]/g, function(c) {
    var r = Math.random() * 16 | 0;
    return r.toString(16);
  });
}

function generateRemoteInputKey() {
  var array = new Uint8Array(16);
  window.crypto.getRandomValues(array);
  return Array.from(array, function(byte) {
    return ('0' + (byte & 0xFF).toString(16)).slice(-2);
  }).join('');
}

function generateRemoteInputKeyId() {
  // Value must be signed 32-bit int for correct behavior
  var array = new Int32Array(1);
  window.crypto.getRandomValues(array);
  return array[0];
}

var _realGamepads = new Set();
function getConnectedGamepadMask() {
  if (typeof getStreamingGamepadMask === 'function') {
    var streamingMask = getStreamingGamepadMask();
    console.log('%c[utils.js, getConnectedGamepadMask]', 'color: gray;',
      'Detected gamepad mask: 0x' + streamingMask.toString(16));
    return streamingMask;
  }
  var count = 0;
  var mask = 0;
  var gamepads = navigator.getGamepads ? navigator.getGamepads() : [];

  for (var i = 0; i < gamepads.length; i++) {
    var gamepad = gamepads[i];
    if (gamepad) {
      // See logic in gamepad.cpp
      // These must stay in sync!

      if (!gamepad.connected) {
        // Not connected
        _realGamepads.delete(gamepad.index);
        continue;
      }

      if (gamepad.timestamp !== 0) {
        _realGamepads.add(gamepad.index);
      }

      if (gamepad.timestamp === 0 && !_realGamepads.has(gamepad.index)) {
        // On some platforms, Tizen returns "connected" gamepads that really 
        // aren't, so timestamp stays at zero. To work around this, we'll only
        // count gamepads that have a non-zero timestamp in our controller index.
        continue;
      }

      mask |= 1 << count++;
    }
  }

  console.log('%c[utils.js, getConnectedGamepadMask]', 'color: gray;', 'Detected: ' + count + ' gamepads.');
  return mask;
}

function NvHTTP(address, clientUid, userEnteredAddress = '', macAddress) {
  // Constructor start
  this.hostname = address;
  this.address = address;
  this.userEnteredAddress = userEnteredAddress; // if the user entered an address, we keep it on hand to try when polling
  this.localAddress = '';
  this.externalIP = '';
  this.macAddress = macAddress;
  this.httpsPort = 0;
  this.httpPort = 0;
  this.externalPort = 0;
  this.clientUid = clientUid;
  this.serverUid = '';
  this.ppkstr = null;
  this._pollCount = 0;
  this._consecutivePollFailures = 0;
  this._pollCompletionCallbacks = [];
  this.paired = false;
  this.online = false;
  this.numofapps = 0;
  this.currentGame = 0;
  this.appVersion = '';
  this.gfeVersion = '';
  this.serverMajorVersion = 0;
  this.serverState = '';
  this.isNvidiaServerSoftware = false;
  this.gputype = '';
  this.supportedDisplayModes = {}; // key: y-resolution:x-resolution, value: array of supported frame rates

  console.log('%c[utils.js, NvHTTP]', 'color: gray;', 'Operation recorded; private details omitted.');
};

// Unlike Promise.race(), this clears the losing timer as soon as the request
// settles. Host polling otherwise leaves a steady trail of timeout callbacks on
// the UI thread even when every request succeeds immediately.
function withTimeout(promise, timeoutMs, message, onTimeout) {
  return new Promise(function(resolve, reject) {
    var settled = false;
    var timeoutId = setTimeout(function() {
      if (settled) {
        return;
      }
      settled = true;
      if (onTimeout) {
        onTimeout();
      }
      reject(new Error(message));
    }, timeoutMs);

    promise.then(function(value) {
      if (!settled) {
        settled = true;
        clearTimeout(timeoutId);
        resolve(value);
      }
    }, function(error) {
      if (!settled) {
        settled = true;
        clearTimeout(timeoutId);
        reject(error);
      }
    });
  });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports.withTimeout = withTimeout;
}

// Host names can collide or change. Never reuse an ambiguous legacy directory.
function boxArtDirectory(host) {
  return host.serverUid ? 'wgt-private/v2-' + encodeURIComponent(host.serverUid) : null;
}

NvHTTP.prototype = {
  // Stopping a menu scope clears deadlines and suppresses XML/fallbacks.
  // Never cancel a global HTTP job from a menu timeout during a stream.
  _serverInfoUrl: function(address, secure) {
    return (secure ? 'https://' : 'http://') + formatAddressForUrl(address) + ':' +
      (secure ? this.httpsPort : this.httpPort) + '/serverinfo?' + this._buildUidStr();
  },

  // Asks several addresses of this PC at once (the native side runs them concurrently) and resolves with
  // the address whose answer is valid. The first `preferred` addresses win over the rest (0: all equal).
  // An answer that is not this PC rejects with error.invalidAddress so the caller can ask the others
  // again; a key mismatch unpairs as in refreshServerInfoScoped.
  refreshServerInfoFirst: function(addresses, scope, timeoutMs, preferred) {
    var self = this, secure = this.ppkstr != null;
    var timeout = timeoutMs > 0 ? timeoutMs : 4500;
    if (!scope.active) return Promise.reject(new Error('Menu request cancelled'));
    var urls = addresses.map(function(address) { return self._serverInfoUrl(address, secure); });
    return scope.request(function() {
      return sendMessage('openUrlsFirstScoped', [urls, self.ppkstr, timeout, preferred > 0 ? preferred : 0]);
    }, timeout + 500).then(function(reply) {
      if (!scope.active) throw new Error('Menu request cancelled');
      var text = String(reply), cut = text.indexOf('\n');
      var address = addresses[parseInt(text.slice(0, cut), 10)];
      if (cut < 0 || address === undefined) throw new Error('Invalid server response');
      if (!self._parseServerInfo(text.slice(cut + 1), secure)) {
        var invalid = new Error('Invalid server response');
        invalid.invalidAddress = address;
        throw invalid;
      }
      return address;
    }, function(error) {
      // A stored pin must never be downgraded to HTTP, including during boot.
      if (scope.active && secure && error == -100) {
        self.paired = false; self._authenticatedOnline = false;
      }
      throw error;
    }).catch(function(error) {
      if (scope.active) self._authenticatedOnline = false;
      throw error;
    });
  },

  refreshServerInfoScoped: function(address, scope, timeoutMs) {
    var self = this;
    var timeout = timeoutMs > 0 ? timeoutMs : 4500;
    function read(secure) {
      if (!scope.active) return Promise.reject(new Error('Menu request cancelled'));
      var url = self._serverInfoUrl(address, secure);
      return scope.request(function() {
        return sendMessage('openUrlScoped', [url, self.ppkstr, false, timeout]);
      }, timeout + 500).then(function(xml) {
        if (!scope.active) throw new Error('Menu request cancelled');
        if (!self._parseServerInfo(xml, secure)) {
          throw new Error('Invalid server response');
        }
      }, function(error) {
        // A stored pin must never be downgraded to HTTP, including during boot.
        if (scope.active && secure && error == -100) {
          self.paired = false; self._authenticatedOnline = false;
        }
        throw error;
      });
    }
    // Keep the last verified status while checking. Cancellation must not turn
    // a healthy PC into an offline/WoL target; a real failed check still does.
    return read(this.ppkstr != null).catch(function(error) {
      if (scope.active) self._authenticatedOnline = false;
      throw error;
    });
  },

  connect: function(scope) {
    var self = this;
    if (isInGame || (scope && !scope.active)) return Promise.reject(new Error('Connection cancelled'));
    if (self._connectionAttempt) self._connectionAttempt.cancel();
    // Recreate the startup client for every attempt, not its credentials or
    // saved UI/cache. No poll callbacks or failed-request state are inherited.
    var probe = new NvHTTP(self.address, self.clientUid, self.userEnteredAddress, self.macAddress);
    ['hostname', 'localAddress', 'externalIP', 'httpPort', 'httpsPort', 'externalPort',
      'serverUid', 'ppkstr', 'paired', 'isNvidiaServerSoftware'].forEach(function(key) {
      if (self[key] !== undefined) probe[key] = self[key];
    });
    var fresh = createMenuRequestScope(), rejectAttempt;
    var stopProbing = null;
    var owner = { cancel: function() {
      fresh.cancel();
      if (stopProbing) stopProbing();
      if (rejectAttempt) rejectAttempt(new Error('Connection cancelled'));
    } };
    // Runtime ownership must never enter persisted host records.
    Object.defineProperty(self, '_connectionAttempt', { value: owner, writable: true, configurable: true });
    var current = function() {
      return self._connectionAttempt === owner && fresh.active && !isInGame && (!scope || scope.active);
    };
    var operation = new Promise(function(resolve, reject) {
      rejectAttempt = reject;
      var select = function() {
        if (!current()) { reject(new Error('Connection cancelled')); return; }
        stopProbing = probe.selectServerAddress(resolve, function(info) {
          var error = new Error('PC did not respond');
          if (info && info.tried) error.tried = info.tried;
          if (info && info.unreachable) error.unreachable = true;
          reject(error);
        }, fresh);
      };
      var waiting = typeof AppLifecycle !== 'undefined' ? AppLifecycle.waitForStreamStop(fresh) : null;
      if (waiting) waiting.then(select, reject); else select();
    });
    operation.cancel = owner.cancel;
    // Up to five deduplicated candidates, asked at once under one shared deadline (see selectServerAddress):
    // a stale first IP delays nobody and a slow PC still has the whole budget.
    var parent = scope || createMenuRequestScope();
    var result = parent.request(function() { return operation; }, 26000).then(function(address) {
      if (!current()) throw new Error('Connection cancelled');
      var previousMac = self.macAddress;
      ['hostname', 'localAddress', 'externalIP', 'macAddress', 'httpPort', 'httpsPort', 'externalPort',
        'serverUid', 'paired', '_authenticatedOnline', 'currentGame', 'appVersion', 'gfeVersion',
        'serverMajorVersion', 'serverCodecModeSupport', 'serverState', 'isNvidiaServerSoftware',
        'gputype', 'numofapps', 'supportedDisplayModes'].forEach(function(key) { self[key] = probe[key]; });
      self.address = address;
      self._baseUrlHttp = 'http://' + formatAddressForUrl(address) + ':' + self.httpPort;
      self._baseUrlHttps = 'https://' + formatAddressForUrl(address) + ':' + self.httpsPort;
      self.online = true; self._consecutivePollFailures = 0;
      if (previousMac !== self.macAddress && typeof updateMacAddress === 'function') updateMacAddress(self);
      if (typeof updateHostStatusIndicator === 'function') updateHostStatusIndicator(self);
      return address;
    }, function(error) {
      if (self._connectionAttempt === owner && !isInGame && (!scope || scope.active) &&
          error && !error.clientStreamStopping && error.message !== 'Connection cancelled') self._authenticatedOnline = false;
      throw error;
    });
    result = result.then(function(value) { cleanup(); return value; }, function(error) { cleanup(); throw error; });
    function cleanup() {
      fresh.cancel();
      if (stopProbing) stopProbing();
      if (self._connectionAttempt === owner) self._connectionAttempt = null;
    }
    result.cancel = owner.cancel;
    return result;
  },

  getUid: function() {
    return this.isNvidiaServerSoftware ? '0123456789ABCDEF' : this.clientUid;
  },

  _openUrlWithTimeout: function(url, ppkstr) {
    var request = sendMessage('openUrlScoped', [url, ppkstr, false, 4500]);
    return withTimeout(
      request,
      5000,
      'Timeout retrieving server info',
      function() { if (request.cancel) request.cancel(); }
    ).catch(error => {
      if (error && error.message === 'Timeout retrieving server info') {
        throw -1;
      }
      throw error;
    });
  },

  // Refreshes the server info using the base URL. This is useful for testing whether we can successfully ping a host at the base URL
  refreshServerInfo: function(scope) {
    if (scope) return this.refreshServerInfoScoped(this.address, scope);
    return this.refreshServerInfoAtAddress(this.address);
  },

  // Refreshes the server info using a given address. This is useful for testing whether we can successfully ping a host at a given address
  refreshServerInfoAtAddress: function(givenAddress, scope, timeoutMs) {
    if (scope) return this.refreshServerInfoScoped(givenAddress, scope, timeoutMs);
    var urlAddr = formatAddressForUrl(givenAddress);
    var secure = this.ppkstr != null;
    this._authenticatedOnline = false;
    var url = (secure ? 'https://' : 'http://') + urlAddr + ':' +
      (secure ? this.httpsPort : this.httpPort) + '/serverinfo?' + this._buildUidStr();
    return this._openUrlWithTimeout(url, this.ppkstr).then(function(ret) {
      if (!this._parseServerInfo(ret, secure)) throw new Error('Invalid server response');
      return true;
    }.bind(this), function(error) {
      if (secure && error == -100) this.paired = false;
      throw error;
    }.bind(this));
  },

  // Called every few seconds to poll the server for updated info
  pollServer: function(onComplete, scope) {
    if (scope && !scope.active) return;
    // Pend this callback on completion
    this._pollCompletionCallbacks.push(onComplete);

    // Check if a poll was already in progress
    if (this._pollCompletionCallbacks.length > 1) {
      // Don't start another, because the one in progress will alert our caller too
      return;
    }
    // Keep ownership of this poll's callbacks across a stop/restart.
    var completions = this._pollCompletionCallbacks;

    // Check if a stream session is already in progress
    if (isInGame === true) {
      // Drain callbacks to avoid permanently blocking the deduplication guard
      var completion;
      while ((completion = this._pollCompletionCallbacks.pop())) {
        completion(this); // Executes the callback so the caller isn't left hanging
      }
      // Do not initiate any server polls while a streaming session is already in progress
      return;
    }

    this.connect(scope).then(function() {
      if (isInGame || (scope && !scope.active)) return;

      // Poll for updated mac address only on first successful server info poll
      if (this.paired && this._pollCount === 0) {
        updateMacAddress(this);
      }

      // Poll for the app list every 10 successful server info polls
      // Not including the first one to avoid PCs taking a while to show as online initially
      if (this.paired && this._pollCount++ % 10 === 1) {
        this.getAppListWithCacheFlush(scope).catch(function() {});
      }

      this._consecutivePollFailures = 0;
      this.online = true;

      // Call all pending completion callbacks
      var completion;
      while ((completion = completions.pop())) {
        completion(this);
      }
    }.bind(this), function(error) {
      if (isInGame || (scope && !scope.active)) return;
      if (!(error && error.clientStreamStopping) && ++this._consecutivePollFailures >= 2) {
        this.online = false;
        this._memCachedApplist = null;
      }

      // Call all pending completion callbacks
      var completion;
      while ((completion = completions.pop())) {
        completion(this);
      }
    }.bind(this));
  },

  // Initially pings the server to try and figure out if it's routable by any means
  selectServerAddress: function(onSuccess, onFailure, scope) {
    // Build a deduplicated, validated list of candidate addresses to try in order.
    var seen = {};
    var candidates = [];

    var addCandidate = function(addr) {
      if (typeof addr === 'string') addr = addr.trim();
      if (addr && !isLoopbackHost(addr) && !seen[addr]) {
        seen[addr] = true;
        candidates.push(addr);
      }
    };

    addCandidate(this.address);
    addCandidate(this.localAddress);
    addCandidate(this.userEnteredAddress);
    // No "<PC name>.local" candidate: the TV cannot resolve mDNS names, and it resolves names synchronously
    // with no time limit, so that name could only delay the check.
    // The internet address goes last and is not preferred, even when it was the last one used: its answer
    // counts only once every local address has failed, so a PC on the local network is never reached
    // through the router.
    var external = typeof this.externalIP === 'string' ? this.externalIP.trim() : '';
    candidates = candidates.filter(function(addr) { return addr !== external; });
    delete seen[external];
    addCandidate(external);
    var preferredCount = function(list) { return list.filter(function(addr) { return addr !== external; }).length; };

    // Every candidate is asked at once in one native request, which runs them concurrently, so a PC that is off
    // is declared unreachable when the slowest address has failed, not after the sum of their waits. The first
    // valid local answer wins (the internet one only after every local address failed); an answer from another
    // PC is dropped and the remaining addresses are asked again. The PC counts as unreachable only once every
    // address has failed or the shared deadline has passed.
    var PROBE_TIMEOUT_MS = 24000, finished = false, remaining = candidates.slice();
    var finish = function() { finished = true; };
    var attempt = function() {
      if (finished || (scope && !scope.active)) { finish(); return; }
      this.refreshServerInfoFirst(remaining, scope, PROBE_TIMEOUT_MS, preferredCount(remaining)).then(function(addr) {
        if (finished || (scope && !scope.active)) return;
        finish();
        onSuccess(addr);
      }, function(error) {
        if (finished || (scope && !scope.active)) return;
        if (error && error.invalidAddress !== undefined) {
          remaining = remaining.filter(function(addr) { return addr !== error.invalidAddress; });
          if (remaining.length) { attempt(); return; }
        }
        finish();
        console.error('%c[utils.js, selectServerAddress]', 'color: gray;', 'Operation failed; private details omitted.');
        // -7 (libgamestream GS_UNREACHABLE): no address was even reached, as with a PC that is off.
        onFailure({ tried: candidates.length, unreachable: error == -7 });
      });
    }.bind(this);

    if (!candidates.length) { onFailure({ tried: 0 }); return finish; }
    attempt();
    return finish; // stops the probing (used when the attempt ends or is cancelled)
  },

  toString: function() {
    var string = '';
    string += 'host name: ' + this.hostname + '\r\n';
    string += 'host address: ' + this.address + '\r\n';
    string += 'local address: ' + this.localAddress + '\r\n';
    string += 'external IP: ' + this.externalIP + '\r\n';
    string += 'mac address: ' + this.macAddress + '\r\n';
    string += 'https port: ' + this.httpsPort + '\r\n';
    string += 'http port: ' + this.httpPort + '\r\n';
    string += 'external port: ' + this.externalPort + '\r\n';
    string += 'client UID: ' + this.clientUid + '\r\n';
    string += 'server UID: ' + this.serverUid + '\r\n';
    string += 'is paired: ' + this.paired + '\r\n';
    string += 'is online: ' + this.online + '\r\n';
    string += 'number of apps: ' + this.numofapps + '\r\n';
    string += 'current game: ' + this.currentGame + '\r\n';
    string += 'app version: ' + this.appVersion + '\r\n';
    string += 'gfe version: ' + this.gfeVersion + '\r\n';
    string += 'server major version: ' + this.serverMajorVersion + '\r\n';
    string += 'server state: ' + this.serverState + '\r\n';
    string += 'nvidia server software: ' + this.isNvidiaServerSoftware + '\r\n';
    string += 'gpu type: ' + this.gputype + '\r\n';
    string += 'supported display modes: ' + '\r\n';

    for (var displayMode in this.supportedDisplayModes) {
      string += '\t' + displayMode + ': ' + this.supportedDisplayModes[displayMode] + '\r\n';
    }

    return string;
  },

  _parseServerInfo: function(xmlStr, authenticated) {
    // Defense in depth: even a stray legacy caller cannot overwrite pinned
    // host identity, ports, addresses or capabilities with untrusted metadata.
    if (this.ppkstr && authenticated !== true) return false;
    $xml = this._parseXML(xmlStr);
    $root = $xml.find('root');

    if ($root.attr('status_code') != 200) {
      return false;
    }

    if (this.serverUid != $root.find('uniqueid').text().trim() && this.serverUid != '') {
      // If we received a UUID that isn't the one we expected, fail
      return false;
    }
    // An incomplete boot-time response cannot erase an established pairing or
    // partially overwrite connection metadata. The menu will retry it later.
    if (this.ppkstr && $root.find('PairStatus').text().trim() !== '1') return false;

    // Server info contains private host identifiers; do not dump the XML.

    // Retrieve the hostname and handle name validation
    var serverName = $root.find('hostname').text().trim();
    if (serverName != '') {
      this.hostname = serverName;
    } else {
      this.hostname = 'UNKNOWN';
    }

    // UUID is mandatory to determine which machine is responding
    this.serverUid = $root.find('uniqueid').text().trim();

    // Retrieve the local IP address and MAC address of the host
    this.localAddress = $root.find('LocalIP').text().trim();
    // Missing/zero addresses must not erase the last physical NIC we learned.
    var learnedMac = normalizeWakeMac($root.find('mac').text());
    var macChanged = authenticated === true && learnedMac && learnedMac !== this.macAddress;
    if (macChanged) this.macAddress = learnedMac;

    // This is an extension which is not present in GFE. It is present for Sunshine to be able
    // to support dynamic HTTP WAN ports without requiring the user to manually enter the port.
    var externalPort = $root.find('ExternalPort').text().trim();
    var httpsPort = $root.find('HttpsPort').text().trim();
    if (/^\d{1,5}$/.test(externalPort) && Number(externalPort) > 0 && Number(externalPort) <= 65535) this.externalPort = Number(externalPort);
    if (/^\d{1,5}$/.test(httpsPort) && Number(httpsPort) > 0 && Number(httpsPort) <= 65535) this.httpsPort = Number(httpsPort);

    // This is not present in newer GFE versions
    var externIP = $root.find('ExternalIP').text().trim();
    if (externIP) {
      // Don't overwrite the external IP we found via STUN
      this.externalIP = externIP;
    }

    // These are present in all supported GFE versions
    // HTTP deliberately reports PairStatus=0 even for an already paired client.
    // Do not erase a known pairing merely because HTTPS is not ready yet.
    if (authenticated !== false || !this.ppkstr) this.paired = $root.find('PairStatus').text().trim() == 1;
    this._authenticatedOnline = authenticated === true && this.paired;
    this.appVersion = $root.find('appversion').text().trim();
    this.serverMajorVersion = parseInt(this.appVersion.substring(0, 1), 10);

    // This wasn't present on old GFE versions
    this.serverCodecModeSupport = parseInt($root.find('ServerCodecModeSupport').text().trim(), 10);

    try {
      // These aren't critical for functionality, and don't necessarily exist in older GFE versions
      this.gfeVersion = $root.find('GfeVersion').text().trim();
      this.gputype = $root.find('gputype').text().trim();
      this.numofapps = $root.find('numofapps').text().trim();
      // Now for the hard part: parsing the supported streaming
      $root.find('DisplayMode').each(function(index, value) { // For each resolution: FPS object
        var yres = parseInt($(value).find('Height').text());
        var xres = parseInt($(value).find('Width').text());
        var fps = parseInt($(value).find('RefreshRate').text());
        if (!this.supportedDisplayModes[yres + ':' + xres]) {
          this.supportedDisplayModes[yres + ':' + xres] = [];
        }
        if (!this.supportedDisplayModes[yres + ':' + xres].includes(fps)) {
          this.supportedDisplayModes[yres + ':' + xres].push(fps);
        }
      }.bind(this));
    } catch (err) {
      // We don't need this data, so no error handling necessary
    }

    var serverStatus = $root.find('state').text().trim();
    if (serverStatus) {
      this.serverState = serverStatus;
      // Detect GFE by its historical "MJOLNIR" codename, which was never used by any third-party server
      this.isNvidiaServerSoftware = serverStatus.includes('MJOLNIR');
    }

    // GFE 2.8 started keeping current game set to the last game played. As a result, it no longer
    // has the semantics that its name would indicate. To contain the effects of this change as much
    // as possible, we'll force the current game to zero if the server isn't in a streaming session.
    if (serverStatus.endsWith('_SERVER_BUSY')) {
      this.currentGame = parseInt($root.find('currentgame').text().trim(), 10);
    } else {
      this.currentGame = 0;
    }

    if (macChanged && typeof updateMacAddress === 'function') updateMacAddress(this);
    return true;
  },

  getAppById: function(appId) {
    return this.getAppList().then(function(list) {
      var retApp = null;

      list.some(function(app) {
        if (app.id == appId) {
          retApp = app;
          return true;
        }
        return false;
      });

      return retApp;
    });
  },

  getAppByName: function(appName) {
    return this.getAppList().then(function(list) {
      var retApp = null;

      list.some(function(app) {
        if (app.title == appName) {
          retApp = app;
          return true;
        }
        return false;
      });

      return retApp;
    });
  },

  // App-list availability: validate fresh library data after connecting.
  _parseAppList: function(xml) {
    var root = this._parseXML(xml).find('root');
    if (root.length !== 1 || root.attr('status_code') !== '200') throw new Error('Invalid or unauthorized app list');
    var elements = root[0].getElementsByTagName('App'), apps = [], seen = new Set();
    for (var i = 0; i < elements.length; i++) {
      var ids = elements[i].getElementsByTagName('ID');
      var titles = elements[i].getElementsByTagName('AppTitle');
      if (ids.length !== 1 || titles.length !== 1) throw new Error('Incomplete app list');
      var text = ids[0].textContent.trim(), id = Number(text);
      if (!/^\d+$/.test(text) || !Number.isInteger(id) || id <= 0 || id > 0xffffffff || seen.has(id)) throw new Error('Invalid app identifier');
      seen.add(id); apps.push({ id: id, title: titles[0].textContent.trim() });
    }
    return apps; // A valid, empty root is an online PC with no configured games.
  },
  // End app-list availability.
  getAppListWithCacheFlush: function(scope) {
    var request = scope
      ? scope.request(() => sendMessage('openUrlScoped', [
          this._baseUrlHttps + '/applist?' + this._buildUidStr(), this.ppkstr, false, 9000
        ]), 10000)
      : withTimeout(
      sendMessage('openUrl', [
        this._baseUrlHttps + '/applist?' + this._buildUidStr(), this.ppkstr, false
      ]),
      10000,
      'Timeout retrieving app list',
      function() { sendMessage('cancelRequest', []); }
    );
    return request.then(function(ret) {
      if (scope && !scope.active) throw new Error('Menu request cancelled');
      var appList = this._parseAppList(ret);

      this._memCachedApplist = appList;
      console.log('%c[utils.js, getAppListWithCacheFlush]', 'color: gray;', 'App list requested successfully.');

      return appList;
    }.bind(this));
  },

  getAppList: function() {
    if (this._memCachedApplist) {
      return new Promise(function(resolve, reject) {
        console.log('%c[utils.js, getAppList]', 'color: gray;', 'Returning memory-cached apps list.');
        resolve(this._memCachedApplist);
        return;
      }.bind(this));
    }

    return this.getAppListWithCacheFlush();
  },

  // Returns the box art based on the the given appId
  // Three layers of response time are possible: memory-cached (in JavaScript), storage-cached (in tizen.filesystem), and network-fetched (host sends binary over the network)
  // For explanations on the file system, see: https://developer.samsung.com/smarttv/develop/api-references/tizen-web-device-api-references/filesystem-api.html
  getBoxArt: function(appId, scope, cacheOnly, forceRefresh) {
    var self = this;
    var valid = function() { return !isInGame && (!scope || scope.active); };
    var check = function() { if (!valid()) throw new Error('Menu request cancelled'); };
    var directory = boxArtDirectory(this);
    var fileName = directory && directory + '/boxart-' + appId;
    var decode = function(blob) {
      var read = function() {
        var reader, image, rejectRead;
        var result = new Promise(function(resolve, reject) {
        rejectRead = reject;
        if (!valid()) { reject(new Error('Menu request cancelled')); return; }
        if (!blob || !blob.size) { reject(new Error('Empty cached cover')); return; }
        reader = new FileReader();
        reader.onerror = function() { reject(new Error('Unreadable cover')); };
        reader.onloadend = function() {
          if (!valid()) { reject(new Error('Menu request cancelled')); return; }
          if (reader.error || typeof reader.result !== 'string') { reject(new Error('Unreadable cover')); return; }
          // Validate decoding, not just a PNG signature: corrupt nonempty caches
          // must recover too. This runs only in the visible menu.
          image = new Image();
          image.onload = function() {
            image.onload = image.onerror = null;
            if (!valid()) reject(new Error('Menu request cancelled'));
            else resolve(reader.result);
          };
          image.onerror = function() { image.onload = image.onerror = null; reject(new Error('Invalid cover image')); };
          image.src = reader.result;
        };
        reader.readAsDataURL(new Blob([blob], { type: 'image/png' }));
        });
        result.cancel = function() {
          if (reader) {
            reader.onloadend = reader.onerror = null;
            if (reader.readyState === 1) { try { reader.abort(); } catch (e) {} }
          }
          if (image) { image.onload = image.onerror = null; image.src = ''; }
          rejectRead(new Error('Menu request cancelled'));
        };
        return result;
      };
      return scope ? scope.request(read, 5000) : read();
    };
    var cached = function() {
      var handle;
      try {
        check();
        if (!fileName) throw new Error('No cover cache identity');
        handle = tizen.filesystem.openFile(fileName, 'r');
        return decode(handle.readBlob());
      } catch (error) { return Promise.reject(error); }
      finally { if (handle) { try { handle.close(); } catch (e) {} } }
    };
    var fetch = function() {
      if (!valid()) return Promise.reject(new Error('Menu request cancelled'));
      var request = function() { return sendMessage(scope ? 'openUrlScoped' : 'openUrl', [
        self._baseUrlHttps + '/appasset?' + self._buildUidStr() + '&appid=' + appId + '&AssetType=2&AssetIdx=0', self.ppkstr, true
      ].concat(scope ? [9000] : [])); };
      return (scope ? scope.request(request, 10000) : request()).then(function(buffer) {
        check();
        return decode(new Blob([buffer], { type: 'image/png' })).then(function(url) {
          check();
          if (!fileName) return url;
          var handle;
          try {
            handle = tizen.filesystem.openFile(fileName, 'w'); handle.writeData(buffer);
          } catch (e) {
            // Cache/full-storage errors must not hide a valid downloaded cover.
            console.warn('Cover displayed without caching.');
          } finally { if (handle) { try { handle.close(); } catch (e) {} } }
          return url;
        });
      });
    };
    if (cacheOnly) return cached();
    // Refresh renews covers without deleting a working offline cache first.
    return forceRefresh ? fetch().catch(cached) : cached().catch(fetch);
  },

  clearBoxArt: function() {
    return new Promise(function(resolve, reject) {
      var boxArtDir = boxArtDirectory(this);

      // Delete the cached box art directory from the storage
      try {
        if (boxArtDir) tizen.filesystem.deleteDirectory(boxArtDir);
        if (typeof ConsoleLibrary !== 'undefined') ConsoleLibrary.invalidateCovers(this);
        console.log('%c[utils.js, clearBoxArt]', 'color: gray;', 'Operation recorded; private details omitted.');
        resolve();
      } catch (error) {
        console.error('%c[utils.js, clearBoxArt]', 'color: gray;', 'Operation failed; private details omitted.');
        reject(error);
      }
    }.bind(this));
  },

  // Play and Resume must serialize the same stream options, in the same order.
  _buildStreamOptions: function(mode, sops, rikey, rikeyid, enableHdr, localAudio, surroundAudioInfo, gamepadMask) {
    return '&mode=' + mode +
      '&additionalStates=1&sops=' + sops + '&rikey=' + rikey + '&rikeyid=' + rikeyid + '&hdrMode=' + enableHdr +
      '&localAudioPlayMode=' + localAudio + '&surroundAudioInfo=' + surroundAudioInfo +
      '&remoteControllersBitmap=' + gamepadMask + '&gcmap=' + gamepadMask;
  },

  launchApp: function(appId, mode, sops, rikey, rikeyid, enableHdr, localAudio, surroundAudioInfo, gamepadMask) {
    return sendMessage('openUrl', [
      this._baseUrlHttps + '/launch?' + this._buildUidStr() + '&appid=' + appId +
      this._buildStreamOptions(mode, sops, rikey, rikeyid, enableHdr, localAudio, surroundAudioInfo, gamepadMask), this.ppkstr, false
    ]);
  },

  resumeApp: function(mode, sops, rikey, rikeyid, enableHdr, localAudio, surroundAudioInfo, gamepadMask) {
    return sendMessage('openUrl', [
      this._baseUrlHttps + '/resume?' + this._buildUidStr() +
      this._buildStreamOptions(mode, sops, rikey, rikeyid, enableHdr, localAudio, surroundAudioInfo, gamepadMask), this.ppkstr, false
    ]);
  },

  quitApp: function() {
    // One user-requested operation owns HTTP, confirmation and the 15 s bound.
    // This does not poll during ordinary streaming or repeat the quit command.
    if (this._quitOperation) return this._quitOperation;
    var self = this, scope = createMenuRequestScope(), delay = 0, rejectDelay;
    var deadline = Date.now() + 15000;
    function cancel() {
      scope.cancel();
      clearTimeout(delay); delay = 0;
      if (rejectDelay) { rejectDelay(new Error('Host quit cancelled')); rejectDelay = null; }
    }
    function confirm() {
      if (!scope.active) return Promise.reject(new Error('Host quit cancelled'));
      if (Date.now() >= deadline) return Promise.reject(new Error('Host quit timed out'));
      var remaining = Math.max(1, deadline - Date.now());
      return scope.request(function() {
        return sendMessage('openUrlScoped', [self._baseUrlHttps + '/serverinfo?' + self._buildUidStr(),
          self.ppkstr, false, Math.min(4500, remaining)]);
      }, Math.min(5000, remaining)).then(function(xml) {
        if (!scope.active) throw new Error('Host quit cancelled');
        var state = self._parseXML(xml).find('root').find('state').text().trim();
        if ((!state.endsWith('_SERVER_FREE') && !state.endsWith('_SERVER_BUSY')) ||
            !self._parseServerInfo(xml, true)) throw new Error('Invalid host quit confirmation');
        if (state.endsWith('_SERVER_FREE') && self.currentGame === 0) return;
        return new Promise(function(resolve, reject) {
          rejectDelay = reject;
          delay = setTimeout(function() { delay = 0; rejectDelay = null; resolve(); },
            Math.min(250, Math.max(1, deadline - Date.now())));
        }).then(confirm);
      });
    }
    var operation = scope.request(function() {
      return sendMessage('openUrlScoped', [
        self._baseUrlHttps + '/cancel?' + self._buildUidStr(), self.ppkstr, false, 15000
      ]);
    }, 15000).then(function(xml) {
      if (!scope.active) throw new Error('Host quit cancelled');
      var result = self._parseXML(xml).find('root');
      if (result.length !== 1 || result.attr('status_code') != 200 ||
          result.find('cancel').text().trim() !== '1') {
        throw new Error('Host refused to close the game');
      }
      return confirm();
    });
    function cleanup() {
      cancel();
      if (self._quitOperation === result) self._quitOperation = null;
    }
    var result = withTimeout(operation, 15000, 'Host quit timed out', cancel).then(function() {
      cleanup();
    }, function(error) { cleanup(); throw error; });
    result.cancel = cancel;
    // Runtime ownership must not enter saved host preferences.
    Object.defineProperty(this, '_quitOperation', {value: result, writable: true, configurable: true});
    return result;
  },

  updateExternalAddressIP4: function() {
    console.log('%c[utils.js, updateExternalAddressIP4]', 'color: gray;', 'Operation recorded; private details omitted.');
    return sendMessage('STUN', []).then(function(addr) {
      if (addr) {
        this.externalIP = addr;
        console.log('%c[utils.js, updateExternalAddressIP4]', 'color: gray;', 'Operation recorded; private details omitted.');
      } else {
        console.error('%c[utils.js, updateExternalAddressIP4]', 'color: gray;', 'Operation failed; private details omitted.');
      }
    }.bind(this))
  },

  pair: function(randomNumber) {
    return this.refreshServerInfo().then(function() {
      if (this.paired && this.ppkstr) {
        return true;
      }
      return sendMessage('pair', [
        this.serverMajorVersion.toString(), this.address, this.httpPort, randomNumber, this.getUid()
      ]).then(function(ppkstr) {
        this.ppkstr = ppkstr;
        return withTimeout(
          sendMessage('openUrl', [
            this._baseUrlHttps + '/pair?uniqueid=' + this.getUid() + '&devicename=roth&updateState=1&phrase=pairchallenge', this.ppkstr, false
          ]),
          5000,
          'Timeout during pairchallenge',
          function() {
            console.warn('%c[utils.js, pair]', 'color: gray;',
              'Warning: HTTPS request timed out, canceling C++ HTTP request');
            sendMessage('cancelRequest', []);
          }
        ).then(function(ret) {
          $xml = this._parseXML(ret);
          this.paired = $xml.find('paired').html() == '1';
          if (!this.paired) throw new Error('Sunshine did not confirm pairing');
          // HTTP serverinfo before PIN confirmation intentionally contains no
          // usable MAC. Learn it through pinned HTTPS immediately afterwards.
          return this.refreshServerInfo().catch(function() {}).then(function() {
            if (typeof updateMacAddress === 'function') updateMacAddress(this);
            return true;
          }.bind(this));
        }.bind(this));
      }.bind(this));
    }.bind(this));
  },

  sendWOL: function() {
    var mac = normalizeWakeMac(this.wakeMacOverride || this.macAddress);
    if (!mac) return Promise.reject(new Error('Enter the physical network adapter MAC address.'));
    return sendMessage('wakeOnLan', [mac, getWakeBroadcastAddress()]);
  },

  _buildUidStr: function() {
    return 'uniqueid=' + this.getUid() + '&uuid=' + guuid();
  },

  _parseXML: function(xmlData) {
    return $($.parseXML(xmlData.toString()));
  },
};
