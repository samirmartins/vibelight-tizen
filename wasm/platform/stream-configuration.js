// Stream values for this PC and game, or null when no profile applies.
function effectiveStreamProfile(host, appID, settings) {
  if (typeof StreamProfiles === 'undefined') return null;
  try {
    var limit = typeof maxSupportedWidth === 'number' ? maxSupportedWidth : undefined;
    var result = StreamProfiles.effective(host.serverUid, appID, settings, {maxWidth: limit});
    return result.source === 'none' ? null : result;
  } catch (e) { return null; }
}

// Resolve once per preview or launch. All values here use menu units.
// Only the transport adapter converts to wire units or arms a launch guard.
function resolveStreamSettings(host, appId, settings, transport) {
  var profile = effectiveStreamProfile(host, appId, settings);
  var values = Object.assign({}, settings, profile && profile.values);
  var requested = Object.assign({}, settings, profile && (profile.requested || profile.values));
  var notes = profile && profile.notes ? profile.notes.slice() : [];
  var origins = {};
  Object.keys(settings).forEach(function(key) { origins[key] = 'global'; });
  if (profile) Object.assign(origins, profile.origins || profile.fields);

  // An inconsistent global setting may survive an upgrade without a profile.
  if (values.codec === 'H264' && values.hdr === true) {
    values.hdr = false;
    notes.push('hdr-needs-hevc-or-av1');
  }
  if (transport === 'wasm' && typeof HighRefresh !== 'undefined') {
    var measured = typeof window !== 'undefined' ? window._mlDisplayRefreshX100 : 0;
    values.frameRate = HighRefresh.effective(values.frameRate, measured);
    if (values.frameRate !== String(requested.frameRate)) notes.push('display-rate-limit');
  }
  return {values: values, requested: requested, origins: origins, notes: notes, profile: profile};
}
