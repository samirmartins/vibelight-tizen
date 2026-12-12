// The TV's real client code (wasm/platform/webrtc/src) talking to the Android host core. The JVM test starts the host,
// opens pairing and approves it, then runs this file with VL_HOST, VL_PORT, VL_LAN_IP and REPO_ROOT.
import test from 'node:test';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';

const root = process.env.REPO_ROOT, host = process.env.VL_HOST, port = Number(process.env.VL_PORT), lanIp = process.env.VL_LAN_IP;
const load = name => import(pathToFileURL(`${root}/wasm/platform/webrtc/src/${name}`).href);
const {NativeWebSocketNetwork, lanWebSocketUrl} = await load('native-websocket.mjs');
const {NativeGatewayDiscovery} = await load('lan-discovery.mjs');
const {PairingController} = await load('pairing-controller.mjs');
const {GatewayClient} = await load('gateway-client.mjs');
const {SessionController} = await load('session-controller.mjs');
const {TrustStore, isHex} = await load('trust-store.mjs');
const {defaults} = await load('preferences.mjs');
const {validHostStats, validMediaFacts} = await load('media-facts.mjs');

class Storage { constructor() { this.value = null; } getItem() { return this.value; } setItem(_, value) { this.value = value; } }
const waitFor = async (check, what, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (check()) return; await new Promise(r => setTimeout(r, 25)); }
  assert.fail('Timed out waiting for ' + what);
};

let trusted = null;
const store = new TrustStore(new Storage());

test('the TV probes the phone and learns the fingerprint it will pin', async () => {
  const network = new NativeWebSocketNetwork();
  const hello = await network.request('probe', {host, port});
  assert.ok(isHex(hello.fingerprint, 64));
  network.close();
});

test('the TV pairs with the phone and keeps the credential', async () => {
  const states = [];
  const pairing = new PairingController(new NativeWebSocketNetwork(), store, () => true, {onState: s => states.push(s.state)});
  const candidate = await pairing.probe(host, port);
  assert.ok(isHex(candidate.fingerprint, 64));
  trusted = await pairing.confirm();
  assert.ok(isHex(trusted.deviceId, 32) && isHex(trusted.token, 64));
  assert.deepEqual(store.load(candidate.fingerprint), trusted);
  for (const expected of ['probing', 'compare-certificate', 'connecting', 'authorize-on-pc', 'paired']) assert.ok(states.includes(expected), `${expected} in ${states}`);
});

test('the TV connects with the saved credential and gets status and capabilities', async () => {
  const gateway = new GatewayClient(new NativeWebSocketNetwork());
  const status = await gateway.connect(trusted);
  assert.equal(status.deviceKind, 'android');
  assert.equal(gateway.capabilities.artworkTransfer, 'chunks-v1');
  assert.ok(gateway.capabilities.videoModes.length > 0);
  gateway.close();
});

test('a wrong token is refused and the TV is told so', async () => {
  const gateway = new GatewayClient(new NativeWebSocketNetwork());
  await assert.rejects(gateway.connect({...trusted, token: '0'.repeat(64)}));
  gateway.close();
});

test('the library lists the phone\'s apps and loads a cover in chunks', async () => {
  const gateway = new GatewayClient(new NativeWebSocketNetwork());
  await gateway.connect(trusted);
  const apps = await gateway.listApps();
  assert.deepEqual(apps.apps.map(a => a.id), ['1', 'com.game']);
  const cover = await gateway.artwork('com.game', apps.sourceId);
  assert.equal(cover.available, true);
  assert.equal(cover.mimeType, 'image/png');
  assert.equal(Buffer.from(cover.data, 'base64').length, 120000);
  const none = await gateway.artwork('1', apps.sourceId);
  assert.equal(none.available, false);
  gateway.close();
});

test('a stream starts, reaches streaming with the TV\'s own session controller, and stops', async () => {
  const gateway = new GatewayClient(new NativeWebSocketNetwork());
  await gateway.connect(trusted);
  const offers = [], states = [];
  const media = {
    prepare() {}, close() {}, candidate: async () => {},
    async offer(message) {
      offers.push(message);
      // The real TV answers with its own SDP; the phone only needs a session-matched answer here.
      await gateway.send({version: 1, type: 'answer', sessionId: message.sessionId, sdp: 'v=0\r\n'});
      media.onReady();
    }
  };
  const input = {prepare() {}, start() {}, stop() {}, suppress() {}};
  const controller = new SessionController(gateway, media, input, state => states.push(state), globalThis, {start() {}, stop() {}, rateX100: () => 6000});
  const errors = [], stats = [], facts = [], quality = [];
  controller.onError = e => errors.push(e); controller.onHostStats = m => stats.push(m); controller.onMediaFacts = m => facts.push(m); controller.onConnectionStatus = q => quality.push(q);
  await controller.start('1', {...defaults});
  await waitFor(() => controller.state === 'streaming', `streaming (states: ${states}, errors: ${errors})`);
  assert.equal(offers.length, 1);
  assert.ok(Number.isSafeInteger(offers[0].sessionId) && offers[0].sessionId > 0);
  // The diagnostics the phone sends are accepted by the TV's own validators and reach the controller's callbacks.
  await waitFor(() => stats.length && facts.length && quality.length, 'host-stats, media-facts and connection-status');
  assert.ok(validHostStats(stats[0]) && validMediaFacts(facts[0]));
  assert.equal(quality[0], 'poor');
  controller.disconnect();
  await waitFor(() => controller.state === 'idle', 'idle after stop');
  assert.deepEqual(errors, []);
  controller.dispose(); gateway.close();
});

test('a request the phone cannot honour comes back as an error the TV shows', async () => {
  const gateway = new GatewayClient(new NativeWebSocketNetwork());
  await gateway.connect(trusted);
  const errors = [];
  const media = {prepare() {}, close() {}, offer: async () => {}, candidate: async () => {}};
  const input = {prepare() {}, start() {}, stop() {}, suppress() {}};
  const controller = new SessionController(gateway, media, input, () => {}, globalThis, {start() {}, stop() {}, rateX100: () => 6000});
  controller.onError = e => errors.push(e);
  await controller.start('1', {...defaults, width: 3840, height: 2160, bitrateKbps: 80000});
  await waitFor(() => errors.length > 0, 'an error for 4K');
  assert.match(errors[0], /resolution/i);
  controller.dispose(); gateway.close();
});

test('the TV\'s subnet scan finds the phone', async (t) => {
  if (!lanIp) return t.skip('no private LAN address on this machine');
  const [a, b, c, d] = lanIp.split('.').map(Number);
  if (d % 4 === 0 || d % 4 === 3) return t.skip('address is a /30 network or broadcast');
  const tvIp = [a, b, c, (d & ~3) + (d % 4 === 1 ? 2 : 1)].join('.');
  const found = await new NativeGatewayDiscovery().request('discover', {ip: tvIp, mask: '255.255.255.252', port, nonce: '0'.repeat(32)}, 3000);
  assert.ok(found.hosts.some(h => h.host === lanIp && h.port === port), JSON.stringify(found));
});
