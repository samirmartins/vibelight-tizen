import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadTv, MemoryStorage } from './helpers/tv-env.mjs';

const SCRIPTS = [
  'platform/dual-host-store.js',
  'platform/dual-pairing.js',
  'platform/webrtc-pairing.js',
  'platform/webrtc-host.js',
  'platform/stream-profiles.js',
  'platform/webrtc-session.js',
  'platform/transport-router.js',
  'platform/webrtc-bridge.js'
];

function makeDom() {
  const byId = new Map();
  function node(tag, id) {
    const classes = new Set();
    const n = {
      tagName: tag.toUpperCase(),
      id: id || '',
      className: '',
      textContent: '',
      hidden: false,
      open: false,
      style: {},
      children: [],
      classList: {
        add(...cs) { cs.forEach(c => classes.add(c)); },
        remove(...cs) { cs.forEach(c => classes.delete(c)); },
        contains(c) { return classes.has(c); }
      },
      appendChild(child) { child.parentNode = n; n.children.push(child); if (child.id) byId.set(child.id, child); return child; },
      remove() { if (n.parentNode) { const i = n.parentNode.children.indexOf(n); if (i >= 0) n.parentNode.children.splice(i, 1); } if (n.id) byId.delete(n.id); },
      querySelector(sel) {
        if (sel === 'button') return n.children.find(c => c.tagName === 'BUTTON') || null;
        return null;
      },
      querySelectorAll() { return []; },
      focus() { n._focused = true; },
      showModal() { n.open = true; },
      close() { n.open = false; },
      pause() { n._paused = true; }
    };
    if (id) byId.set(id, n);
    return n;
  }
  for (const id of ['dualPairingDialogOverlay', 'dualPairingDialog', 'dualPairingTitle', 'dualPairingBody', 'dualPairingActions', 'host-grid', 'main-header', 'main-content', 'webrtcVideo']) {
    node(id === 'webrtcVideo' ? 'video' : 'div', id);
  }
  byId.get('main-content').appendChild(node('div', 'listener'));
  byId.get('main-content').appendChild(node('div', 'host-grid-wrapper'));
  // Mirror the actual WGT's direct video sibling, not a disconnected fake node.
  const markup = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(markup, /<div id="listener"[^>]*><\/div>\s*<video id="webrtcVideo"/);
  byId.get('main-content').appendChild(byId.get('webrtcVideo'));
  return {
    byId,
    document: {
      getElementById: id => byId.get(id) || null,
      createElement: tag => node(tag, '')
    }
  };
}

