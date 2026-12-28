'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const storePath = path.resolve(__dirname, 'platform/dual-host-store.js');
assert(fs.existsSync(storePath), 'dual-host-store.js must exist');

const FP1 = 'a'.repeat(64), FP2 = 'b'.repeat(64);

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

  // Explicitly linking paired WebRTC to the paired WASM UID merges into the SAME card
  store.upsertWebRtc({ fingerprint: FP1, hostname: 'Gaming-PC', address: '192.0.2.10', port: 8000, deviceKind: 'pc', paired: true, wasmUid: 'uid-pc1' });
  cards = store.list();
  assert.strictEqual(cards.length, 1, 'explicitly associated WASM + WebRTC must collapse into 1 card');
  assert.strictEqual(cards[0].badge, 'WASM · WebRTC');
  assert.strictEqual(cards[0].defaultTransport, 'wasm', 'dual-sync defaults to WASM');
  assert.strictEqual(cards[0].canSwitch, true);

  // Android host stays separate with Android · WebRTC badge
  store.upsertWebRtc({ fingerprint: FP2, hostname: 'Pixel-9', address: '192.0.2.25', port: 8000, deviceKind: 'android', paired: true });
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
  store.upsertWebRtc({ fingerprint: FP1, hostname: 'PC', address: '192.0.2.10', port: 8000, deviceKind: 'pc', paired: true, wasmUid: 'uid-pc1' });
  const id = store.list()[0].id;

  store.removeTransport(id, 'webrtc');
  assert.strictEqual(store.list().length, 1);
  assert.strictEqual(store.list()[0].badge, 'WASM');
  assert.strictEqual(store.list()[0].canSwitch, false);

  store.upsertWebRtc({ fingerprint: FP1, hostname: 'PC', address: '192.0.2.10', port: 8000, deviceKind: 'pc', paired: true, wasmUid: 'uid-pc1' });
  store.removeTransport(id, 'wasm');
  assert.strictEqual(store.list().length, 1);
  assert.strictEqual(store.list()[0].badge, 'WebRTC');

  store.removeHost(store.list()[0].id);
  assert.strictEqual(store.list().length, 0);
}

// 3. Persistence does not clobber existing v5.0.1 localStorage keys
{
  const { store, mem } = loadStore({ 'moonlight.console.v1': '{"preferred":"u1","hosts":{}}' });
  store.upsertWebRtc({ fingerprint: FP1, hostname: 'PC', address: '192.0.2.10', port: 8000, deviceKind: 'pc', paired: true, wasmUid: 'uid-pc1' });
  assert.strictEqual(mem['moonlight.console.v1'], '{"preferred":"u1","hosts":{}}');
}

// 4. Identity is the gateway's fingerprint, not its address: a new IP updates the card instead of adding one
{
  const { store } = loadStore();
  store.upsertWebRtc({ fingerprint: FP1, hostname: 'Gaming-PC', address: '192.0.2.10', port: 8000, deviceKind: 'pc', paired: true });
  store.upsertWebRtc({ fingerprint: FP1, hostname: 'Gaming-PC', address: '192.0.2.77', port: 8000, deviceKind: 'pc', paired: true });
  assert.strictEqual(store.list().length, 1, 'the same gateway at a new address is still one card');
  assert.strictEqual(store.list()[0].address, '192.0.2.77');
  store.upsertWebRtc({ fingerprint: FP2, hostname: 'Other', address: '192.0.2.77', port: 8000, deviceKind: 'pc', paired: true });
  assert.strictEqual(store.list().length, 2, 'two gateways are never merged just because they share an address');
  assert.strictEqual(store.updateAddress(FP1, '192.0.2.99', 8001), true);
  const moved = store.list().find(c => c.webrtc.fingerprint === FP1);
  assert.strictEqual(moved.address, '192.0.2.99'); assert.strictEqual(moved.webrtc.port, 8001);
  assert.strictEqual(store.updateAddress('c'.repeat(64), '192.0.2.1', 8000), false);
}

