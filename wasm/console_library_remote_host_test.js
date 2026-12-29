'use strict';
// A host that is not a WASM PC (a WebRTC gateway, platform/webrtc-host.js) opens in the same Library: it is not in the
// WASM host list, its games come from it, Play goes to it and not to the WASM launcher, and a host that moved is looked
// for by its own means.
const assert = require('assert');
const { fixture } = require('./fixtures/console-library.cjs');

(async () => {
  const f = fixture(); await f.flush();
  const played = [], started = [], followed = [];
  let closed = 0;
  const remote = {
    external: true, serverUid: 'rtc-0123456789abcdef', hostname: 'Pixel 8', online: true, paired: true, currentGame: 0, ppkstr: '', _authenticatedOnline: true,
    close() { closed++; },
    connect() { return remote.reachable === false ? Promise.reject(Object.assign(new Error('gone'), { unreachable: true })) : Promise.resolve('192.0.2.25'); },
    getAppListWithCacheFlush() { return Promise.resolve([{ id: 1, title: 'Android Screen' }, { id: 2, title: 'A Game' }]); },
    getBoxArt() { return Promise.resolve('data:image/png;base64,AAAA'); },
    play(appId) { played.push(appId); return Promise.resolve({ status: 'started' }); }
  };
  const wasmStart = f.c.startGame;
  f.c.startGame = function() { started.push([].slice.call(arguments)); return wasmStart.apply(this, arguments); };
  let movedSearches = 0;
  f.c.findMovedPc = () => { movedSearches++; };
  f.c.WebRtcBridge = { preferredHost(uid) { return uid === remote.serverUid ? remote : null; }, followMovedHost(host, done) { followed.push(host.hostname); } };

  assert.strictEqual(f.c.hosts[remote.serverUid], undefined, 'the host is not in the WASM host list');
  await f.c.ConsoleLibrary.open(remote); await f.flush();
  assert.ok(f.card(1) && f.card(2), 'its games are listed');
  assert.strictEqual(f.node('libraryStatus').textContent.includes('2 games'), true, f.node('libraryStatus').textContent);

  f.c.ConsoleLibrary.settings();
  assert.equal(closed, 1, 'Settings releases the external gateway');
  assert.strictEqual(f.c.ConsoleLibrary.back(), true);
  await f.flush();
  assert.ok(f.card(2), 'Settings returns to the WebRTC host, not the single WASM host');
  f.c.showApps = pc => f.c.ConsoleLibrary.open(pc);
  f.c.ConsoleLibrary.hide();
  assert.equal(closed, 2, 'leaving the Library releases the gateway');
  f.c.ConsoleLibrary.showHomeButton();
  assert.strictEqual(f.node('libraryHomeBtn').style.display, 'inline-flex');
  f.node('libraryHomeBtn').click();
  await f.flush();
  assert.ok(f.card(2), 'Home returns to the WebRTC Library');

  // Play goes to the host, never to the WASM launcher
  f.c.ConsoleLibrary.select(2); f.c.ConsoleLibrary.accept(); await f.flush();
  for (let i = 0; i < 5 && !played.length; i++) { f.node('libraryPlay').click(); await f.flush(); }
  assert.deepStrictEqual(played, [2], 'Play reaches the host with the Library\'s numeric id');
  assert.strictEqual(started.length, 0, 'the WASM launcher is not used for it');

  // A disconnect during gateway authentication may arrive without an error code.
  remote.webrtcOnly = true;
  f.c.prepareStreamAudio = () => {};
  const connect = remote.connect;
  for (const failure of [Error('Gateway connection closed'), Object.assign(Error('timeout'), {unreachable:true})]) {
    f.suspend(); f.c.isInGame = false;
    remote.online = false;
    remote.connect = () => Promise.reject(failure);
    await f.c.ConsoleLibrary.open(remote); await f.flush();
    const retries = [...f.timers].filter(([,timer]) => timer.ms === 4000);
    assert.strictEqual(retries.length, 1, failure.message);
    assert.strictEqual(f.node('libraryStatus').textContent, 'Checking PC...');
    remote.connect = () => { remote.online = true; return connect(); };
    const previous = played.length;
    f.node('libraryPlay').click(); await f.flush();
    assert.strictEqual(played.length, previous, 'no launch through a closed socket during the retry');
    f.timers.delete(retries[0][0]); retries[0][1].fn(); await f.flush();
    assert.strictEqual(played.length, previous + 1, 'one launch after reconnect');
  }
  remote.connect = connect;

  // A successful catalog can be followed by a delayed socket close from teardown.
  let listener;
  remote.gateway = () => ({subscribe(fn) { listener = fn; return () => { listener = null; }; }});
  f.suspend(); f.c.isInGame = false; remote.online = true;
  await f.c.ConsoleLibrary.open(remote); await f.flush();
  assert.strictEqual(typeof listener, 'function', 'monitor the authenticated menu socket');
  const old = listener;
  listener({type:'connection-closed'});
  assert.strictEqual(remote.online, false);
  assert.strictEqual(f.node('libraryStatus').textContent, 'Checking PC...');
  remote.connect = () => { remote.online = true; return connect(); };
  const delayed = [...f.timers].find(([,timer]) => timer.ms === 4000);
  assert(delayed); f.timers.delete(delayed[0]); delayed[1].fn(); await f.flush();
  assert(remote.online);
  old({type:'connection-closed'});
  assert(remote.online, 'late event from the previous socket is ignored');
  assert.match(f.node('libraryStatus').textContent, /2 games/);
  f.node('libraryPlay').click(); await f.flush();
  assert.strictEqual(listener, null, 'no menu subscription while streaming');
  remote.connect = connect;

  // A host that cannot be reached is looked for through its own search, not the WASM one
  f.suspend(); assert.equal(closed, 2, 'launch preserves the connection for the stream'); remote.reachable = false; f.c.isInGame = false;
  await f.c.ConsoleLibrary.open(remote); await f.flush();
  assert.strictEqual(movedSearches, 0, 'the WASM subnet search is not used');
  const retry = [...f.timers].find(([,timer]) => timer.ms === 4000);
  const beforeFailure = played.length; f.node('libraryPlay').click(); await f.flush();
  assert(retry); f.timers.delete(retry[0]); retry[1].fn(); await f.flush();
  assert.strictEqual(played.length, beforeFailure, 'a failed retry must release pending Play');
  assert.deepStrictEqual(followed, ['Pixel 8'], 'its own search is');
  assert(![...f.timers.values()].some(t => t.ms === 4000), 'no endless retry');

  // The WASM PC of the fixture still works as before: it is in the list and Play reaches startGame
  f.suspend(); f.c.isInGame = false;
  await f.open(); await f.flush();
  f.c.ConsoleLibrary.select(1);
  for (let i = 0; i < 5 && !started.length; i++) { f.node('libraryPlay').click(); await f.flush(); }
  assert.ok(started.length >= 1, 'a WASM PC still starts through startGame');
  f.suspend();
  console.log('console_library_remote_host_test: a WebRTC host opens in the Library, plays through itself and is searched by its own means PASS');
})().catch(e => { console.error(e); process.exitCode = 1; });
