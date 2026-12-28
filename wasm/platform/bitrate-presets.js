// One pure bitrate table for the native menu and WebRTC preferences.
// The release values (including unknown resolution / rate behavior) are unchanged.
var BitratePresets = (function() {
  'use strict';
  var PRESETS = {
    '854:480': {30: 4, 60: 6, 90: 5, 120: 6, 144: 8},
    '1280:720': {30: 10, 60: 15, 90: 12, 120: 15, 144: 18},
    '1920:1080': {30: 20, 60: 30, 90: 25, 120: 30, 144: 35},
    '2560:1440': {30: 40, 60: 50, 90: 50, 120: 60, 144: 70},
    '3840:2160': {30: 60, 60: 80, 90: 100, 120: 120, 144: 140},
  };
  return function(resolution, frameRate) {
    if (!Object.prototype.hasOwnProperty.call(PRESETS, resolution)) return 10;
    var row = PRESETS[resolution];
    return Object.prototype.hasOwnProperty.call(row, String(frameRate)) ? row[String(frameRate)] : null;
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = BitratePresets;
