// Menu-only PC checks, one-shot recovery and explicit play requests.
// A refresh can carry a pending Play forward. Leaving the PC must discard it.
function createLibrarySession(ui) {
  var el = ui.el, id = ui.id, render = ui.render, updateSelection = ui.updateSelection;
  var scope = null, epoch = 0, checking = false;
  var wakeScope = null;
  // What the last finished check found: 'online', 'offline' or 'unknown' (not checked, or checking).
  var reachState = 'unknown', wakePlay = null;
  // Play pressed while the PC is being checked: decided once that check has finished, so nothing ever says
  // "the PC is off" from an older answer. {appId}; the click already prepared the audio.
  var pendingPlay = null;
  // After a stream the host may still be closing its session: one more check before "unavailable".
  var afterStream = null, retryTimer = 0, stopGatewayWatch = null;
  var launchPending = false, launchTimer = 0;
  var refreshPending = null, refreshCovers = false;

  function hostReady() {
    var host = ui.host;
    return host.online && (!host.ppkstr || host._authenticatedOnline === true);
  }
  function valid(token) {
    var host = ui.host;
    return ui.active && !isInGame && !document.hidden && token === epoch && host &&
      (host.external === true || hosts[host.serverUid] === host);
  }
  function status(text) { el('libraryStatus').textContent = text; }
  function cancel() {
    if (typeof ReleaseUpdate !== 'undefined') ReleaseUpdate.cancel();
    if (typeof LibraryNavigation !== 'undefined') LibraryNavigation.viewChanged();
    epoch++;
    if (stopGatewayWatch) { stopGatewayWatch(); stopGatewayWatch = null; }
    if (scope) scope.cancel();
    ui.stopCovers();
    scope = null;
    checking = false;
    refreshPending = null; refreshCovers = false;
    if (wakeScope) wakeScope.cancel();
    wakeScope = null;
    abortWakePlay();
    clearTimeout(retryTimer); retryTimer = 0;
  }
  function leave(cancelLaunch) {
    dropPendingPlay();
    if (cancelLaunch && typeof startGame === 'function' && startGame.pending) startGame.pending.cancel();
    cancel();
    clearTimeout(launchTimer); launchTimer = 0; launchPending = false;
  }

  function connect(current, token) {
    return ui.host.connect(current).then(function(address) {
      if (!valid(token) || !current.active) throw new Error('Menu request cancelled');
      return address;
    });
  }
  function scheduleReturnCheck(token) {
    var host = ui.host;
    if (host.webrtcOnly) {
      host.online = false;
      reachState = 'unknown';
    }
    status('Checking PC...');
    clearTimeout(retryTimer);
    retryTimer = setTimeout(function() {
      retryTimer = 0;
      if (valid(token)) refresh(false);
    }, 4000);
  }
  function watchGateway(token, returning) {
    var host = ui.host;
    var gateway = host.webrtcOnly && host.gateway && host.gateway();
    if (!gateway) return;
    // A late disconnect can follow a successful catalog response. Only the
    // first connection after streaming gets a second try, never a retry loop.
    function disconnected() {
      if (!valid(token) || retryTimer) return;
      host.online = false;
      if (returning) scheduleReturnCheck(token);
      else {
        reachState = 'offline';
        status('Not connected to this host. Use Refresh PC and library.');
      }
      updateSelection();
    }
    if (gateway.ready === false) disconnected();
    else stopGatewayWatch = gateway.subscribe(function(message) {
      if (message.type === 'connection-closed') disconnected();
    });
  }
  function refresh(forceCovers) {
    if (!ui.active || isInGame || document.hidden) return Promise.resolve();
    if (refreshPending) {
      refreshCovers = refreshCovers || forceCovers === true;
      return refreshPending;
    }
    cancel(); scope = createMenuRequestScope();
    var host = ui.host, current = scope, token = epoch, reached = false;
    if (afterStream !== host) afterStream = null;
    var returningGateway = afterStream === host && host.webrtcOnly === true;
    if (returningGateway) afterStream = null;
    refreshCovers = forceCovers === true;
    checking = true; reachState = 'unknown';
    status('Checking PC...'); updateSelection();
    // Disk-only artwork is independent of network discovery, including a cold
    // menu/offline PC. Never queue downloads in front of the status request.
    var cached = render(false, true), cachedGame = host.currentGame;
    // One bounded startup/return check only. No retry loop or wake intent.
    refreshPending = current.request(function() {
      return connect(current,token);
    }, 26000).then(function() {
        reached = true; reachState = 'online'; afterStream = null;
        if (!hostReady()) throw new Error('Sunshine is still starting.');
        if (!host.paired) throw new Error('Pair the device to access its library.');
        checking = host.webrtcOnly === true;
        status('PC online · Loading games...'); updateSelection();
        return host.getAppListWithCacheFlush(current);
    }).then(function(value) {
      if (!valid(token)) return;
      var changed = ui.storeCatalog(value);
      checking = false;
      status('PC online · ' + ui.apps.length + ' games');
      // Publish the new catalog and its card index together, even on a slow disk.
      var redraw = changed || cachedGame !== host.currentGame;
      var rendered = redraw && render(refreshCovers);
      watchGateway(token, returningGateway);
      if (host.online) resumePendingPlay();
      else if (!retryTimer) dropPendingPlay();
      if (redraw) return rendered;
      return cached.then(function() {
        if (valid(token)) return render(refreshCovers);
      });
    }, function(error) {
      if (!valid(token)) return;
      checking = false;
      current.cancel();
      // A reachable unpaired PC is different from an offline PC.
      var closing = error && error.clientStreamStopping;
      if (!reached && !closing) { host.online = false; reachState = 'offline'; }
      // No response cannot distinguish a powered-off PC from a slow Sunshine,
      // firewall or network failure. Do not claim to have measured its power.
      // A gateway can still be releasing media when authentication or the first list request runs.
      var retryGateway = returningGateway && (reached || !error || !error.code || error.unreachable || error.code === 'gateway-websocket');
      if (!closing && (retryGateway || (!reached && afterStream && !(error && error.unreachable)))) {
        afterStream = null;
        scheduleReturnCheck(token);
        return cached;
      }
      if (reached && !host.paired) status('Pairing required · Open Devices.');
      else status(closing ? 'Previous stream is still closing. Retry shortly.' : !reached ? 'PC unavailable. Turn it on or use Wake PC, then use Refresh PC and library.' : 'Games unavailable · Use Refresh PC and library.');
      if (host.webrtcOnly) dropPendingPlay();
      else resumePendingPlay();
      // The PC may have a new IP from the router: search the local network, then check it again.
      if (!reached && !closing && host.external === true) {
        // A gateway is found again by its own identity, not by the WASM subnet search.
        if (typeof WebRtcBridge !== 'undefined' && typeof WebRtcBridge.followMovedHost === 'function') {
          WebRtcBridge.followMovedHost(host, function() { if (valid(token)) refresh(false); });
        }
      } else if (!reached && !closing && typeof findMovedPc === 'function') {
        findMovedPc(host, function() { if (valid(token)) refresh(false); });
      }
      return cached;
    }).then(function() {
      if (!valid(token)) return;
      refreshPending = null; refreshCovers = false; updateSelection();
    });
    updateSelection();
    return refreshPending;
  }

  function launch(appId, audioReady) {
    var chosenHost = ui.host;
    afterStream = chosenHost;
    ui.recordLaunch(appId);
    cancel(); updateSelection();
    launchPending = true;
    clearTimeout(launchTimer);
    launchTimer = setTimeout(function() { launchPending = false; launchTimer = 0; },2000);
    // Keep the original manual launcher in the user's audio gesture.
    // A host that is not a WASM PC (a WebRTC gateway) starts the stream itself.
    if (chosenHost.external === true && typeof chosenHost.play === 'function') chosenHost.play(appId, audioReady);
    else startGame(chosenHost,appId,audioReady);
  }
  function play(appId) {
    if (!ui.active || isInGame || launchPending || !ui.apps.some(function(app) { return app.id === id(appId); })) return;
    appId = id(appId); ui.select(appId);
    var host = ui.host;
    if (!host.paired) { snackbarLog('Pair this PC in Devices before playing.'); return; }
    if (wakePlay || pendingPlay) return;
    if ((checking && refreshPending) || (host.webrtcOnly && retryTimer)) {
      // A check is running: wait for its answer. This click is the gesture that lets the audio start.
      prepareStreamAudio();
      var notice = el('libraryWaiting'), title = ui.picked().title;
      if (notice) notice.hidden = true;
      pendingPlay = { appId: appId, timer: setTimeout(function() {
        if (!pendingPlay || !notice) return;
        notice.textContent = 'Preparing ' + title + '… Checking connection. Back to cancel.';
        notice.hidden = false;
      }, 200) };
      return;
    }
    decidePlay(appId, false);
  }
  function decidePlay(appId, audioPrepared) {
    var mode = wakeMode();
    if (mode === 'ask') { askWakePlay(appId, audioPrepared); return; }
    if (mode === 'wake') { if (!audioPrepared) prepareStreamAudio(); startWakePlay(appId, true); return; }
    launch(appId, audioPrepared);
  }
  function releasePlayAudio() {
    if (typeof stopAudioScheduler === 'function') stopAudioScheduler(true);
  }
  // The check that Play was waiting for has an answer (or the library is leaving).
  function clearWaiting() {
    clearTimeout(pendingPlay.timer);
    pendingPlay = null;
    var notice = el('libraryWaiting');
    if (notice) notice.hidden = true;
  }
  function resumePendingPlay() {
    var pending = pendingPlay;
    if (!pending) return;
    clearWaiting();
    if (!ui.active || isInGame || !ui.apps.some(function(app) { return app.id === pending.appId; })) { releasePlayAudio(); return; }
    decidePlay(pending.appId, true);
  }
  function dropPendingPlay() {
    if (!pendingPlay) return false;
    clearWaiting();
    releasePlayAudio();
    return true;
  }
  // Wake and play. Only a finished check that found the PC off, with a MAC to wake, changes what
  // Play does; everything else starts the game exactly as before. This runs before a stream.
  function wakeMode() {
    if (typeof WakeAndPlay === 'undefined') return 'play';
    var host = ui.host;
    return WakeAndPlay.decide({ policy: WakeAndPlay.policy(localStorage), state: reachState,
      mac: normalizeWakeMac(host.wakeMacOverride || host.macAddress) });
  }
  // Where the focus returns when the wake dialog closes: the chosen game's card, or Play when the
  // card is not on screen.
  function wakeOpener(appId) {
    var card = el('game-container-' + appId);
    return card && card.parentNode === el('game-grid') ? 'game-container-' + appId : 'libraryPlay';
  }
  function askWakePlay(appId, audioPrepared) {
    if (isDialogOpen) return;
    var answered = false;
    function answer(kind) {
      if (answered) return;
      answered = true;
      var saved = WakeAndPlay.remembered(kind, el('wakePlayRemember').checked === true);
      if (saved) WakeAndPlay.setPolicy(localStorage, saved);
      if (kind === 'wake') {
        // This click is the user gesture that lets the audio start later.
        prepareStreamAudio(); startWakePlay(appId, false); return;
      }
      closeUtilityDialog('wakePlayDialog');
      if (kind === 'try') launch(appId,false);
      else if (audioPrepared) releasePlayAudio();
    }
    el('wakePlayTitle').textContent = 'The PC is off';
    el('wakePlayStatus').textContent = 'Turn the PC on and start the game?';
    el('wakePlayNote').textContent = 'It only works if the PC is set up to turn on over the network (Wake-on-LAN).';
    el('wakePlayStatus').hidden = false; el('wakePlayNote').hidden = false; el('wakePlaySteps').hidden = true;
    ['wakePlayWake','wakePlayTry'].forEach(function(name) { el(name).style.display = ''; });
    el('wakePlayRememberRow').style.display = '';
    el('wakePlayRemember').checked = false;
    el('wakePlayWake').onclick = function() { answer('wake'); };
    el('wakePlayTry').onclick = function() { answer('try'); };
    el('wakePlayCancel').onclick = function() { answer('cancel'); };
    openUtilityDialog('wakePlayDialog', ['wakePlayWake','wakePlayTry','wakePlayCancel','wakePlayRemember'], 'wakePlayCancel', wakeOpener(appId));
  }
  function endWakePlay(result, current) {
    if (wakePlay !== current) return;
    wakePlay = null;
    clearTimeout(current.tick);
    current.scope.cancel();
    closeUtilityDialog('wakePlayDialog');
    if (result === 'ready') {
      // The PC answered: show it as on before the game starts.
      reachState = 'online'; ui.host.online = true;
      status('PC online'); updateSelection();
      launch(current.appId, true); return;
    }
    // Nothing starts: give the prepared audio back.
    releasePlayAudio();
    if (result === 'timeout') {
      // The wait is WakeAndPlay.LIMIT_MS (120 s), told here as 2 minutes.
      status('The PC did not respond in 2 minutes. Check that it is on the network by cable and that Wake-on-LAN is enabled.');
      snackbarLog('The PC did not respond in 2 minutes. Check that it is on the network by cable and that Wake-on-LAN is enabled.');
    } else if (result === 'send-failed') {
      snackbarLog('Could not send the wake signal. Check the saved MAC and the local network.');
    }
    updateSelection();
  }
  function startWakePlay(appId, openDialog) {
    var host = ui.host;
    var current = { appId: appId, scope: createMenuRequestScope(), handle: null, tick: 0 };
    wakePlay = current;
    el('wakePlayTitle').textContent = 'Waking the PC';
    // The steps of the wait: what is done, what is being waited for (with the clock) and what comes next.
    el('wakePlayStatus').hidden = true; el('wakePlayNote').hidden = true; el('wakePlaySteps').hidden = false;
    el('wakePlayStepSent').textContent = '… Sending the wake signal';
    el('wakePlayStepStart').textContent = '○ Start the game';
    // The seconds count one by one, from the real time, and the screen shows the longest wait.
    var started = Date.now(), longest = Math.round(WakeAndPlay.LIMIT_MS / 1000);
    function showElapsed() {
      el('wakePlayStepWait').textContent = '… Waiting for the PC to answer: ' +
        Math.max(0, Math.floor((Date.now() - started) / 1000)) + ' s of a maximum of ' + longest + ' s';
    }
    function tick() { showElapsed(); current.tick = setTimeout(tick, 1000); }
    showElapsed();
    current.tick = setTimeout(tick, 1000);
    ['wakePlayWake','wakePlayTry','wakePlayRememberRow'].forEach(function(name) { el(name).style.display = 'none'; });
    el('wakePlayCancel').onclick = function() { if (current.handle) current.handle.cancel(); };
    if (openDialog) {
      openUtilityDialog('wakePlayDialog', ['wakePlayCancel'], 'wakePlayCancel', wakeOpener(appId));
    } else {
      Views.UtilityDialog.controls = ['wakePlayCancel'];
    }
    focusElement('wakePlayCancel');
    current.handle = WakeAndPlay.wait({
      send: function() {
        return current.scope.request(function() { return host.sendWOL(); }, 8000).then(function(value) {
          if (wakePlay === current) el('wakePlayStepSent').textContent = '✔ Wake signal sent';
          return value;
        });
      },
      // The PC counts as ready once Sunshine answers and the saved pairing is accepted.
      probe: function() {
        var check = createMenuRequestScope();
        return check.request(function() { return host.connect(check); }, 8000).then(function() {
          check.cancel(); return hostReady();
        }, function() { check.cancel(); return false; });
      },
      setTimeout: function(fn, ms) { return setTimeout(fn, ms); },
      clearTimeout: function(id) { clearTimeout(id); },
      now: function() { return Date.now(); }
    });
    current.handle.promise.then(function(outcome) { endWakePlay(outcome.result, current); });
  }
  function abortWakePlay() {
    if (wakePlay && wakePlay.handle) wakePlay.handle.cancel();
  }
  function wake() {
    var host = ui.host;
    if (!ui.active || isInGame || wakeScope) return;
    if (!normalizeWakeMac(host.wakeMacOverride || host.macAddress)) {
      WakeHost.open(host); return;
    }
    var current = createMenuRequestScope(), token = epoch;
    wakeScope = current; updateSelection();
    current.request(function() { return host.sendWOL(); },8000).then(function() {
      if (valid(token) && wakeScope === current) {
        status('Wake signal sent. Press Play when the PC is ready.');
        snackbarLog('Wake signal sent. This does not confirm the PC is awake.');
      }
    },function() {
      if (valid(token) && wakeScope === current) snackbarLog('Could not send the wake signal. Check the saved MAC and the local network.');
    }).then(function() {
      if (wakeScope !== current) return;
      current.cancel(); wakeScope = null;
      if (valid(token)) updateSelection();
    });
  }

  return {
    get epoch() { return epoch; },
    get waking() { return !!wakeScope; },
    get launching() { return launchPending; },
    valid: valid, hostReady: hostReady, wakeMode: wakeMode,
    refresh: refresh, play: play, wake: wake, leave: leave, cancelWaiting: dropPendingPlay
  };
}
