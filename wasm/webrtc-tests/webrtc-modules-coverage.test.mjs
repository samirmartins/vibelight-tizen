import test from 'node:test';
import assert from 'node:assert/strict';

import '../platform/webrtc/webrtc-adapter.mjs';
import { DiagnosticHints } from '../platform/webrtc/src/diagnostic-hints.mjs';
import { collectArtwork, maxArtworkBytes } from '../platform/webrtc/src/artwork-transfer.mjs';
import { isBackKey, exitCurrentApplication, tvNetworkInfo } from '../platform/webrtc/src/tv-platform.mjs';
import { privateIpv4, endpoint, localIpv6, formatEndpoint, parseGatewayAddress } from '../platform/webrtc/src/gateway-address.mjs';
import { ControllerTuning, tuningDefaults, tuningProfileDefaults, validTuning } from '../platform/webrtc/src/controller-tuning.mjs';
import { objectFromEntries } from '../platform/webrtc/src/compatibility.mjs';
import { verifyMediaSdp, requestSurroundAnswer } from '../platform/webrtc/src/media-negotiation.mjs';
import { DiagnosticHistory } from '../platform/webrtc/src/diagnostic-history.mjs';
import { DiagnosticTrend } from '../platform/webrtc/src/diagnostic-trend.mjs';
import { PointerKeyboard } from '../platform/webrtc/src/pointer-keyboard.mjs';
import { GatewayClient } from '../platform/webrtc/src/gateway-client.mjs';

test('webrtc-adapter exposes lazy global API without side effects', () => {
  const api = globalThis.VibeLightWebRtc;
  assert.ok(api && api.GatewayClient && api.SessionController && api.PairingController);
  assert.equal(typeof api.tvNetworkInfo, 'function');
  assert.ok(api.Preferences && api.TrustStore && api.WebRtcMedia);
});

test('DiagnosticHints covers all single-record and comparison rules', () => {
  assert.deepEqual(DiagnosticHints.forRecord(null), { status: 'none', hints: [] });
  assert.deepEqual(DiagnosticHints.forRecord({ version: 2, recordedMs: 60000, metrics: {} }), { status: 'none', hints: [] });
  assert.deepEqual(DiagnosticHints.forRecord({ version: 2, recordedMs: 180000, metrics: {} }), { status: 'none', hints: [] });

  const stable = DiagnosticHints.forRecord({
    version: 2, recordedMs: 180000,
    metrics: { lossPercent: 0.1, rttVariation: 2, audioUnderruns: 0, browserDrops: 1, hostProcessing: 4, fpsHost: 60 }
  });
  assert.equal(stable.status, 'stable');
  assert.equal(stable.hints[0].id, 'stable');

  const allHints = DiagnosticHints.forRecord({
    version: 2, recordedMs: 180000,
    metrics: { lossPercent: 2.5, rttVariation: 18, audioUnderruns: 10, audioOverruns: 4, clientRejects: 5, browserDrops: 20, hostProcessing: 12, fpsHost: 60 }
  });
  assert.equal(allHints.status, 'hints');
  assert.deepEqual(allHints.hints.map(h => h.id), ['loss', 'jitter', 'audio', 'tv', 'host']);

  const a = { version: 2, recordedMs: 180000, game: 'STK', config: { bitrate: 50 }, metrics: { lossPercent: 2.0 } };
  const b = { version: 2, recordedMs: 180000, game: 'STK', config: { bitrate: 20 }, metrics: { lossPercent: 0.2 } };
  const cmp = DiagnosticHints.forComparison(a, b);
  assert.equal(cmp.length, 1);
  assert.equal(cmp[0].id, 'bitrate-gaps');
  assert.equal(DiagnosticHints.forComparison(b, a).length, 1);
  assert.deepEqual(DiagnosticHints.forComparison(a, { ...b, game: 'Other' }), []);
  assert.deepEqual(DiagnosticHints.forComparison(a, { ...b, config: { bitrate: 50 } }), []);
  assert.deepEqual(DiagnosticHints.forComparison(a, { ...b, metrics: {} }), []);
  assert.deepEqual(DiagnosticHints.forComparison({ ...a, metrics: { lossPercent: 0.2 } }, b), []);
  assert.deepEqual(DiagnosticHints.forComparison(null, b), []);
});

