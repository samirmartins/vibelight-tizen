// Ported from VibeLight WASM v4.0.7 (b59b80e) wasm/platform/stream-profile-menu.js, the StreamProfileEditor model
// (GPL-3.0). Changes: ES module, names create/describe/ROWS became createProfileEditor/describeProfile/EDITOR_ROWS,
// and the option lists come from stream-profiles.mjs instead of the global StreamProfiles.
import {RESOLUTIONS,FRAME_RATES,CODECS,AUDIO} from './stream-profiles.mjs';

var BITRATE_MIN = 0.5, BITRATE_MAX = 150, FINE = 0.5, COARSE = 5;
var HOLD_GAP_MS = 400, HOLD_FAST_MS = 1000;
// Local difference: 1440p is marked experimental in WebRTC (Samsung does not list it for WebRTC game streaming).
var RESOLUTION_TEXT = {'854:480': '480p', '1280:720': '720p', '1920:1080': '1080p', '2560:1440': '1440p (Experimental)', '3840:2160': '4K'};
var CODEC_TEXT = {H264: 'H.264', HEVC: 'HEVC', AV1: 'AV1'};
var AUDIO_TEXT = {Stereo: 'Stereo', '51Surround': '5.1 Surround Sound', '71Surround': '7.1 Surround Sound'};
export const EDITOR_ROWS = ['resolution', 'frameRate', 'bitrate', 'codec', 'hdr', 'audio'];
var LABELS = {resolution: 'Resolution', frameRate: 'Frame rate', bitrate: 'Bitrate', codec: 'Codec', hdr: 'HDR', audio: 'Audio'};

function valueText(id, value) {
  if (id === 'resolution') return RESOLUTION_TEXT[value] || String(value);
  if (id === 'frameRate') return value + ' FPS';
  if (id === 'bitrate') return value + ' Mbps';
  if (id === 'codec') return CODEC_TEXT[value] || String(value);
  if (id === 'hdr') return value ? 'On' : 'Off';
  return AUDIO_TEXT[value] || String(value);
}

export function createProfileEditor(options) {
  var settings = options.settings, limits = options.limits || {}, now = options.now || function() { return Date.now(); };
  var initial = {}, draft = {};
  EDITOR_ROWS.forEach(function(id) {
    if (options.profile && id in options.profile) { initial[id] = options.profile[id]; draft[id] = options.profile[id]; }
  });
  var hold = {direction: 0, start: 0, last: -Infinity};

  function choices(id) {
    var list;
    if (id === 'resolution') {
      list = RESOLUTIONS.filter(function(value) {
        return typeof limits.maxWidth !== 'number' || Number(value.split(':')[0]) <= limits.maxWidth;
      });
    } else if (id === 'frameRate') list = FRAME_RATES.slice();
    else if (id === 'codec') list = CODECS.slice();
    else if (id === 'hdr') list = [true, false];
    else list = AUDIO.slice();
    return [undefined].concat(list);
  }
  function adjustBitrate(direction) {
    var time = now();
    var continuing = hold.direction === direction && time - hold.last <= HOLD_GAP_MS;
    if (!continuing) hold.start = time;
    hold.direction = direction; hold.last = time;
    var current = draft.bitrate;
    if (current === undefined) {
      if (continuing) return false; // Holding past the minimum stays on Default.
      draft.bitrate = settings.bitrate;
      return true;
    }
    var step = time - hold.start >= HOLD_FAST_MS ? COARSE : FINE;
    var next = Math.round((current + direction * step) * 2) / 2;
    if (next < BITRATE_MIN) { delete draft.bitrate; return true; }
    next = Math.min(next, BITRATE_MAX);
    if (next === current) return false;
    draft.bitrate = next;
    return true;
  }
  function adjust(id, direction) {
    if (EDITOR_ROWS.indexOf(id) === -1) return false;
    direction = direction < 0 ? -1 : 1;
    if (id === 'bitrate') return adjustBitrate(direction);
    var list = choices(id), index = list.indexOf(draft[id]);
    if (index === -1) index = 0;
    var next = list[(index + direction + list.length) % list.length];
    if (next === undefined) delete draft[id]; else draft[id] = next;
    return true;
  }
  function defaultText(id) {
    var value = id === 'resolution' || id === 'frameRate' || id === 'bitrate' || id === 'codec' || id === 'hdr' || id === 'audio' ? settings[id] : '';
    return valueText(id, value);
  }
  function rows() {
    return EDITOR_ROWS.map(function(id) {
      var isDefault = !(id in draft);
      return {id: id, label: LABELS[id], text: isDefault ? 'Default' : valueText(id, draft[id]),
        defaultText: defaultText(id), isDefault: isDefault};
    });
  }
  function profile() {
    var out = {};
    EDITOR_ROWS.forEach(function(id) { if (id in draft) out[id] = draft[id]; });
    return out;
  }
  // H.264 with HDR chosen explicitly can never be saved.
  function problem() { return draft.codec === 'H264' && draft.hdr === true ? 'hdr-needs-hevc-or-av1' : null; }
  // HDR from one side meeting H.264 from the other: the stream starts without HDR.
  function hint() {
    if (problem() || (!('codec' in draft) && !('hdr' in draft))) return null;
    var codec = 'codec' in draft ? draft.codec : settings.codec, hdr = 'hdr' in draft ? draft.hdr : settings.hdr;
    return hdr === true && codec === 'H264' ? 'hdr-needs-hevc-or-av1' : null;
  }
  function changed() {
    return JSON.stringify(profile()) !== JSON.stringify(initial);
  }
  return {rows: rows, adjust: adjust, profile: profile, problem: problem, hint: hint, changed: changed};
}
// Short texts for the fields a profile sets, in row order ("720p", "25 Mbps",
// "HDR on"); `words` translates each token when a catalog is available.
export function describeProfile(effective, words) {
  var say = words || function(text) { return text; };
  return EDITOR_ROWS.filter(function(id) { return effective.fields && effective.fields[id]; }).map(function(id) {
    var value = effective.values[id];
    return say(id === 'hdr' ? (value ? 'HDR on' : 'HDR off') : valueText(id, value));
  });
}
