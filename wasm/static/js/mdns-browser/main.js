// Tizen's WRT cannot receive mDNS replies, so discovery probes the local IPv4
// /24 over HTTP. The scan is canceled before streaming to leave the main thread
// and network stack entirely to the active session.
var subnetScan = null;

// done(added), when given, runs once this address has been checked: added is true when a new PC was put
// on the grid.
function findNvService(ipString, scan, done) {
  var ip = ipString.replace('ipv4:', '');
  var report = function(added) { if (done) done(added); };

  for (var hostUID in hosts) {
    if (hosts[hostUID].address === ip) {
      report(false);
      return;
    }
  }

  var discoveredHost = new NvHTTP(ip, myUniqueid);
  discoveredHost.httpPort = 47989;
  discoveredHost.httpsPort = 47984;

  discoveredHost.pollServer(function(returnedDiscoveredHost) {
    if ((scan && scan.stopped) || !returnedDiscoveredHost.online) {
      report(false);
      return;
    }

    var existingHost = hosts[returnedDiscoveredHost.serverUid];
    if (!existingHost) {
      addHostToGrid(returnedDiscoveredHost, true);
      beginBackgroundPollingOfHost(returnedDiscoveredHost);
      saveHosts();
      report(true);
      return;
    }

    var existingAddress = existingHost.address;
    if (existingAddress === returnedDiscoveredHost.address) {
      report(false);
      return;
    }

    var isIpv4 = /^(?:[0-9]{1,3}\.){3}[0-9]{1,3}$/.test(existingAddress);
    if (!isIpv4 && existingHost.online) {
      console.log('%c[main.js, findNvService]', 'color: gray;', 'Operation recorded; private details omitted.');
      report(false);
      return;
    }

    console.log('%c[main.js, findNvService]', 'color: gray;', 'Operation recorded; private details omitted.');
    existingHost.address = returnedDiscoveredHost.address;
    if (typeof existingHost.updateExternalAddressIP4 === 'function') {
      existingHost.updateExternalAddressIP4();
    }
    saveHosts();
    report(false);
  });
}

function stopSubnetScanner() {
  if (typeof WebRtcBridge !== 'undefined' && typeof WebRtcBridge.cancelDiscovery === 'function') {
    WebRtcBridge.cancelDiscovery();
  }
  // A stream or a new scan stops a running search for a moved PC too, without the one-minute wait.
  if (movedSearch) {
    var search = movedSearch;
    movedSearch = null;
    search.scope.cancel();
  }
  // A stopped "Find PCs" frees its card without a report.
  if (pcSearch) {
    var stopped = pcSearch;
    pcSearch = null;
    stopped.onDone(null);
  }
  if (!subnetScan) {
    return;
  }

  subnetScan.stopped = true;
  subnetScan.controllers.forEach(function(controller) {
    controller.abort();
  });
  subnetScan = null;
}

// Asks every other address of the TV's /24 network for a GameStream host on the default port; each
// address is given up after 3 s. skip(ip) leaves an address out, onAnswer(ip, scan) gets each host
// that answers and onDone(scan) runs once every address has finished, unless the scan was stopped.
// Returns the scan (stopSubnetScanner stops it), or null when the TV's address is unknown.
function scanSubnet(skip, onAnswer, onDone) {
  var localIp = (typeof webapis !== 'undefined' && webapis.network) ? webapis.network.getIp() : null;
  if (!localIp) {
    console.warn('%c[main.js, scanSubnet]', 'color: orange;', 'Could not determine local IP; skipping discovery.');
    return null;
  }
  var parts = localIp.split('.');
  if (parts.length !== 4) {
    console.warn('%c[main.js, scanSubnet]', 'color: orange;', 'Unexpected local IP format; skipping discovery.');
    return null;
  }

  var subnet = parts[0] + '.' + parts[1] + '.' + parts[2];
  var addresses = [];
  for (var i = 1; i <= 254; i++) {
    var address = subnet + '.' + i;
    if (address !== localIp && !(skip && skip(address))) addresses.push(address);
  }
  var scan = { controllers: [], pending: addresses.length, stopped: false };
  subnetScan = scan;
  console.log('%c[main.js, scanSubnet]', 'color: green;', 'Starting a local network scan.');

  function probeFinished() {
    scan.pending--;
    if (scan.pending > 0) return;
    if (subnetScan === scan) subnetScan = null;
    if (!scan.stopped && onDone) onDone(scan);
  }

  addresses.forEach(function(ip) {
    var controller = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    if (controller) {
      scan.controllers.push(controller);
    }
    var timeoutId = setTimeout(function() {
      if (controller) {
        controller.abort();
      }
    }, 3000);

    fetch('http://' + ip + ':47989/serverinfo', controller ? { signal: controller.signal } : {})
      .then(function(response) {
        if (!scan.stopped && response.ok) {
          console.log('%c[main.js, scanSubnet]', 'color: gray;', 'Operation recorded; private details omitted.');
          onAnswer(ip, scan);
        }
      })
      .catch(function() {})
      .then(function() {
        clearTimeout(timeoutId);
        probeFinished();
      });
  });
  if (!addresses.length) {
    subnetScan = null;
    if (onDone) onDone(scan);
  }
  return scan;
}