test('collectArtwork validates chunks, unavailable responses, and errors', () => {
  assert.equal(maxArtworkBytes, 8 * 1024 * 1024);
  const op0 = { requestId: 5, offset: 0, parts: [] };
  assert.equal(collectArtwork(op0, { requestId: 9 }), null);

  const unavail = collectArtwork({ requestId: 1, offset: 0, parts: [] }, {
    requestId: 1, appId: '7', available: false, totalBytes: 0, offset: 0, last: true, data: ''
  });
  assert.deepEqual(unavail, { type: 'app-artwork', appId: '7', available: false });

  assert.throws(() => collectArtwork({ requestId: 1, offset: 0, parts: [] }, {
    requestId: 1, appId: '7', available: false, totalBytes: 1, offset: 0, last: true, data: ''
  }), /Invalid unavailable artwork/);

  assert.throws(() => collectArtwork({ requestId: 1, offset: 0, parts: [] }, {
    requestId: 1, available: true, totalBytes: -1, offset: 0, last: true, data: ''
  }), /Invalid artwork chunk/);

  assert.throws(() => collectArtwork({ requestId: 1, offset: 0, parts: [] }, {
    requestId: 1, available: true, totalBytes: 4, offset: 0, last: true, data: 'AAAA', mimeType: 'image/gif'
  }), /Unsupported artwork format/);

  const op = { requestId: 2, offset: 0, parts: [] };
  // First chunk: 3 bytes ("QUJD" -> "ABC"), not last
  assert.equal(collectArtwork(op, {
    requestId: 2, appId: '1', available: true, mimeType: 'image/png', totalBytes: 5, offset: 0, last: false, data: 'QUJD'
  }), null);
  // Changing metadata mid-transfer fails
  assert.throws(() => collectArtwork(op, {
    requestId: 2, appId: '1', available: true, mimeType: 'image/jpeg', totalBytes: 5, offset: 3, last: true, data: 'REU='
  }), /Artwork changed during transfer/);
  // Invalid length
  assert.throws(() => collectArtwork(op, {
    requestId: 2, appId: '1', available: true, mimeType: 'image/png', totalBytes: 5, offset: 3, last: false, data: 'REU='
  }), /Invalid artwork length/);
  // Final chunk: 2 bytes ("REU=" -> "DE")
  const done = collectArtwork(op, {
    requestId: 2, appId: '1', available: true, mimeType: 'image/png', totalBytes: 5, offset: 3, last: true, data: 'REU='
  });
  assert.deepEqual(done, { type: 'app-artwork', appId: '1', available: true, mimeType: 'image/png', data: 'QUJDREU=' });
});

