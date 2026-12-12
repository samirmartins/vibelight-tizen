// Routes Library and session lifecycle between WASM (default) and WebRTC.
// Strictly menu-driven: zero timers, sockets or WebRTC objects are created in WASM mode.
var TransportRouter = (function() {
  'use strict';
  var WASM_ONLY_SETTINGS = {
    framePacingSwitch: true,
    gameModeSwitch: true,
    jitterSlider: true
  };
  var activeTransport = 'wasm';
  var activeHost = null;

  function el(id) {
    return typeof document !== 'undefined' && document ? document.getElementById(id) : null;
  }

  function renderBadge() {
    // Settings that only WASM honours are marked while a WebRTC host is open (and unmarked otherwise).
    if (typeof WebRtcBridge !== 'undefined' && typeof WebRtcBridge.applySettingsModeBadges === 'function') WebRtcBridge.applySettingsModeBadges(activeHost ? activeTransport : 'wasm');
    var badge = el('transportBadge');
    var label = el('transportBadgeLabel');
    if (!badge) return;
    if (!activeHost) {
      badge.hidden = true;
      badge.classList.remove('transport-badge-switchable');
      return;
    }
    badge.hidden = false;
    badge.setAttribute('data-transport', activeTransport);
    badge.classList.toggle('transport-badge-switchable', !!activeHost.canSwitch);
    if (label) {
      label.textContent = activeTransport === 'webrtc' ? 'WebRTC' : 'WASM';
    }
  }

  function setHost(host, preferredTransport) {
    activeHost = host || null;
    if (!activeHost) {
      clearHost();
      return;
    }
    if (preferredTransport === 'webrtc' || preferredTransport === 'wasm') {
      activeTransport = preferredTransport;
    } else {
      activeTransport = activeHost.defaultTransport === 'webrtc' ? 'webrtc' : 'wasm';
    }
    renderBadge();
  }

  function clearHost() {
    activeHost = null;
    activeTransport = 'wasm';
    var video = el('webrtcVideo');
    if (video) video.hidden = true;
    renderBadge();
  }

  function switchTo(nextTransport, teardown) {
    if (nextTransport !== 'wasm' && nextTransport !== 'webrtc') return false;
    if (!activeHost || !activeHost.canSwitch) return false;
    if (activeTransport === nextTransport) return true;
    if (typeof teardown === 'function') teardown();
    var video = el('webrtcVideo');
    if (video && nextTransport === 'wasm') video.hidden = true;
    activeTransport = nextTransport;
    renderBadge();
    return true;
  }

  function isWasmOnlySetting(settingId) {
    return !!WASM_ONLY_SETTINGS[String(settingId || '')];
  }

  return {
    current: function() { return activeTransport; },
    host: function() { return activeHost; },
    setHost: setHost,
    clearHost: clearHost,
    switchTo: switchTo,
    isWasmOnlySetting: isWasmOnlySetting
  };
})();