// "Find PCs" on the PC list: the same local network scan as the first start, on request and also
// when PCs are saved. New PCs appear on the grid to be paired; PCs already on the grid are not added
// again. One search at a time, never during a stream. onDone(count) runs once every answer has been
// checked, with the number of new PCs, or with null when the search was stopped.
var pcSearch = null;

function searchForPcs(onDone) {
  if (isInGame || pcSearch || typeof onDone !== 'function') return false;
  stopSubnetScanner();
  var search = { onDone: onDone, added: 0, pending: 0, scanned: false };
  var finish = function() {
    if (pcSearch !== search || !search.scanned || search.pending > 0) return;
    pcSearch = null;
    onDone(search.added);
  };
  pcSearch = search;
  var scan = null;
  try {
    scan = scanSubnet(null, function(ip, current) {
      search.pending++;
      findNvService('ipv4:' + ip, current, function(added) {
        if (added) search.added++;
        search.pending--;
        finish();
      });
    }, function() { search.scanned = true; finish(); });
  } catch (error) {
    scan = null;
  }
  if (!scan) {
    if (pcSearch === search) pcSearch = null;
    return false;
  }
  return true;
}

function startSubnetScanner() {
  stopSubnetScanner();

  try {
    scanSubnet(null, function(ip, scan) { findNvService('ipv4:' + ip, scan); }, null);
  } catch (error) {
    stopSubnetScanner();
    console.error('%c[main.js, startSubnetScanner]', 'color: gray;', 'Operation failed; private details omitted.');
  }
}

// A paired PC that stopped answering at every saved address may have a new IP from the router. Look
// for it on the local network (menu only, never during a stream) and keep the new address only after
// the PC proves over HTTPS, with its pinned key, that it is the same PC: another PC never takes its
// place. One search at a time; a second request for the same PC joins it. After a search that did not
// find the PC (most likely it is off) the next one waits a minute. onFound(host) runs once it is found.
var movedSearch = null, movedMisses = {}, MOVED_RETRY_MS = 60000;

function findMovedPc(host, onFound) {
  if (!host || !host.ppkstr || !host.serverUid || typeof onFound !== 'function') return false;
  if (isInGame || (typeof document !== 'undefined' && document.hidden)) return false;
  if (movedSearch) {
    if (movedSearch.host !== host) return false;
    movedSearch.callbacks.push(onFound);
    return true;
  }
  if (subnetScan) return false;
  var uid = host.serverUid, missed = movedMisses[uid];
  if (missed !== undefined && Date.now() - missed < MOVED_RETRY_MS) return false;

  var known = {};
  [host.address, host.localAddress, host.userEnteredAddress, host.externalIP].forEach(function(address) {
    if (address) known[address] = true;
  });
  var search = { host: host, callbacks: [onFound], scope: createMenuRequestScope(), checks: Promise.resolve(), scan: null };
  var current = function() { return movedSearch === search && search.scope.active && !isInGame; };
  var finish = function(found) {
    if (movedSearch !== search) return;
    movedSearch = null;
    if (found) delete movedMisses[uid]; else movedMisses[uid] = Date.now();
    search.scope.cancel();
    if (search.scan && subnetScan === search.scan) stopSubnetScanner();
    if (!found) return;
    search.callbacks.forEach(function(callback) {
      try { callback(host); } catch (e) { console.error('%c[main.js, findMovedPc]', 'color: gray;', 'Operation failed; private details omitted.'); }
    });
  };
  var verify = function(ip) {
    if (!current()) return;
    var probe = new NvHTTP(ip, host.clientUid, '', host.macAddress);
    probe.serverUid = uid; probe.ppkstr = host.ppkstr; probe.paired = true;
    probe.httpPort = host.httpPort; probe.httpsPort = host.httpsPort;
    return probe.refreshServerInfoAtAddress(ip, search.scope).then(function() {
      if (!current()) return;
      host.address = ip;
      saveHosts();
      console.log('%c[main.js, findMovedPc]', 'color: gray;', 'Operation recorded; private details omitted.');
      finish(true);
    }, function() {});
  };

  movedSearch = search;
  try {
    search.scan = scanSubnet(function(ip) { return known[ip] === true; }, function(ip) {
      search.checks = search.checks.then(function() { return verify(ip); });
    }, function() {
      search.checks.then(function() { finish(false); });
    });
  } catch (error) {
    search.scan = null;
  }
  if (!search.scan) {
    movedSearch = null;
    search.scope.cancel();
    return false;
  }
  return true;
}