test('tv-platform covers back keys, exitCurrentApplication, and tvNetworkInfo paths', async () => {
  assert.equal(isBackKey({ key: 'Escape' }), true);
  assert.equal(isBackKey({ key: 'GoBack' }), true);
  assert.equal(isBackKey({ keyCode: 10009 }), true);
  assert.equal(isBackKey({ key: 'Enter', keyCode: 13 }), false);

  let before = false, exited = false;
  exitCurrentApplication(() => { before = true; }, {
    tizen: { application: { getCurrentApplication: () => ({ exit: () => { exited = true; } }) } }
  });
  assert.equal(before && exited, true);
  assert.throws(() => exitCurrentApplication(() => {}, {}), /TV application API is unavailable/);
  assert.throws(() => exitCurrentApplication(() => {}, { tizen: { application: { getCurrentApplication: () => ({}) } } }), /TV application exit is unavailable/);

  // Direct webapis.network
  const direct = await tvNetworkInfo({
    webapis: { network: { getIp: () => '192.168.1.50', getSubnetMask: () => '255.255.255.0' } }
  });
  assert.deepEqual(direct, { ip: '192.168.1.50', mask: '255.255.255.0' });

  // Dynamic script load failure -> fallback to tizen.systeminfo
  const scripts = [];
  const scopeFallback = {
    tizen: {
      systeminfo: {
        getPropertyValue(kind, ok, err) {
          if (kind === 'ETHERNET_NETWORK') ok({ ipAddress: '10.0.0.15', subnetMask: '255.255.255.0' });
          else err();
        }
      }
    },
    document: {
      createElement: () => ({ remove() {} }),
      head: { append(s) { scripts.push(s); queueMicrotask(() => s.onerror()); } }
    },
    setTimeout, clearTimeout
  };
  const fallback = await tvNetworkInfo(scopeFallback);
  assert.deepEqual(fallback, { ip: '10.0.0.15', mask: '255.255.255.0' });

  // Script load success returning webapis.network
  const scopeLoadOk = {
    tizen: {},
    document: {
      createElement: () => ({ remove() {} }),
      head: {
        append(s) {
          queueMicrotask(() => {
            scopeLoadOk.webapis = { network: { getIp: () => '172.16.0.9', getSubnetMask: () => '255.255.0.0' } };
            s.onload();
          });
        }
      }
    },
    setTimeout, clearTimeout
  };
  assert.deepEqual(await tvNetworkInfo(scopeLoadOk), { ip: '172.16.0.9', mask: '255.255.0.0' });

  // Unavailable when both fail
  await assert.rejects(() => tvNetworkInfo({ setTimeout, clearTimeout }), /TV network API is unavailable/);
  await assert.rejects(() => tvNetworkInfo({
    tizen: { systeminfo: { getPropertyValue(k, ok, err) { err(); } } },
    setTimeout, clearTimeout
  }), /TV network information is unavailable/);
});

test('gateway-address, compatibility, and controller-tuning cover all validation and migration branches', () => {
  assert.equal(privateIpv4('10.0.0.1'), true);
  assert.equal(privateIpv4('172.16.5.1'), true);
  assert.equal(privateIpv4('192.168.0.1'), true);
  assert.equal(privateIpv4('169.254.1.2'), true);
  assert.equal(privateIpv4('8.8.8.8'), false);
  assert.equal(privateIpv4('999.0.0.1'), false);

  assert.equal(localIpv6('::1'), true);
  assert.equal(localIpv6('fd12:3456::1'), true);
  assert.equal(localIpv6('fe80::1'), true);
  assert.equal(localIpv6('::ffff:c0a8:0105'), true);
  assert.equal(localIpv6('2001:db8::1'), false);

  assert.equal(formatEndpoint('192.168.1.5', 8000), '192.168.1.5');
  assert.equal(formatEndpoint('192.168.1.5', 8123), '192.168.1.5:8123');
  assert.equal(formatEndpoint('fd12:3456::1', 8123), '[fd12:3456::1]:8123');
  assert.deepEqual(parseGatewayAddress('[fd12:3456::1]:8123'), { host: 'fd12:3456::1', port: 8123 });
  assert.deepEqual(parseGatewayAddress('[fd12:3456::1]'), { host: 'fd12:3456::1', port: 8000 });
  assert.deepEqual(parseGatewayAddress('fd12:3456::1'), { host: 'fd12:3456::1', port: 8000 });
  assert.deepEqual(parseGatewayAddress('pc.local:9000'), { host: 'pc.local', port: 9000 });
  assert.equal(parseGatewayAddress(''), null);
  assert.equal(parseGatewayAddress('[bad'), null);
  assert.equal(parseGatewayAddress('bad host'), null);
  assert.throws(() => endpoint('bad host', 8000), /Invalid gateway address/);
  assert.throws(() => endpoint('192.168.1.5', 0), /Invalid gateway address/);

  assert.deepEqual(objectFromEntries([['a', 1], ['b', 2]]), { a: 1, b: 2 });

  const mem = new Map();
  const storage = { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)) };
  const tuning = new ControllerTuning(storage, () => true);
  const def = tuning.load();
  assert.equal(validTuning(def), true);
  assert.equal(tuning.session(), null);
  def.profiles.xbox.enabled = true;
  def.profiles.xbox.deadzone = 0.1;
  tuning.save(def);
  const sess = tuning.session();
  assert.equal(sess.xbox.deadzoneX1000, 100);
  assert.equal(tuning.reset(def, 'xbox'), true);
  assert.equal(tuning.reset(def, 'invalid-family'), false);
  // v1 migration
  mem.clear();
  mem.set('vibelight.webrtc.controller-tuning.v1', JSON.stringify({ version: 1, ...tuningProfileDefaults(), enabled: true, curve: 1.5 }));
  const migrated = tuning.load();
  assert.equal(migrated.profiles.xbox.curve, 1.5);
  // Guarded save
  const ro = new ControllerTuning(storage, () => false);
  assert.throws(() => ro.save(tuningDefaults()), /Tuning may only be saved in menus/);
});

