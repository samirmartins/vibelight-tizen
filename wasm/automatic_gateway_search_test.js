'use strict';
const assert = require('assert');
const load = require('./fixtures/index-app.cjs');

function fixture(saved) {
  let current, timer, active = false;
  const events = [], chain = load.chain();
  const app = load({
    $: () => chain, document: {hidden: false, getElementById: () => ({
      getAttribute: () => null, setAttribute() {}, classList: chain
    })},
    hosts: saved ? {pc: {}} : {}, Views: {Hosts: {}, Apps: {}},
    Navigation: {push() {}, pop() {}, start() {}, switch() {},
      change(view) { current = view; }, isCurrent: view => current === view},
    ConsoleLibrary: {hide() {}, showHomeButton() {}, ready() {}},
    stopPollingHosts() {}, startPollingHosts() {}, snackbarLog() {}, snackbarLogLong() {},
    setTimeout(fn) { timer = fn; return 1; }, clearTimeout() { timer = null; },
    stopSubnetScanner() { active = false; },
    startSubnetScanner() { active = false; events.push('wasm'); },
    searchForPcs(done) { if (!saved) events.push('wasm'); done(0); return true; },
    WebRtcBridge: {enabled: () => true, discoverGateways() {
      active = true; events.push('rtc'); return Promise.resolve(0);
    }}
  });
  return {app, events, active: () => active, tick() { const fn = timer; timer = null; if (fn) fn(); }};
}

for (const saved of [false, true]) {
  const f = fixture(saved);
  f.app.restoreUiAfterWasmLoad();
  f.tick();
  assert.deepStrictEqual(f.events, saved ? ['rtc'] : ['wasm', 'rtc']);
  assert(f.active(), 'the WASM scan must not cancel the gateway scan');
  f.app.showSettingsMode();
  assert(!f.active(), 'leaving Hosts cancels discovery');
  f.app.showHosts(); f.tick();
  assert.strictEqual(f.events.filter(e => e === 'rtc').length, 2);
}
for (const leave of [
  app => { app.document.hidden = true; }, app => { app.isInGame = true; },
  app => app.Navigation.change(app.Views.Apps), app => { app.isDialogOpen = true; }
]) {
  const f = fixture(false);
  f.app.restoreUiAfterWasmLoad(); leave(f.app); f.tick();
  assert.deepStrictEqual(f.events, [], 'no background scan outside the Hosts grid');
}
{
  const f = fixture(false);
  f.app.restoreUiAfterWasmLoad(); f.app.searchForPcsCard(); f.tick();
  assert.deepStrictEqual(f.events, ['wasm','rtc'], 'manual search supersedes the scheduled scan');
}
console.log('automatic_gateway_search_test: discovery order, saved hosts and cancellation OK');

{
  const f=fixture(true);
  f.app.restoreUiAfterWasmLoad();
  f.app.isDialogOpen=true; f.tick();
  f.app.isDialogOpen=false; f.tick();
  assert.deepStrictEqual(f.events,['rtc'],'revisit a scan skipped by a dialog');
  setImmediate(()=>{
    f.tick();
    assert.deepStrictEqual(f.events,['rtc','rtc'],'a gateway enabled later is still discoverable');
  });
}

for (const manual of [false,true]) {
  const f=fixture(true);
  let scans=0;
  f.app.WebRtcBridge.discoverGateways=async()=>{scans++;return 1;};
  f.app.restoreUiAfterWasmLoad();
  if (manual) f.app.searchForPcsCard();
  else f.tick();
  setImmediate(()=>{
    f.tick();
    assert.equal(scans,2,'one visible candidate must not stop discovery of other gateways');
    f.app.showSettingsMode();
    setImmediate(()=>{f.tick();assert.equal(scans,2,'no stale restart in Settings');});
  });
}
{
  const f = fixture(false), labels = {};
  f.app.document.getElementById = id => labels[id] || (labels[id] = {});
  f.app.restoreUiAfterWasmLoad();
  f.tick();
  assert.equal(labels.scanDeviceLabel.textContent, 'Searching for devices...');
  setImmediate(() => {
    assert.equal(labels.scanDeviceLabel.textContent, 'Search again');
    assert.equal(labels.addDeviceLabel.textContent, 'Enter IP');
    f.app.discoveryFeedback(true);
    f.app.showSettingsMode();
    assert.equal(labels.scanDeviceLabel.textContent, 'Find devices','leaving cancels the progress label');
  });
}