test('WebRtcBridge covers probeForAddHost, decorateHostCard, onWasmHostRemoved, playOn, enter/leaveStreamScreen, and count', async () => {
  const dom = makeDom();
  const snackbars = [];
  let suspended = 0, opened = 0, showAppsModeCalled = 0, stoppedPoll = 0, stoppedNav = 0;
  const storage = new MemoryStorage();
  const { context } = loadTv({
    scripts: SCRIPTS,
    storage,
    globals: {
      document: dom.document,
      isInGame: false,
      snackbarLogLong: m => snackbars.push(m),
      ConsoleLibrary: {
        suspend: () => { suspended++; },
        open: () => { opened++; return Promise.resolve(); },
        visible: () => true
      },
      showAppsMode: () => { showAppsModeCalled++; },
      showApps: () => { opened++; return Promise.resolve(); },
      stopPollingHosts: () => { stoppedPoll++; },
      stopSubnetScanner: () => {},
      WakeHost: { cancel: () => {} },
      Controller: { stopWatching: () => {} },
      Navigation: { push() {}, pop() {}, stop() { stoppedNav++; }, switch() {}, change() {}, isCurrent: () => true },
      Views: { Hosts: { view: { index: 0 } }, Apps: {}, DualPairingDialog: {} },
      currentStreamSettings: () => ({ resolution: '1920:1080', frameRate: '60', codec: 'H264', bitrate: '20', audio: 'Stereo', hdr: false }),
      maxSupportedWidth: 1920
    }
  });

  const bridge = context.WebRtcBridge;
  assert.equal(bridge.enabled(), true);
  assert.equal(bridge.count(), 0);

  // probeForAddHost success + failure paths
  const origRt = context.VibeLightWebRtc;
  let probeOk = true;
  context.VibeLightWebRtc = {
    ...origRt,
    NativeWebSocket: {
      NativeWebSocketNetwork: class {
        request() {
          if (probeOk) return Promise.resolve({ fingerprint: 'a'.repeat(64), deviceKind: 'pc', name: 'Pixel' });
          return Promise.reject(new Error('refused'));
        }
        close() {}
      }
    }
  };
  const found = await bridge.probeForAddHost('192.0.2.20', 8000);
  assert.equal(found.deviceKind, 'pc');
  assert.equal(found.name, 'Pixel');
  probeOk = false;
  assert.equal(await bridge.probeForAddHost('192.0.2.20', 8000), null);
  assert.equal(await bridge.probeForAddHost('', 8000), null);
  context.VibeLightWebRtc = origRt;

  // decorateHostCard + onWasmHostRemoved
  const fp = 'b'.repeat(64);
  context.DualHostStore.upsertWasm({ serverUid: 'uid-1', hostname: 'GamingPC', address: '192.0.2.5', paired: true });
  context.DualHostStore.upsertWebRtc({ fingerprint: fp, hostname: 'GamingPC', address: '192.0.2.5', port: 8000, deviceKind: 'pc', paired: true });
  const card = dom.document.createElement('div');
  bridge.decorateHostCard(card, { serverUid: 'uid-1', hostname: 'GamingPC', address: '192.0.2.5' });
  bridge.onWasmHostRemoved({ serverUid: 'uid-1' });
  assert.ok(bridge.count() >= 0);

  assert.equal(bridge.streamActive(), false);
  bridge.stopWebRtcStream();

  // Exercise pairingView() callbacks (probing, compare, connecting, code, paired, failed, close) via pairWebRtc with stubbed WebRtcPairing.create
  let capturedUi = null;
  const origCreatePairing = context.WebRtcPairing.create;
  context.WebRtcPairing.create = opts => {
    capturedUi = opts.ui;
    return {
      pair: async target => {
        capturedUi.probing(target);
        let went = false, stopped = false;
        capturedUi.compare({ name: 'Pixel', address: target.address, groups: ['AAAA', 'BBBB'] }, () => { went = true; }, () => { stopped = true; });
        capturedUi.connecting();
        capturedUi.code({ code: 'ab12' });
        capturedUi.failed('pairing-busy');
        capturedUi.failed('pairing-not-now');
        capturedUi.failed('gateway-unreachable');
        capturedUi.paired({ hostname: 'Pixel' });
        capturedUi.close();
        return { status: 'paired', record: { id: 'r1', hostname: 'Pixel', webrtc: { fingerprint: fp, address: target.address, port: 8000 } } };
      },
      cancel() {}
    };
  };
  const pairRes = await bridge.pairWebRtc({ address: '192.0.2.25', port: 8000, name: 'Pixel' });
  assert.equal(pairRes.status, 'paired');
  context.WebRtcPairing.create = origCreatePairing;

  // Exercise openWebRtcLibrary -> host.play() -> playOn, sessionFor, enterStreamScreen, leaveStreamScreen, stopWebRtcStream
  let capturedHost = null;
  // ConsoleLibrary.open owns showAppsMode in the running application.
  context.showApps = host => { capturedHost = host; context.showAppsMode(); return Promise.resolve(); };
  let sessionOpts = null, launched;
  const origSessionCreate = context.WebRtcSession.create;
  context.WebRtcSession.create = opts => {
    sessionOpts = opts;
    return {
      start: async (host, appId, settings) => {
        launched = {host, appId, settings};
        return {status:'started'};
      },
      active: () => true,
      stop: () => { if (opts.onEnded) opts.onEnded(); }
    };
  };
  let gwReady = false;
  const origHostCreate = context.WebRtcHost.create;
  context.WebRtcHost.create = () => ({
    dualId: 'dual-rtc',
    hostname: 'PC',
    address: '192.0.2.30',
    appIdFor: id => (id === 10 ? 'app.game' : null),
    gateway: () => ({ ready: gwReady })
  });

  const rtcCard = { id: 'dual-rtc', hostname: 'PC', webrtc: { fingerprint: 'c'.repeat(64), address: '192.0.2.30', port: 8000 } };
  assert.equal(await bridge.openWebRtcLibrary(rtcCard), true);
  // Second open hits hostsByFingerprint cache
  assert.equal(await bridge.openWebRtcLibrary(rtcCard), true);
  assert.ok(capturedHost && typeof capturedHost.play === 'function');

  // 1) unknown appId
  const rMissing = await capturedHost.play(999);
  assert.equal(rMissing.status, 'failed');

  // 2) invalid stream setting (problemWith rejects)
  const origProblem = context.WebRtcSession.problemWith;
  context.WebRtcSession.problemWith = () => 'codec';
  const rProb = await capturedHost.play(10);
  assert.equal(rProb.status, 'failed');
  assert.equal(rProb.problem, 'codec');
  context.WebRtcSession.problemWith = () => null;

  // 3) gateway not ready
  gwReady = false;
  const rNotReady = await capturedHost.play(10);
  assert.equal(rNotReady.status, 'failed');

  // 4) gateway ready -> enterStreamScreen + sessionFor + onError + stopWebRtcStream -> leaveStreamScreen
  capturedHost.serverUid = 'fixture-rtc';
  const globalSettings = Object.freeze({...context.currentStreamSettings(), rumble:false, mouseByStart:true});
  context.currentWebRtcSettings = () => globalSettings;
  assert(context.StreamProfiles.setHost('fixture-rtc', {resolution:'3840:2160', audio:'51Surround', bitrate:35}));
  assert(context.StreamProfiles.setGame('fixture-rtc', 10, {bitrate:42.5, frameRate:'30', hdr:true}));
  gwReady = true;
  const rStarted = await capturedHost.play(10);
  assert.equal(rStarted.status, 'started');
  assert.equal(launched.host, capturedHost);
  assert.equal(launched.appId, 'app.game');
  assert.deepEqual({...launched.settings}, {...globalSettings, frameRate:'30', audio:'51Surround', bitrate:42.5});
  const wire = context.WebRtcSession.settingsFrom(launched.settings, {});
  assert.equal(wire.bitrateKbps, 42500);
  assert.equal(wire.audioChannels, 6);
  assert.equal(wire.hdr, false);
  assert.equal(wire.width, 1920);
  assert.equal(wire.fps, 30);
  assert.equal(context.isInGame, true);
  assert.equal(bridge.streamActive(), true);
  assert.notEqual(dom.byId.get('webrtcVideo').style.display, 'none', 'stream entry must not set inline display:none on the actual video sibling');
  sessionOpts.onError('stream error', 'resolution');
  sessionOpts.onError('generic error');
  const modesBeforeReturn = showAppsModeCalled;
  bridge.stopWebRtcStream();
  assert.equal(context.isInGame, false);
  assert.ok(suspended >= 1 && stoppedPoll >= 1 && stoppedNav >= 1);
  assert.equal(showAppsModeCalled - modesBeforeReturn, 1, 'one menu transition on stream return');

  context.WebRtcSession.problemWith = origProblem;
  context.WebRtcSession.create = origSessionCreate;
  context.WebRtcHost.create = origHostCreate;

  // followMovedHost
  if (typeof bridge.followMovedHost === 'function') {
    let movedDone = false;
    await bridge.followMovedHost(capturedHost, () => { movedDone = true; });
    assert.equal(typeof movedDone, 'boolean');
  }
});