test('media-negotiation, diagnostic-history, and diagnostic-trend edge branches', () => {
  const settings = { width: 1920, height: 1080, fps: 60, codec: 'h264', bitrateKbps: 20000, hdr: false, audioChannels: 2 };
  assert.throws(() => verifyMediaSdp('bad', settings), /Invalid media description/);
  const noAudio = 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=rtpmap:96 H264/90000\r\n';
  assert.throws(() => verifyMediaSdp(noAudio, settings), /Missing or duplicate audio track/);

  const surroundOffer = [
    'v=0',
    'a=group:BUNDLE 0 1',
    'm=video 9 UDP/TLS/RTP/SAVPF 96',
    'a=mid:0',
    'a=rtpmap:96 H265/90000',
    'a=fmtp:96 profile-id=2;tier-flag=0',
    'a=imageattr:96 send [x=[1920:1920],y=[1080:1080],fps=[60:60]]',
    'm=audio 9 UDP/TLS/RTP/SAVPF 111',
    'a=mid:1',
    'a=rtpmap:111 multiopus/48000/6',
    'a=fmtp:111 num_streams=6;coupled_streams=0;channel_mapping=0,1,2,3,4,5',
    ''
  ].join('\r\n');
  const surroundSettings = { ...settings, codec: 'hevc', hdr: true, audioChannels: 6, bitrateKbps: 20000 };
  const baseAnswer = [
    'v=0',
    'a=group:BUNDLE 0',
    'm=video 9 UDP/TLS/RTP/SAVPF 96',
    'a=mid:0',
    'a=rtpmap:96 H265/90000',
    'a=fmtp:96 profile-id=2;tier-flag=0',
    'm=audio 9 UDP/TLS/RTP/SAVPF 111',
    'a=mid:1',
    'a=recvonly',
    'a=rtpmap:111 opus/48000/2',
    ''
  ].join('\r\n');
  const patched = requestSurroundAnswer(baseAnswer, surroundOffer, surroundSettings);
  assert.ok(patched.includes('multiopus/48000/6'));
  assert.ok(patched.includes('a=group:BUNDLE 0 1'));

  const trend = new DiagnosticTrend();
  trend.add(0, { decodedFps: 60 });
  for (let i = 0; i < 140; i++) trend.add(0.05, { decodedFps: 60, presentedFps: 59, bitrateMbps: 20 });
  trend.add(5, { decodedFps: 60, presentedFps: 60, bitrateMbps: 25 });
  const tf = trend.fields();
  assert.ok(tf.firstDecodedFps.value > 59 && tf.lastBitrateMbps.value > 20);

  assert.equal(DiagnosticHistory.metric(null, 'lossPercent'), null);
  assert.equal(DiagnosticHistory.metric({ version: 2, metrics: { lossPercent: 1.5 } }, 'lossPercent'), 1.5);
  assert.equal(DiagnosticHistory.metric({ version: 2, metrics: {} }, 'nonExistentMetric'), null);

  // DiagnosticHistory legacy migration, remove (legacy + v2), and selection()
  const hMem = new Map();
  const hStorage = {
    getItem: k => hMem.get(k) ?? null,
    setItem: (k, v) => hMem.set(k, String(v)),
    removeItem: k => hMem.delete(k)
  };
  hMem.set(DiagnosticHistory.legacyKey, JSON.stringify({
    title: 'Old report', config: '1080p', device: 'TV', finding: 'OK', peak: '1ms', foot: 'f',
    rows: [['FPS', '60']]
  }));
  const hist = DiagnosticHistory.create(hStorage);
  const migratedList = hist.list();
  assert.equal(migratedList.ok, true);
  assert.equal(migratedList.records.length, 1);
  assert.equal(migratedList.records[0].legacy, true);
  // Remove legacy record -> deletes legacyKey and stores empty v2
  const afterRm = hist.remove('legacy-v1');
  assert.equal(afterRm.ok, true);
  assert.equal(afterRm.records.length, 0);
  assert.equal(hMem.has(DiagnosticHistory.legacyKey), false);
  // Invalid remove id & oversized legacy payload
  assert.equal(hist.remove('').ok, false);
  hMem.clear();
  hMem.set(DiagnosticHistory.legacyKey, 'x'.repeat(300000));
  assert.equal(hist.list().error, 'legacy-invalid');
  // Selection toggle / cap at 2 / clear
  const sel = DiagnosticHistory.selection();
  assert.equal(sel.toggle('a'), true);
  assert.equal(sel.toggle('b'), true);
  assert.equal(sel.toggle('c'), false);
  assert.equal(sel.toggle('a'), true);
  assert.deepEqual(sel.ids(), ['b']);
  sel.clear();
  assert.deepEqual(sel.ids(), []);
});

