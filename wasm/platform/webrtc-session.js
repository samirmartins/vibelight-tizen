// One stream with a WebRTC host: the TV's own stream settings become the engine's request, the engine's SessionController
// runs the conversation, and everything is released when it ends, however it ends. No DOM beyond the <video> it is given,
// no timers of its own; the app (webrtc-bridge.js) decides what the screen does around it.
var WebRtcSession = (function() {
  'use strict';
  var AUDIO_CHANNELS = { Stereo: 2, '51Surround': 6, '71Surround': 8 };
  var FIELD_FIXES = [
    ['resolution', function(s, d) { s.width = d.width; s.height = d.height; }],
    ['frame rate', function(s, d) { s.fps = d.fps; }],
    ['video codec', function(s, d) { s.codec = d.codec; }],
    ['bitrate', function(s, d) { s.bitrateKbps = d.bitrateKbps; }],
    ['audio', function(s, d) { s.audioChannels = d.audioChannels; }],
    ['HDR', function(s, d) { s.hdr = d.hdr; }]
  ];

  // current: the values of the Settings screen (resolution "W:H", frame rate, bitrate in Mbps, codec, HDR, audio name).
  function settingsFrom(current, defaults, deviceKind, caps) {
    var size = String(current.resolution || '').split(':');
    var options = {};
    if (deviceKind === "android" && caps && caps.captureBounds === true) options.captureBounds = true;
    ['rumble', 'mouseByStart', 'fullRange', 'playHostAudio', 'optimizeGames', 'disableWarnings', 'sortAppsDescending', 'ipAddressFieldMode'].forEach(function(key) {
      if (typeof current[key] === 'boolean') options[key] = current[key];
    });
    return Object.assign({}, defaults, options, {
      width: Number(size[0]), height: Number(size[1]), fps: Number(current.frameRate),
      codec: String(current.codec || 'H264').toLowerCase(), bitrateKbps: Math.round(Number(current.bitrate) * 1000),
      hdr: !!current.hdr, audioChannels: AUDIO_CHANNELS[current.audio] || 2
    });
  }

  // Which setting stops the engine from making a request, or null: the owner is told what to change.
  function problemWith(current, preferences) {
    var settings = settingsFrom(current, preferences.defaults);
    var valid = function(s) { try { preferences.streamRequest('1', s); return true; } catch (e) { return false; } };
    if (valid(settings)) return null;
    for (var i = 0; i < FIELD_FIXES.length; i++) {
      var fixed = Object.assign({}, settings);
      FIELD_FIXES[i][1](fixed, preferences.defaults);
      if (valid(fixed)) return FIELD_FIXES[i][0];
    }
    return 'settings';
  }

  // Android's advertised profile is deliberately narrower than a PC gateway.
  // Refuse unsupported quality settings. Compatible switches affect this
  // session only and are always accompanied by an explicit owner-facing notice.
  function androidPlan(current, caps, defaults) {
    var values = Object.assign({}, current), notice = [], settings = settingsFrom(current, defaults);
    function reject(problem) { return { values:values, notice:null, problem:problem }; }
    if (!caps || !Array.isArray(caps.videoModes)) return reject('Android host capabilities unavailable. Refresh the host and try again.');
    var mode = caps.videoModes.filter(function(item) { return item.width === settings.width && item.height === settings.height && item.fps === settings.fps; })[0];
    if (!mode) return reject('Android host does not support this resolution and frame rate. Change the stream settings.');
    if (settings.hdr && caps.hdr !== true) return reject('Android host does not support HDR. Choose SDR.');
    if (Array.isArray(caps.audioChannels) && caps.audioChannels.indexOf(settings.audioChannels) === -1) return reject('Android host supports stereo only. Change the audio setting.');
    var range = caps.bitrateRangeKbps;
    if (range && (settings.bitrateKbps > range.max || settings.bitrateKbps < range.min)) return reject('Android host bitrate range: ' + range.min / 1000 + '–' + range.max / 1000 + ' Mbps. Choose a supported bitrate.');
    var codecs = Array.isArray(mode.codecs) ? mode.codecs : caps.codecs;
    if (!Array.isArray(codecs) || codecs.indexOf(settings.codec) === -1) {
      if (settings.codec === 'hevc' && !settings.hdr && Array.isArray(codecs) && codecs.indexOf('h264') !== -1) {
        values.codec = 'H264'; notice.push('H.264 (SDR), same bitrate');
      } else return reject('Android host does not support this video codec. Change the stream settings.');
    }
    [['fullRange','full range'], ['playHostAudio','host audio control'], ['optimizeGames','game optimization']].forEach(function(entry) {
      if (settings[entry[0]] && caps[entry[0]] === false) {
        values[entry[0]] = false; notice.push(entry[1] + ' unavailable');
      }
    });
    return {values:values,notice:notice.length ? 'Android host adjustment: ' + notice.join(' · ') + '.' : null,problem:null};
  }

  // Offer only modes advertised by the phone and accepted by the TV.
  function androidAlternative(current, caps, preferences) {
    if (!caps || !Array.isArray(caps.videoModes)) return null;
    var requested = settingsFrom(current, preferences.defaults);
    var modes = caps.videoModes.slice().filter(function(mode) {
      return mode && mode.width <= requested.width && mode.height <= requested.height && mode.fps <= requested.fps;
    }).sort(function(a,b) { return b.width - a.width || b.fps - a.fps; });
    for (var i = 0; i < modes.length; i++) {
      var mode = modes[i], range = caps.bitrateRangeKbps;
      var codecs = mode.codecs || caps.codecs;
      if (!Array.isArray(codecs)) continue;
      var codec = [requested.codec,'hevc','h264'].find(function(c) { return codecs.indexOf(c) !== -1; });
      if (!codec) continue;
      var values = Object.assign({}, current, {
        resolution: mode.width + ':' + mode.height, frameRate: String(mode.fps),
        codec: codec.toUpperCase(), hdr: requested.hdr && caps.hdr === true && codec !== 'h264'
      });
      if (range) values.bitrate = Math.max(range.min, Math.min(range.max, requested.bitrateKbps)) / 1000;
      if (Array.isArray(caps.audioChannels) && caps.audioChannels.indexOf(requested.audioChannels) < 0) values.audio = 'Stereo';
      var plan = androidPlan(values, caps, preferences.defaults);
      if (!plan.problem && !problemWith(plan.values, preferences)) return plan.values;
    }
    return null;
  }

  // Use the common menu's persisted profiles without copying secrets or changing
  // either storage schema. Read only at session preparation; the engine freezes them.
  function controllerStorage(storage) {
    return {getItem: function(key) {
      if (key === 'vibelight.webrtc.controller-mapping.v2' && typeof ControllerMapping !== 'undefined')
        return JSON.stringify(ControllerMapping.get());
      if (key === 'vibelight.webrtc.controller-tuning.v2' && typeof ControllerTuning !== 'undefined')
        return JSON.stringify(ControllerTuning.get());
      return storage.getItem(key);
    }};
  }

  // deps: runtime, video, storage, onState(state), onError(message, problem?), onEnded(reason), mediaFactory?, inputFactory?
  function create(deps) {
    var run = null;
    var rt = deps.runtime;

    function warningPanel(state, value) {
      var panel = deps.document && deps.document.getElementById('connection-warnings');
      if (!panel) return;
      var show = value === 'poor' && !state.settings.disableWarnings && !state.ended && state.controller.state === 'streaming';
      var message = 'Poor network connection';
      panel.textContent = show ? (typeof MenuI18n !== 'undefined' ? MenuI18n.text(message) : message) : '';
      panel.style.display = show ? 'block' : 'none';
      panel.style.background = show ? 'rgba(0, 0, 0, 0.5)' : 'transparent';
    }

    function statsPanel() {
      return deps.document && deps.document.getElementById('performance-stats');
    }
    function renderStats(state) {
      var panel = statsPanel();
      if (!panel || run !== state || !state.sampler) return;
      panel.style.display = state.statsVisible ? 'block' : 'none';
      if (state.statsVisible) {
        panel.textContent = rt.DiagnosticReport.liveSummary(state.sampler.snapshot(), state.settings, state.host.deviceKind).map(function(row) {
          return row[0] + ': ' + row[1];
        }).join('\n');
      }
    }
    function toggleStats() {
      var state = run;
      if (!state || state.controller.state !== 'streaming' || !rt.DiagnosticReport) return false;
      if (!state.sampler) {
        state.sampler = new rt.DiagnosticsSampler.WebRtcDiagnosticsSampler({
          getPeer: function() { return state.media.peer; },
          getStats: function() { return state.media.peer ? state.media.peer.getStats() : Promise.reject(new Error('No WebRTC peer')); },
          video: deps.video, fps: state.settings.fps
        });
        state.statsStarted = Date.now();
        state.sampler.onSample = function() { renderStats(state); };
        state.controller.onHostStats = function(message) { if (state.sampler) state.sampler.noteHost(message); };
        state.sampler.start();
        if (deps.onStatus) deps.onStatus('Statistics stay on this TV. Nothing is sent. History: Settings → Diagnosis.');
      }
      state.statsVisible = !state.statsVisible;
      renderStats(state);
      return true;
    }
    function finishStats(state) {
      var panel = statsPanel();
      if (panel) { panel.style.display = 'none'; panel.textContent = ''; }
      if (!state.sampler) return;
      try {
        var summary = state.sampler.stop(), now = Date.now();
        if (!summary || !summary.groups || typeof DiagnosticHistory === 'undefined') return;
        var games = state.host._memCachedApplist || [];
        var game = games.filter(function(app) { return state.host.appIdFor(app.id) === state.appId; })[0];
        var record = {id:rt.diagnosticId(),savedAt:now,context:{
          version:typeof appInfo !== 'undefined' ? appInfo.version : '5.0.2',
          build:typeof BUILD_COMMIT !== 'undefined' ? BUILD_COMMIT : null,
          variant:'WebRTC',settings:state.settings,title:game ? game.title : '',
          durationMs:Math.max(0,now-state.startedAt),recordedMs:Math.max(0,now-state.statsStarted),
          deviceKind:state.host.deviceKind,
          facts:rt.describeMediaFacts(Object.assign({}, state.media.mediaFacts ? state.media.mediaFacts() : {}, {
            userAgent:typeof navigator !== 'undefined' ? navigator.userAgent : '', gateway:state.controller.mediaFacts
          })),
          engine:state.sampler.engineFacts()
        },groups:summary.groups,notes:summary.notes};
        var store = new rt.WasmHistoryStore({storage:deps.storage,history:DiagnosticHistory,
          tv:typeof modelName !== 'undefined' ? modelName : 'TV',
          tizen:typeof platformVer !== 'undefined' ? platformVer : ''
        });
        if (!store.add(record).saved && deps.onStatus) deps.onStatus('Could not save the WebRTC diagnosis on this TV.');
      } catch (e) {
        if (deps.onStatus) deps.onStatus('Could not save the WebRTC diagnosis on this TV.');
      }
      state.sampler = null;
    }

    function finish(reason) {
      var current = run;
      if (!current || current.ended) return;
      current.ended = true;
      warningPanel(current,null);
      finishStats(current);
      try { current.controller.dispose(); } catch (e) {}
      try { current.input.stop(); } catch (e) {}
      var video = deps.video;
      if (video) {
        try { video.pause(); } catch (e) {}
        try { video.srcObject = null; } catch (e) {}
        video.hidden = true;
      }
      try { current.host.close(); } catch (e) {}
      run = null;
      if (typeof deps.onEnded === 'function') deps.onEnded(reason);
    }

    function start(host, appId, current) {
      if (run) return Promise.resolve({ status: 'busy' });
      var problem = problemWith(current, rt.Preferences);
      if (problem) {
        if (typeof deps.onError === 'function') deps.onError(problem, problem);
        return Promise.resolve({ status: 'failed', problem: problem });
      }
      var gateway = host.gateway();
      if (!gateway || !gateway.ready) {
        if (typeof deps.onError === 'function') deps.onError('Not connected to this host.', null);
        return Promise.resolve({ status: 'failed', problem: null });
      }
      var settings = settingsFrom(current, rt.Preferences.defaults, host.deviceKind, gateway.capabilities);
      // The common DOM overlay owns navigation while open. The WebRTC input
      // loop only opens/toggles it, and sends no controller input while masked.
      var overlay = {
        isOpen: function() { return false; },
        isClosing: function() { return false; },
        open: function() { return typeof StreamOverlay !== 'undefined' && StreamOverlay.open(); },
        handlePads: function() {},
        toggleStatistics: toggleStats,
        terminate: function() { if (typeof StreamOverlay !== 'undefined') StreamOverlay.close(true); }
      };
      var input = deps.inputFactory ? deps.inputFactory()
        : new rt.GameplayInput.GameplayInput(new rt.ControllerMapping.ControllerMapping(controllerStorage(deps.storage), function() { return false; }), undefined, undefined, undefined, null, overlay);
      if (deps.document && deps.video && input.attach) input.attach(deps.document, deps.video);
      if (deps.onStatus) input.onStatus = deps.onStatus;
      var media = deps.mediaFactory ? deps.mediaFactory(gateway, input)
        : new rt.WebRtcMedia.WebRtcMedia(deps.video, function(message) { return gateway.send(message); }, function(channel) { input.channel(channel); });
      var state = { ended: false, failed: false, terminated: false, host: host, input: input, media: media, controller: null,
        appId:appId, settings:settings, startedAt:Date.now(), sampler:null, statsVisible:false };
      var refresh = { start: function() {}, stop: function() {}, rateX100: function() {
        var rate = typeof window !== 'undefined' ? window._mlDisplayRefreshX100 : undefined;
        return Number.isInteger(rate) && rate >= 2000 && rate <= 24000 ? rate : undefined;
      } };
      var controller = new rt.SessionController.SessionController(gateway, media, input, function(next) {
        if (typeof deps.onState === 'function') deps.onState(next);
        if (next === 'streaming' && deps.video) {
          deps.video.hidden = false;
          if (deps.video.focus) deps.video.focus();
          warningPanel(state,state.controller.connection);
        }
        // The reason is known a moment later (the termination notice follows the state change).
        if (next === 'idle') Promise.resolve().then(function() {
          if (run === state && state.controller.state === 'idle') finish(state.failed ? 'error' : state.terminated ? 'terminated' : 'stopped');
        });
      }, typeof globalThis !== 'undefined' ? globalThis : window, refresh);
      state.controller = controller;
      warningPanel(state,null);
      controller.onConnectionStatus = function(value) { warningPanel(state,value); };
      controller.onError = function(message) {
        state.failed = true;
        if (typeof deps.onError === 'function') deps.onError(String(message), null);
      };
      controller.onTerminated = function() { state.terminated = true; };
      controller.onNotice = function(message) { if (deps.onNotice) deps.onNotice(message); };
      run = state;
      return controller.start(appId, settings).then(function() { return { status: 'started' }; }, function(error) {
        if (!state.failed && typeof deps.onError === 'function') deps.onError(error && error.message ? error.message : 'Could not start the stream.', null);
        state.failed = true;
        finish('error');
        return { status: 'failed', problem: null, message: error && error.message };
      });
    }

    function stop() {
      var current = run;
      if (!current) return false;
      if (!current.controller.disconnect()) finish('stopped');
      return true;
    }

    function endHostGame() {
      var current = run;
      if (!current || current.controller.isEndingHostGame()) return false;
      if (typeof StreamOverlay !== 'undefined') StreamOverlay.busy(true);
      current.controller.endHostGame().catch(function(error) {
        if (run !== current || typeof StreamOverlay === 'undefined') return;
        StreamOverlay.busy(false);
        StreamOverlay.failed(error && error.message ? error.message : 'Could not close the game on the PC.');
      });
      return true;
    }

    return { start: start, stop: stop, suspend: function() { finish('hidden'); }, active: function() { return !!run; },
      pending: function() { return !!run && run.controller.state !== 'streaming'; },
      ending: function() { return !!run && run.controller.isEndingHostGame(); },
      suppressInput: function(on) { if (run) run.input.suppress(on); },
      sendInput: function(message) { if (!run) throw new Error('No active stream'); run.input.sendUser(message); },
      endHostGame: endHostGame, toggleStats: toggleStats,
      statsVisible: function() { return !!run && run.statsVisible; },
      statsRecording: function() { return !!run && !!run.sampler; }
    };
  }

  return { create: create, settingsFrom: settingsFrom, problemWith: problemWith, androidPlan: androidPlan, androidAlternative: androidAlternative, controllerStorage: controllerStorage };
})();
