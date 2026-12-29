'use strict';
const assert = require('assert');
const load = require('./fixtures/index-app.cjs');

for (const value of [undefined, false, true]) {
  const input = {style:{}}, octets = {style:{}}, toggle = {};
  const app = load({
    $: () => ({prop: () => toggle.checked}),
    document: {
      querySelector: () => ({MaterialSwitch: {
        on() { toggle.checked = true; }, off() { toggle.checked = false; }
      }}),
      getElementById: id => ({ipAddressInputField:input, ipAddressSelectFields:octets, ipAddressFieldModeSwitch:toggle})[id]
    },
    getPreferenceData(key, cb) { if (key === 'ipAddressFieldMode') cb({[key]:value}); }
  });
  app.loadUserDataCb();
  assert.strictEqual(toggle.checked, value !== false);
  assert.strictEqual(octets.style.display, toggle.checked ? 'block' : 'none');
  assert.strictEqual(input.style.display, toggle.checked ? 'none' : 'block');
}
const defaults = load.restoreDefaults();
assert.strictEqual(defaults.stored.ipAddressFieldMode, true);
assert.strictEqual(defaults.switches['#ipAddressFieldModeBtn'], true);

const fields = {};
const dialog = load({document: {
  createElement: () => ({}),
  getElementById(id) {
    return fields[id] ||= {options: [], appendChild(option) { this.options.push(option); }};
  }
}});
for (let i = 0; i < 20; i++) dialog.initIpAddressFields();
for (const field of Object.values(fields)) {
  assert.strictEqual(field.options.length, 256);
  assert.strictEqual(field.options.filter(o => o.selected).length, 1);
}

async function retryPairing() {
  let stopped=0;
  const handlers = {}, pending = [], routes = [];
  const button = {off() {}, on(_, cb) { handlers[this.id] = cb; },
    prop(name) { return name === 'checked' ? true : this; },
    addClass() { return this; }, removeClass() { return this; }, val() { return ['192','0','2','10'][Number(this.id.slice(-1)) - 1]; }};
  const modal = {style: {}, showModal() {}, close() {}};
  const context = load({
    document: {querySelector: () => modal, activeElement: {blur() {}}},
    Navigation: {push() {}, pop() {}}, Views: {}, myUniqueid: 'tv',
    $: id => ({...button, id}), setTimeout() {}, snackbarLogLong() {},
    updateIpAddressInputValidationState() {}, initIpAddressFields() {},
    NvHTTP: function() { this.refreshServerInfoAtAddress = () => Promise.reject(new Error('offline')); },
    stopSubnetScanner(){stopped++;}, clearTimeout(){},
    WebRtcBridge: {
      enabled: () => true,
      probeForAddHost: () => new Promise(resolve => pending.push(resolve)),
      routeAddHost: async opts => routes.push(opts.address)
    }
  });
  const submit = () => handlers['#continueAddHost']();
  const flush = () => new Promise(resolve => setImmediate(resolve));
  context.addHostDialog();
  assert.equal(stopped,1);
  const probe=context.WebRtcBridge.probeForAddHost;
  context.WebRtcBridge.probeForAddHost=()=>{throw Error('failed initialization');};
  submit(); await flush();
  context.WebRtcBridge.probeForAddHost=probe;
  submit(); submit();
  assert.strictEqual(pending.length, 1, 'only one probe per attempt');
  handlers['#cancelAddHost']();
  context.addHostDialog();
  pending.shift()({}); await flush();
  assert.deepStrictEqual(routes, [], 'ignore late probe after cancel');
  submit(); pending.shift()(null); await flush();
  submit(); pending.shift()({}); await flush();
  assert.deepStrictEqual(routes, ['192.0.2.10']);
}
retryPairing().then(() => console.log('add_host_dialog_test: defaults, octets, cancellation and retry PASS')).catch(error => { console.error(error); process.exitCode = 1; });