test('PointerKeyboardCapture covers capture, lock/unlock, wheel-hires, composition, and modifier unlock', async () => {
  const sent = [], failures = [], shortcuts = [];
  const docListeners = {}, surfListeners = {}, winListeners = {};
  const add = map => (ev, fn) => { (map[ev] = map[ev] || []).push(fn); };
  const rem = map => (ev, fn) => { map[ev] = (map[ev] || []).filter(x => x !== fn); };
  let locked = false;
  let lockShouldFail = false;
  const surface = {
    addEventListener: add(surfListeners),
    removeEventListener: rem(surfListeners),
    requestPointerLock() {
      if (lockShouldFail) return Promise.reject(new Error('denied'));
      locked = true;
      return Promise.resolve();
    }
  };
  const doc = {
    hidden: false,
    get pointerLockElement() { return locked ? surface : null; },
    exitPointerLock() { locked = false; },
    addEventListener: add(docListeners),
    removeEventListener: rem(docListeners),
    defaultView: { addEventListener: add(winListeners), removeEventListener: rem(winListeners) }
  };
  const cap = new PointerKeyboard(doc, surface, msg => sent.push(msg), f => failures.push(f), s => shortcuts.push(s));
  cap.start();

  // Mousedown when unlocked -> requests pointer lock
  surfListeners.mousedown[0]({ type: 'mousedown', buttons: 1, preventDefault() {} });
  await new Promise(r => setTimeout(r, 10));
  assert.equal(locked, true);

  // Mousemove & wheel when locked -> emits pointer & wheel-hires
  surfListeners.mousemove[0]({ type: 'mousemove', buttons: 2, movementX: 12, movementY: -5, preventDefault() {} });
  surfListeners.wheel[0]({ deltaX: 100, deltaY: -120, preventDefault() {} });
  surfListeners.contextmenu[0]({ preventDefault() {} });
  assert.ok(sent.some(m => m.type === 'pointer' && m.x === 12 && m.y === -5));
  assert.ok(sent.some(m => m.type === 'wheel-hires'));

  // Composition start/end -> sends text
  docListeners.compositionstart[0]();
  docListeners.compositionend[0]({ data: 'olá' });
  assert.ok(sent.some(m => m.type === 'text' && m.text === 'olá'));

  // Ctrl+Alt+Shift + regular key sets waitModifiers, releasing unlocks
  docListeners.keydown[0]({ type: 'keydown', code: 'KeyA', key: 'a', ctrlKey: true, altKey: true, shiftKey: true, preventDefault() {} });
  docListeners.keyup[0]({ type: 'keyup', code: 'KeyA', key: 'a', ctrlKey: false, altKey: false, shiftKey: false, preventDefault() {} });
  assert.equal(locked, false);

  // A denied pointer lock falls back to bounded in-surface motion, not a disconnected stream.
  lockShouldFail = true;
  surfListeners.mousedown[0]({ type: 'mousedown', buttons: 1, preventDefault() {} });
  await new Promise(r => setTimeout(r, 10));
  assert.deepEqual(failures, []);
  surfListeners.mousemove[0]({type:'mousemove',buttons:0,movementX:7,movementY:4,preventDefault(){}});
  assert.ok(sent.some(m=>m.type==='pointer'&&m.x===7&&m.y===4));

  cap.stop();
});

