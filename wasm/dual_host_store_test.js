'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const storePath = path.resolve(__dirname, 'platform/dual-host-store.js');
assert(fs.existsSync(storePath), 'dual-host-store.js must exist');

function loadStore(initial = {}) {
  const mem = Object.assign({}, initial);
  const ctx = {
    localStorage: {
      getItem: k => (Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : null),
      setItem: (k, v) => { mem[k] = String(v); },
      removeItem: k => { delete mem[k]; }
    },
    console
  };
  vm.runInNewContext(fs.readFileSync(storePath, 'utf8'), ctx);
  return { store: ctx.DualHostStore, mem };
}

// 1. Unified 1-card grouping: WASM only, WebRTC only, dual-sync, and Android
{
  const { store } = loadStore();
  store.upsertWasm({ serverUid: 'uid-pc1', hostname: 'Gaming-PC', address: '192.0.2.10', paired: true });
  let cards = store.list();
  assert.strictEqual(cards.length, 1);
  assert.strictEqual(cards[0].badge, 'WASM');
  assert.strictEqual(cards[0].defaultTransport, 'wasm');

  // Linking WebRTC on the same IP merges into the SAME card
  store.upsertWebRtc({ gatewayId: 'gw-1', hostname: 'Gaming-PC', address: '192.0.2.10', port: 8000, deviceKind: 'pc', paired: true });
  cards = store.list();
  assert.strictEqual(cards.length, 1, 'same-IP WASM + WebRTC must collapse into 1 card');
  assert.strictEqual(cards[0].badge, 'WASM · WebRTC');
  assert.strictEqual(cards[0].defaultTransport, 'wasm', 'dual-sync defaults to WASM');
  assert.strictEqual(cards[0].canSwitch, true);

  // Android host stays separate with Android · WebRTC badge
  store.upsertWebRtc({ gatewayId: 'gw-android', hostname: 'Pixel-9', address: '192.0.2.25', port: 8000, deviceKind: 'android', paired: true });
  cards = store.list();
  assert.strictEqual(cards.length, 2);
  const android = cards.find(c => c.hostname === 'Pixel-9');
  assert.strictEqual(android.badge, 'Android · WebRTC');
  assert.strictEqual(android.defaultTransport, 'webrtc');
  assert.strictEqual(android.canSwitch, false);
}

// 2. Selective unpairing: removing WASM keeps WebRTC; removing WebRTC keeps WASM; removing PC deletes both
{
  const { store } = loadStore();
  store.upsertWasm({ serverUid: 'uid-pc1', hostname: 'PC', address: '192.0.2.10', paired: true });
  store.upsertWebRtc({ gatewayId: 'gw-1', hostname: 'PC', address: '192.0.2.10', port: 8000, deviceKind: 'pc', paired: true });
  const id = store.list()[0].id;

  store.removeTransport(id, 'webrtc');
  assert.strictEqual(store.list().length, 1);
  assert.strictEqual(store.list()[0].badge, 'WASM');
  assert.strictEqual(store.list()[0].canSwitch, false);

  store.upsertWebRtc({ gatewayId: 'gw-1', hostname: 'PC', address: '192.0.2.10', port: 8000, deviceKind: 'pc', paired: true });
  store.removeTransport(id, 'wasm');
  assert.strictEqual(store.list().length, 1);
  assert.strictEqual(store.list()[0].badge, 'WebRTC');

  store.removeHost(id);
  assert.strictEqual(store.list().length, 0);
}

// 3. Persistence does not clobber existing v5.0.1 localStorage keys
{
  const { store, mem } = loadStore({ 'moonlight.console.v1': '{"preferred":"u1","hosts":{}}' });
  store.upsertWebRtc({ gatewayId: 'gw-1', hostname: 'PC', address: '192.0.2.10', port: 8000, deviceKind: 'pc', paired: true });
  assert.strictEqual(mem['moonlight.console.v1'], '{"preferred":"u1","hosts":{}}');
}

console.log('dual_host_store_test: 1-card grouping, WASM default, Android badge, selective unpair and storage isolation PASS');