// 5. A WASM host and an explicitly associated WebRTC gateway are one card; the gateway keeps its own identity
{
  const { store } = loadStore();
  store.upsertWasm({ serverUid: 'uid-pc1', hostname: 'PC', address: '192.0.2.10', paired: true });
  store.upsertWebRtc({ fingerprint: FP1, hostname: 'PC', address: '192.0.2.10', port: 8000, deviceKind: 'pc', paired: true, wasmUid: 'uid-pc1' });
  store.upsertWebRtc({ fingerprint: FP1, hostname: 'PC', address: '192.0.2.10', port: 8000, deviceKind: 'pc', paired: true, wasmUid: 'uid-pc1' });
  assert.strictEqual(store.list().length, 1);
  assert.strictEqual(store.list()[0].webrtc.fingerprint, FP1);
  assert.strictEqual(store.upsertWebRtc({ fingerprint: 'not-a-fingerprint', address: '192.0.2.10' }), null, 'a gateway without a real identity is not stored');
}

// 6. Removing the WebRTC side forgets its credential; removing only WASM keeps it
{
  const forgotten = [];
  const { store } = loadStore();
  store.onForgetWebRtc = fp => forgotten.push(fp);
  store.upsertWasm({ serverUid: 'uid-pc1', hostname: 'PC', address: '192.0.2.10', paired: true });
  store.upsertWebRtc({ fingerprint: FP1, hostname: 'PC', address: '192.0.2.10', port: 8000, deviceKind: 'pc', paired: true, wasmUid: 'uid-pc1' });
  const id = store.list()[0].id;
  store.removeTransport(id, 'wasm');
  assert.deepStrictEqual(forgotten, [], 'deleting the WASM side does not touch the WebRTC credential');
  assert.strictEqual(store.list()[0].badge, 'WebRTC', 'and the gateway stays listed');
  store.removeTransport(store.list()[0].id, 'webrtc');
  assert.deepStrictEqual(forgotten, [FP1]); assert.strictEqual(store.list().length, 0);
  store.upsertWebRtc({ fingerprint: FP2, hostname: 'P', address: '192.0.2.5', port: 8000, deviceKind: 'android', paired: true });
  store.removeHost(store.list()[0].id);
  assert.deepStrictEqual(forgotten, [FP1, FP2], 'forgetting the PC forgets the gateway too');
}

// 7. Old entries made with the invented identity cannot work (they never held a credential) and are dropped; WASM data stays
{
  const legacy = JSON.stringify({ version: 1, hosts: [
    { id: 'host-1', hostname: 'PC', address: '192.0.2.10', wasm: { serverUid: 'uid-pc1', hostname: 'PC', address: '192.0.2.10', httpPort: 47989, paired: true }, webrtc: { gatewayId: 'gw-192.0.2.10', hostname: 'PC', address: '192.0.2.10', port: 8000, deviceKind: 'pc', fingerprint: '', paired: true } },
    { id: 'host-2', hostname: 'Phone', address: '192.0.2.25', wasm: null, webrtc: { gatewayId: 'gw-x', hostname: 'Phone', address: '192.0.2.25', port: 8000, deviceKind: 'android', fingerprint: '', paired: true } }
  ] });
  const { store } = loadStore({ 'vibelight.dual-hosts.v1': legacy });
  assert.strictEqual(store.list().length, 1, 'the phone entry had nothing but the invented identity');
  assert.strictEqual(store.list()[0].badge, 'WASM'); assert.strictEqual(store.list()[0].webrtc, null);
}

// 8. Nothing secret is kept here: the credential lives in the engine's own trust store
{
  const { store, mem } = loadStore();
  store.upsertWebRtc({ fingerprint: FP1, hostname: 'PC', address: '192.0.2.10', port: 8000, deviceKind: 'pc', paired: true, token: 'f'.repeat(64), deviceId: 'e'.repeat(32) });
  const saved = mem['vibelight.dual-hosts.v1'];
  assert(!saved.includes('f'.repeat(64)) && !saved.includes('e'.repeat(32)) && !/token|deviceId/.test(saved), 'no credential in the host list');
}