test('GatewayClient covers invalid trust, auth timeout, artwork chunk/error/cancel, endHostGame error/timeout, and error fan-out', async () => {
  const timers = [];
  const network = {
    close() {},
    request(cmd, payload) {
      if (cmd === 'connect') return Promise.resolve();
      if (cmd === 'send') return Promise.resolve();
      if (cmd === 'close') return Promise.resolve();
      return Promise.resolve();
    }
  };
  const clock = {
    setTimeout(fn) { timers.push(fn); return timers.length; },
    clearTimeout() {}
  };
  const client = new GatewayClient(network, clock);
  const listener = ev => network.onEvent(ev);
  const trust = { host: '192.168.1.5', port: 8000, fingerprint: 'a'.repeat(64), token: 'b'.repeat(64) };

  // Invalid trust rejected
  await assert.rejects(() => client.connect({ host: '192.168.1.5', fingerprint: 'bad', token: 'bad' }), /trusted gateway/);

  // Auth timeout path
  const pTimeout = client.connect(trust);
  await new Promise(r => setTimeout(r, 5));
  timers.shift()();
  await assert.rejects(() => pTimeout, /timed out/);

  // Connect & complete 3 initial messages
  const pConn = client.connect(trust);
  await new Promise(r => setTimeout(r, 5));
  listener({ type: 'message', text: JSON.stringify({ version: 1, type: 'authentication-required' }) });
  listener({ type: 'message', text: JSON.stringify({ version: 1, type: 'gateway-status', host: 'PC' }) });
  listener({ type: 'message', text: JSON.stringify({ version: 1, type: 'capabilities', codecs: ['h264'], artworkTransfer: 'chunks-v1' }) });
  listener({ type: 'message', text: JSON.stringify({ version: 1, type: 'session-status', state: 'idle' }) });
  await pConn;
  assert.equal(client.ready, true);

  // Artwork valid single chunk + invalid chunk + cancelArtwork
  const artOk = client.artwork('app-1');
  await new Promise(r => setTimeout(r, 5));
  listener({ type: 'message', text: JSON.stringify({ version: 1, type: 'app-artwork', appId: 'app-1', requestId: 1, available: true, mimeType: 'image/png', totalBytes: 3, offset: 0, last: true, data: 'QUJD' }) });
  assert.equal((await artOk).mimeType, 'image/png');

  const artBad = client.artwork('app-2');
  await new Promise(r => setTimeout(r, 5));
  listener({ type: 'message', text: JSON.stringify({ version: 1, type: 'app-artwork', appId: 'app-2', requestId: 2, available: true, mimeType: 'image/gif', totalBytes: 3, offset: 0, last: true, data: 'QUJD' }) });
  await assert.rejects(() => artBad, /Invalid artwork transfer/);

  const artCancel = client.artwork('app-3');
  await new Promise(r => setTimeout(r, 5));
  client.cancelArtwork();
  await assert.rejects(() => artCancel, /cancelled/i);

  // Pending request rejected by matching error message
  const listErr = client.listApps();
  await new Promise(r => setTimeout(r, 5));
  listener({ type: 'message', text: JSON.stringify({ version: 1, type: 'error', requestType: 'get-apps', message: 'host busy' }) });
  await assert.rejects(() => listErr, /host busy/);

  // endHostGame error response + timeout
  const stopErr = client.endHostGame();
  await new Promise(r => setTimeout(r, 5));
  listener({ type: 'message', text: JSON.stringify({ version: 1, type: 'error', requestType: 'stop-host-session', message: 'cannot stop' }) });
  await assert.rejects(() => stopErr, /cannot stop/);

  const stopTo = client.endHostGame();
  await new Promise(r => setTimeout(r, 5));
  while (timers.length) timers.pop()();
  await assert.rejects(() => stopTo, /did not confirm/i);

  client.close();
});
