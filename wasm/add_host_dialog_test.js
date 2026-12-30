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

function hostFixture() {
  const handlers = {}, pending = [], routes = [], timers = new Map();
  let stopped=0, timerId=0;
  const button = {off() {}, on(_, cb) { handlers[this.id] = cb; },
    prop(name) { return name === 'checked' ? true : this; },
    addClass() { return this; }, removeClass() { return this; }, val() { return ['192','0','2','10'][Number(this.id.slice(-1)) - 1]; }};
  const modal = {style: {}, showModal() {}, close() {}};
  const context = load({
    document: {querySelector: () => modal, activeElement: {blur() {}}},
    Navigation: {push() {}, pop() {}}, Views: {}, myUniqueid: 'tv',
    $: id => ({...button, id}), snackbarLogLong() {}, snackbarLog() {},
    setTimeout(fn,ms){timers.set(++timerId,{fn,ms});return timerId;},
    clearTimeout(id){timers.delete(id);},
    updateIpAddressInputValidationState() {}, initIpAddressFields() {},
    NvHTTP: function() { this.refreshServerInfoAtAddress = () => Promise.reject(new Error('offline')); },
    stopSubnetScanner(){stopped++;},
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
  return {context,submit,flush,timers,pending,routes,handlers};
}

async function retryPairing() {
  const {context,submit,flush,pending,routes,handlers}=hostFixture();
  const probe=context.WebRtcBridge.probeForAddHost;
  context.WebRtcBridge.probeForAddHost=()=>{throw Error('failed initialization');};
  submit(); await flush();
  context.WebRtcBridge.probeForAddHost=probe;
  submit(); submit();
  assert.strictEqual(pending.length, 1, 'only one probe per attempt');
  handlers['#cancelAddHost']();
  submit(); assert.equal(pending.length, 2, 'retry without reopening the dialog');
  pending.shift()({}); await flush();
  assert.deepStrictEqual(routes, [], 'ignore late probe after cancel');
  pending.shift()(null); await flush();
  submit(); pending.shift()({}); await flush();
  assert.deepStrictEqual(routes, ['192.0.2.10']);
}
async function pairingDeadlines() {
  for (const mode of ['wasm','slow-wasm','dual','android','cancel']) {
    const {context,submit,flush,timers,handlers}=hostFixture();
    const routes=[];
    let reply,wasm,offline,cancelled=0;
    context.NvHTTP=function(){this.refreshServerInfoAtAddress=()=>new Promise((resolve,reject)=>{wasm=resolve;offline=reject;});};
    context.pairingDialog=()=>routes.push('wasm');
    context.WebRtcBridge.probeForAddHost=(_,port,attempt)=>new Promise(resolve=>{
      assert.equal(port,8000);
      reply=resolve;
      attempt.cancel=()=>{cancelled++;resolve(null);};
    });
    context.WebRtcBridge.routeAddHost=async opts=>routes.push(opts.wasmOk?'dual':opts.rtc.deviceKind);
    submit();
    if(mode!=='slow-wasm' && mode!=='android') wasm();
    await flush();
    if(mode==='dual') reply({deviceKind:'pc'});
    else if(mode==='cancel') handlers['#cancelAddHost']();
    else {
      assert.deepStrictEqual(routes,[]);
      for(const [id,timer] of timers)if(timer.ms===1500){timers.delete(id);timer.fn();}
      await flush();
      if(mode==='slow-wasm'){assert.equal(cancelled,0);wasm();}
      if(mode==='android'){assert.equal(cancelled,0);reply({deviceKind:'android'});offline();}
    }
    await flush();
    assert.deepStrictEqual(routes,['android','cancel'].includes(mode)?[]:[mode==='slow-wasm'?'wasm':mode],mode);
    assert.equal(cancelled,['wasm','slow-wasm','cancel'].includes(mode)?1:0);
    assert(![...timers.values()].some(t=>t.ms===1500),'release the optional WebRTC deadline');
    reply({deviceKind:'pc'});
    await flush();
    assert.equal(routes.length,['android','cancel'].includes(mode)?0:1,'ignore late responses');
  }
}
retryPairing().then(pairingDeadlines).then(() => console.log('add_host_dialog_test: defaults, octets, cancellation and retry PASS')).catch(error => { console.error(error); process.exitCode = 1; });
