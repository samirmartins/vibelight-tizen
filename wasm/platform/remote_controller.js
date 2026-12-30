// True when the focused element is a real text field, where Enter/Space belong to the browser.
function remoteFocusIsEditable() {
  const active = typeof document !== 'undefined' ? document.activeElement : null;
  if (!active) return false;
  if (active.isContentEditable) return true;
  const tag = String(active.tagName || '').toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag !== 'INPUT') return false;
  return !['checkbox', 'radio', 'range', 'button', 'submit', 'reset', 'image', 'file', 'color']
    .includes(String(active.type || '').toLowerCase());
}

// True when the focused element is any form field: its arrow keys keep their native behavior.
function remoteFocusIsFormField() {
  const active = typeof document !== 'undefined' ? document.activeElement : null;
  if (!active) return false;
  if (active.isContentEditable) return true;
  return ['INPUT', 'TEXTAREA', 'SELECT'].includes(String(active.tagName || '').toUpperCase());
}

// The app moves the focus itself; the browser must not also scroll the focused card's container.
function remoteCancelNativeArrow(e) {
  if (e.cancelable && !remoteFocusIsFormField()) e.preventDefault();
}

function remoteControllerHandler(e) {
  const keyCode = e.keyCode;
  if (typeof StreamOverlay !== 'undefined' && StreamOverlay.handleKey && StreamOverlay.handleKey(e)) {
    if (e.cancelable) e.preventDefault();
    return;
  }

  if (typeof ConsoleLibrary !== 'undefined' && ConsoleLibrary.input && !isInGame) ConsoleLibrary.input(null);
  const pairingDialog = typeof Views !== 'undefined' && Navigation.isCurrent &&
    (Navigation.isCurrent(Views.AddHostDialog) || Navigation.isCurrent(Views.DualPairingDialog));
  const numeric = pairingDialog && Navigation.isCurrent(Views.AddHostDialog) &&
    document.getElementById('ipAddressFieldModeSwitch').checked;
  if (numeric && ((keyCode >= 48 && keyCode <= 57) || (keyCode >= 96 && keyCode <= 105))) {
    if (e.cancelable) e.preventDefault();
    if (!e.repeat) Views.AddHostDialog.digit(keyCode - (keyCode >= 96 ? 96 : 48));
    return;
  }
  if (numeric && e.cancelable && [tvKey.KEY_UP, tvKey.KEY_DOWN, tvKey.KEY_LEFT, tvKey.KEY_RIGHT].includes(keyCode)) {
    e.preventDefault();
  }
  switch (keyCode) {
    case tvKey.KEY_UP:
      // Navigate in the up direction
      Navigation.up();
      remoteCancelNativeArrow(e);
      break;
    case tvKey.KEY_DOWN:
      // Navigate in the down direction
      Navigation.down();
      remoteCancelNativeArrow(e);
      break;
    case tvKey.KEY_LEFT:
      // Navigate in the left direction
      Navigation.left();
      remoteCancelNativeArrow(e);
      break;
    case tvKey.KEY_RIGHT:
      // Navigate in the right direction
      Navigation.right();
      remoteCancelNativeArrow(e);
      break;
    case tvKey.KEY_ENTER:
    case tvKey.KEY_REMOTE_ENTER:
      // Select the current item. The app has acted, so the browser must not also click
      // whatever holds focus after the handler (double activation).
      if (pairingDialog && (numeric || !remoteFocusIsEditable())) {
        if (e.cancelable) e.preventDefault();
        if (e.repeat) return;
      }
      Navigation.accept();
      if (e.cancelable && !remoteFocusIsEditable()) e.preventDefault();
      break;
    case tvKey.KEY_RETURN:
      // Go back or cancel the operation
      Navigation.back();
      break;
    case tvKey.KEY_VOLUME_UP:
      // Increase the volume
      tizen.tvaudiocontrol.setVolumeUp();
      break;
    case tvKey.KEY_VOLUME_DOWN:
      // Decrease the volume
      tizen.tvaudiocontrol.setVolumeDown();
      break;
    case tvKey.KEY_VOLUME_MUTE:
      // Mute the volume
      tizen.tvaudiocontrol.setMute();
      break;
    case tvKey.KEY_CHANNEL_UP:
      // Triggers the press action
      Navigation.press();
      break;
    case tvKey.KEY_CHANNEL_DOWN:
      if (!isInGame && typeof ConsoleLibrary !== 'undefined' && ConsoleLibrary.visible() && !isDialogOpen) {
        if (!e.repeat) ConsoleLibrary.openProfile();
        if (e.cancelable) e.preventDefault();
      } else Navigation.switch();
      break;
    case tvKey.KEY_RED:
      // Terminate the connection
      if (isInGame === true) {
        // A WebRTC stream is ended by its own session; the WASM one by the native module.
        if (typeof WebRtcBridge !== 'undefined' && WebRtcBridge.streamActive()) WebRtcBridge.stopWebRtcStream();
        else Module.stopStream();
      }
      break;
    case tvKey.KEY_YELLOW:
      // Toggle performance stats overlay
      if (isInGame === true) {
        if (typeof WebRtcBridge !== 'undefined' && WebRtcBridge.streamActive()) WebRtcBridge.toggleStreamStats();
        else Module.toggleStats();
      }
      break;
    default:
      break;
  }
}
