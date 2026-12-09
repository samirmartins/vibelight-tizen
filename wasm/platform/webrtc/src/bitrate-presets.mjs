// Default bitrate in Mbps that follows a resolution and frame rate choice. The values are the table of
// standardBitratePresets() in VibeLight WASM v4.0.7 (b59b80e) wasm/platform/index.js (GPL-3.0), read by running
// that function; bitrate-presets.test.mjs compares every combination with the release.

const PRESETS = {
  '854:480': {30: 4, 60: 6, 90: 5, 120: 6, 144: 8},
  '1280:720': {30: 10, 60: 15, 90: 12, 120: 15, 144: 18},
  '1920:1080': {30: 20, 60: 30, 90: 25, 120: 30, 144: 35},
  '2560:1440': {30: 40, 60: 50, 90: 50, 120: 60, 144: 70},
  '3840:2160': {30: 60, 60: 80, 90: 100, 120: 120, 144: 140},
};
// An unrecognized resolution gets 10 Mbps like the release; a known resolution with an unlisted rate is unchanged (null).
export function presetBitrate(resolution, frameRate) {
  const row = PRESETS[resolution];
  if (!row) return 10;
  const value = row[String(frameRate)];
  return value === undefined ? null : value;
}
