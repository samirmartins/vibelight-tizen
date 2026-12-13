// Runs in a real browser: the TV's own engine pairs with the gateway, starts a stream of its test source, and reports
// whether picture and sound really arrived. The result is left in window.__result for the driver.
(async () => {
  const params = new URLSearchParams(location.search), port = Number(params.get('port'));
  const rt = window.VibeLightWebRtc, log = [], states = [];
  const done = result => { window.__result = Object.assign({ log }, result); };
  try {
    const trust = new rt.TrustStore.TrustStore(localStorage);
    const pairing = new rt.PairingController.PairingController(new rt.NativeWebSocket.NativeWebSocketNetwork(), trust, () => true, { onState: s => log.push('pairing:' + s.state) });
    await pairing.probe('127.0.0.1', port);
    const trusted = await pairing.confirm();
    const gateway = new rt.GatewayClient.GatewayClient(new rt.NativeWebSocket.NativeWebSocketNetwork());
    await gateway.connect(trusted);
    const t0 = Date.now(), stamp = text => log.push(((Date.now() - t0) / 1000).toFixed(1) + 's ' + text);
    gateway.subscribe(m => stamp('gateway:' + m.type + (m.state ? ':' + m.state : '') + (m.message ? ':' + m.message : '')));
    const apps = await gateway.listApps();
    const video = document.getElementById('video');
    const input = { prepare() {}, start() {}, stop() {}, suppress() {}, channel(c) { c.close(); } };
    const media = new rt.WebRtcMedia.WebRtcMedia(video, m => gateway.send(m), channel => input.channel(channel));
    video.addEventListener('playing', () => stamp('video:playing'));
    media.onFailure = r => stamp('media-failure:' + r);
    const errors = [];
    const refresh = { start() {}, stop() {}, rateX100: () => undefined };
    const controller = new rt.SessionController.SessionController(gateway, media, input, s => { states.push(s); stamp('state:' + s); }, window, refresh);
    controller.onError = e => errors.push(String(e));
    const settings = Object.assign({}, rt.Preferences.defaults, { width: 1280, height: 720, fps: 60, codec: 'h264', bitrateKbps: 8000, audioChannels: 2, hdr: false });
    await controller.start(apps.apps[0].id, settings);
    // The gateway's test source never announces "streaming" (only the Moonlight path does), so the proof here is the media itself.
    const end = Date.now() + 15000;
    while (Date.now() < end && !log.some(l => l.endsWith('video:playing'))) await new Promise(r => setTimeout(r, 100));
    // Give the first frames a moment to decode.
    await new Promise(r => setTimeout(r, 2500));
    const stream = video.srcObject;
    const tracks = stream ? stream.getTracks().map(t => t.kind + ':' + t.readyState) : [];
    const stats = await (media.peer && media.peer.getStats ? media.peer.getStats() : Promise.resolve(new Map()));
    let framesDecoded = 0, audioPackets = 0, videoPackets = 0;
    stats.forEach(r => { if (r.type === 'inbound-rtp') { if (r.kind === 'video') { framesDecoded = r.framesDecoded || 0; videoPackets = r.packetsReceived || 0; } else if (r.kind === 'audio') audioPackets = r.packetsReceived || 0; } });
    done({ states, errors, tracks, videoWidth: video.videoWidth, videoHeight: video.videoHeight, currentTime: video.currentTime, framesDecoded, videoPackets, audioPackets });
    try { controller.disconnect(); } catch (e) {}
  } catch (error) {
    done({ states, failure: String(error && error.message || error), code: error && error.code });
  }
})();
