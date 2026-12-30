// Smart Hub policy: disconnect locally on hide, return to the menu on show.
// Visibility is event-only; menu probes may await bounded native cleanup.
var AppLifecycle = (function() {
  var epoch = 0, hidden = !!document.hidden, returnHost = null, returning = false;
  var restoreHostPolling = false;
  var stopWaiters = new Set();

  function streamStopped(generation) {
    stopWaiters.forEach(function(waiting) {
      if (waiting.generation !== generation) return;
      stopWaiters.delete(waiting);
      waiting.resolve();
    });
  }
  function waitForStreamStop(scope) {
    if (typeof Module === 'undefined' || typeof Module.isStreamStopping !== 'function' ||
        !Module.isStreamStopping()) return null;
    if (!scope.active) return Promise.reject(new Error('Menu request cancelled'));
    var waiting;
    var operation = new Promise(function(resolve) {
      waiting = { generation: Module.sessionGeneration, resolve: resolve };
      stopWaiters.add(waiting);
    });
    operation.cancel = function() { stopWaiters.delete(waiting); };
    // Menu-only, event-driven wait. No polling or host traffic during teardown.
    return scope.request(function() { return operation; }, 8000).catch(function(error) {
      if (scope.active) error.clientStreamStopping = true;
      throw error;
    });
  }

  function current(token) { return !document.hidden && !hidden && token === epoch; }
  function deferMenu(host) {
    if (!document.hidden && !hidden && !returning) return false;
    if (host) returnHost = host;
    isInGame = false;
    return true;
  }
  function changed() {
    var nextHidden = !!document.hidden;
    if (nextHidden === hidden) return;
    hidden = nextHidden;
    if (hidden) {
      // Dismiss a quit/start confirmation without invoking a host operation.
      var quitDialog = document.getElementById('quitAppDialog');
      if (quitDialog && quitDialog.open) {
        quitDialog.close();
        document.getElementById('quitAppDialogOverlay').style.display = 'none';
        isDialogOpen = false;
        Navigation.pop();
      }
      ++epoch;
      if (typeof startGame === 'function' && startGame.pending) startGame.pending.cancel();
      if (typeof StreamStartup !== 'undefined') StreamStartup.finish();
      if (typeof StreamSession !== 'undefined') StreamSession.reset();
      if (typeof api !== 'undefined' && api && api._quitOperation) api._quitOperation.cancel();
      if (isInGame && api) returnHost = api;
      if (typeof WebRtcBridge !== 'undefined' && WebRtcBridge.streamActive()) WebRtcBridge.suspendWebRtcStream();
      restoreHostPolling = typeof hostPollScopes !== 'undefined' && Object.keys(hostPollScopes).length > 0;
      // Invalidate menu work and pending user-launch continuations before JS
      // is frozen. Native visibility handling owns idempotent stream teardown.
      if (typeof stopHostDiscoveryTimer === 'function') stopHostDiscoveryTimer();
      else clearTimeout(startupScanTimer);
      stopPollingHosts();
      stopSubnetScanner();
      WakeHost.cancel();
      ConsoleLibrary.pause();
      Controller.stopWatching();
      Navigation.stop();
      stopDisplayRefreshEstimator();
      stopGamepadSnapshot();
      SessionDiagnostics.finish('App hidden');
      stopAudioScheduler(true);
      return;
    }

    var host = returnHost;
    returnHost = null;
    if (host) {
      // Also covers a platform that froze JS before native visibility delivery.
      // stopStream is idempotent; no host quit/launch/resume/WoL is requested.
      returning = true;
      try {
        if (host.external === true) {
          if (typeof WebRtcBridge !== 'undefined' && WebRtcBridge.streamActive()) WebRtcBridge.suspendWebRtcStream();
        } else if (typeof Module !== 'undefined' && typeof Module.stopStream === 'function') Module.stopStream();
      } catch (e) { console.warn('Client disconnect could not be completed.'); }
      finally { returning = false; returnHost = null; }
      isInGame = false;
      showApps(host);
    } else {
      ConsoleLibrary.resume();
      if (typeof scheduleHostDiscovery === 'function' && Navigation.isCurrent(Views.Hosts)) scheduleHostDiscovery(false, 1000);
      if (restoreHostPolling && !ConsoleLibrary.visible()) startPollingHosts();
    }
    restoreHostPolling = false;
    Controller.startWatching();
    Navigation.start();
    startDisplayRefreshEstimator();
    // The library restores its own control and scroll offset after focusing.
    if (!isDialogOpen && !ConsoleLibrary.visible()) Navigation.switch();
  }
  document.addEventListener('visibilitychange', changed);
  return { epoch: function() { return epoch; }, current: current, deferMenu: deferMenu,
    waitForStreamStop: waitForStreamStop, streamStopped: streamStopped };
})();
