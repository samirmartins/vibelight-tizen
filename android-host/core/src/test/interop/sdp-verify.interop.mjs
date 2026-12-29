// The SDP the phone would send, checked by the TV's own verifyMediaSdp and the same pre-check WebRtcMedia.offer applies.
import test from 'node:test';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {readFileSync, readdirSync} from 'node:fs';

const root = process.env.REPO_ROOT, folder = process.env.SDP_DIR;
const {verifyMediaSdp} = await import(pathToFileURL(`${root}/wasm/platform/webrtc/src/media-negotiation.mjs`).href);

for (const name of readdirSync(folder).filter(n => n.endsWith('.sdp'))) {
  const [, width, height, fps, codec, bounds] = /^(\d+)x(\d+)@(\d+)-(\w+)-(true|false)\.sdp$/.exec(name);
  test(`the offer for ${width}x${height}@${fps} (${codec} requested) is accepted by the TV`, () => {
    const sdp = readFileSync(`${folder}/${name}`, 'utf8');
    // The TV itself falls back to H.264 when an SDR HEVC request meets an offer without H.265 (WebRtcMedia.offer).
    const settings = {captureBounds: bounds === "true", width: +width, height: +height, fps: +fps, codec: 'h264', hdr: false, audioChannels: 2, bitrateKbps: 20000};
    assert.ok(!/^a=rtpmap:\d+ H265\/90000\r?$/mi.test(sdp));
    assert.match(sdp, /a=imageattr:\d+ send \[x=\[\d+:\d+\],y=\[\d+:\d+\],fps=\[\d+:\d+\]\]/);
    assert.doesNotThrow(() => verifyMediaSdp(sdp, settings, {offer: true}));
  });
}
test('the raw libwebrtc offer is rejected by the TV, which is why it is reshaped', () => {
  const raw = readFileSync(`${folder}/raw/libwebrtc-offer.sdp`, 'utf8');
  assert.throws(() => verifyMediaSdp(raw, {width: 1920, height: 1080, fps: 60, codec: 'h264', hdr: false, audioChannels: 2, bitrateKbps: 20000}, {offer: true}));
});
