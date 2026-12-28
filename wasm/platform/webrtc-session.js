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
  function settingsFrom(current, defaults) {
    var size = String(current.resolution || '').split(':');
    var options = {};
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

    function finish(reason) {
      var current = run;
      if (!current || current.ended) return;
      current.ended = true;
      run = null;
      try { current.controller.dispose(); } catch (e) {}
      try { current.input.stop(); } catch (e) {}
      var video = deps.video;
      if (video) {
        try { video.pause(); } catch (e) {}
        try { video.srcObject = null; } catch (e) {}
        video.hidden = true;
      }
      try { current.host.close(); } catch (e) {}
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
      var settings = settingsFrom(current, rt.Preferences.defaults);
      var input = deps.inputFactory ? deps.inputFactory()
        : new rt.GameplayInput.GameplayInput(new rt.ControllerMapping.ControllerMapping(controllerStorage(deps.storage), function() { return false; }));
      var media = deps.mediaFactory ? deps.mediaFactory(gateway, input)
        : new rt.WebRtcMedia.WebRtcMedia(deps.video, function(message) { return gateway.send(message); }, function(channel) { input.channel(channel); });
      var state = { ended: false, failed: false, terminated: false, host: host, input: input, controller: null };
      var refresh = { start: function() {}, stop: function() {}, rateX100: function() {
        var rate = typeof window !== 'undefined' ? window._mlDisplayRefreshX100 : undefined;
        return Number.isInteger(rate) && rate >= 2000 && rate <= 24000 ? rate : undefined;
      } };
      var controller = new rt.SessionController.SessionController(gateway, media, input, function(next) {
        if (typeof deps.onState === 'function') deps.onState(next);
        if (next === 'streaming' && deps.video) deps.video.hidden = false;
        // The reason is known a moment later (the termination notice follows the state change).
        if (next === 'idle') Promise.resolve().then(function() { finish(state.failed ? 'error' : state.terminated ? 'terminated' : 'stopped'); });
      }, typeof globalThis !== 'undefined' ? globalThis : window, refresh);
      state.controller = controller;
      controller.onError = function(message) {
        state.failed = true;
        if (typeof deps.onError === 'function') deps.onError(String(message), null);
      };
      controller.onTerminated = function() { state.terminated = true; };
      run = state;
      return controller.start(appId, settings).then(function() { return { status: 'started' }; }, function(error) {
        state.failed = true;
        finish('error');
        return { status: 'failed', problem: null, message: error && error.message };
      });
    }

    function stop() {
      var current = run;
      if (!current) return;
      if (!current.controller.disconnect()) finish('stopped');
    }

    return { start: start, stop: stop, suspend: function() { finish('hidden'); }, active: function() { return !!run; } };
  }

  return { create: create, settingsFrom: settingsFrom, problemWith: problemWith, controllerStorage: controllerStorage };
})();
