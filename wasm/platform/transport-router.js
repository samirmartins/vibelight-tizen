// Routes Library and session lifecycle between WASM (default) and WebRTC.
// Strictly menu-driven: zero timers, sockets or WebRTC objects are created in WASM mode.
var TransportRouter = (function() {
  'use strict';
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
      badge.disabled = true;
      badge.classList.remove('transport-badge-switchable');
      return;
    }
    badge.hidden = false;
    badge.disabled = !activeHost.canSwitch;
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

  return {
    current: function() { return activeTransport; },
    host: function() { return activeHost; },
    setHost: setHost,
    clearHost: clearHost
  };
})();