// 9. A WebRTC side whose credential is gone from the engine's trust store is dropped at start-up
{
  const { store } = loadStore();
  store.upsertWasm({ serverUid: 'uid-pc1', hostname: 'PC', address: '192.0.2.10', paired: true });
  store.upsertWebRtc({ fingerprint: FP1, hostname: 'PC', address: '192.0.2.10', port: 8000, deviceKind: 'pc', paired: true, wasmUid: 'uid-pc1' });
  store.upsertWebRtc({ fingerprint: FP2, hostname: 'Phone', address: '192.0.2.25', port: 8000, deviceKind: 'android', paired: true });
  assert.strictEqual(store.reconcile(fp => fp === FP1), true);
  assert.strictEqual(store.list().length, 1); assert.strictEqual(store.list()[0].badge, 'WASM · WebRTC');
  assert.strictEqual(store.reconcile(() => true), false);
}

console.log('dual_host_store_test: 1-card grouping, fingerprint identity, address changes, cascade, legacy migration and storage isolation PASS');

// Shared IP (including DHCP reuse) never proves identity in either direction.
{
  const {store,mem}=loadStore();
  const a={serverUid:'pc-a',hostname:'A',address:'192.0.2.10',paired:true};
  const b={serverUid:'pc-b',hostname:'B',address:a.address,paired:true};
  const phone={fingerprint:FP2,hostname:'Phone',address:a.address,deviceKind:'android',paired:true,wasmUid:'pc-a'};
  const gateway={fingerprint:FP1,hostname:'Gateway',address:a.address,deviceKind:'pc',paired:true};
  store.upsertWebRtc(phone); store.upsertWasm(a); store.upsertWebRtc(gateway); store.upsertWasm(b);
  assert.strictEqual(store.list().length,4,'even a phone claiming a WASM UID remains separate');
  const linked=store.upsertWebRtc({...gateway,wasmUid:'pc-a'});
  assert.strictEqual(linked.wasm.serverUid,'pc-a');
  assert.strictEqual(store.list().length,3,'explicit sync folds an already saved RTC-only card into its PC card');
  store.updateAddress(FP1,'192.0.2.11',8001);
  store.upsertWasm({...a,address:'192.0.2.12'});
  const reloaded=loadStore(mem).store;
  assert.strictEqual(reloaded.list().length,3,'verified link survives different addresses and process restart');
  assert.strictEqual(reloaded.list().find(x=>x.webrtc&&x.webrtc.fingerprint===FP1).wasm.serverUid,'pc-a');
  reloaded.upsertWebRtc({...gateway,wasmUid:'pc-b'});
  assert.strictEqual(reloaded.list().find(x=>x.webrtc&&x.webrtc.fingerprint===FP1).wasm.serverUid,'pc-a','another pairing cannot silently steal an established link');
}
{
  const old={version:1,hosts:[{id:'host-pc-a',hostname:'A',address:'192.0.2.10',
    wasm:{serverUid:'pc-a',hostname:'A',address:'192.0.2.10',paired:true},
    webrtc:{fingerprint:FP2,hostname:'Phone',address:'192.0.2.10',port:8000,deviceKind:'android',paired:true}}]};
  const {store,mem}=loadStore({'vibelight.dual-hosts.v1':JSON.stringify(old)});
  assert.strictEqual(store.list().length,2,'legacy unverified merged records split, retaining both pairings');
  assert.strictEqual(store.list().find(x=>x.webrtc).badge,'Android · WebRTC');
  assert.strictEqual(store.list().find(x=>x.wasm).id,'host-pc-a');
  assert.strictEqual(loadStore(mem).store.list().length,2);
}

// A PC re-added after its WASM side was removed must not reuse the surviving gateway card's ID.
{
  const {store,mem}=loadStore();
  const pc={serverUid:'readded',hostname:'PC',address:'192.0.2.10',paired:true};
  const gateway={fingerprint:FP1,hostname:'PC Gateway',address:pc.address,paired:true,deviceKind:'pc',wasmUid:pc.serverUid};
  const host=store.upsertWasm(pc);
  store.upsertWebRtc(gateway);
  store.removeTransport(host.id,'wasm');
  store.upsertWasm(pc);
  assert.strictEqual(new Set(store.list().map(h=>h.id)).size,2,'the surviving gateway and the re-added native PC have distinct IDs');
  assert.strictEqual(store.get(store.list().find(h=>h.wasm).id).wasm.serverUid,pc.serverUid);
  assert.strictEqual(loadStore(mem).store.list().length,2);
}
