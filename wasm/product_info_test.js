'use strict';
// The model code is only shown in "System info". The Samsung TV emulator throws on it, and an unguarded call
// at load leaves the app on "Loading VibeLight..." for ever.
const assert=require('assert'),fs=require('fs'),vm=require('vm');
const source=fs.readFileSync('wasm/platform/index.js','utf8');
const block=source.slice(source.indexOf('// Initialize global variables and constants'),source.indexOf('var maxSupportedWidth'));
assert(block.includes('getModelCode'),'the model constants block is where this test expects it');
const load=code=>{const c={tizen:{application:{getAppInfo:()=>({})},systeminfo:{getCapability:()=>'10.0'}},
  webapis:{productinfo:{getModel:()=>'series',getRealModel:()=>'name',getModelCode:code,isUdPanelSupported:()=>true,is8KPanelSupported:()=>false}}};
 vm.createContext(c);vm.runInContext(block,c);return c;};
const broken=load(()=>{const e=new Error('WebAPIException');e.name='WebAPIException';throw e;});
assert.strictEqual(broken.modelGroup,'','a failing model code must not stop the app from loading');
assert.strictEqual(broken.modelName,'name');assert.strictEqual(broken.is4kPanel,true);
assert.strictEqual(load(()=>'15_HAWKP').modelGroup,'15_HAWKP','a TV that answers keeps its model code');
const loadIndexApp=require('./fixtures/index-app.cjs');
const productinfo=loadIndexApp().webapis.productinfo;
for (const [avinfo,expected] of [
  [undefined,null], [{},null], [{isHdrTvSupport(){throw Error('unavailable');}},null],
  [{isHdrTvSupport:()=>false},false], [{isHdrTvSupport:()=>true},true]
]) {
  const app=loadIndexApp({webapis:{productinfo,avinfo}});
  assert.strictEqual(app.isHdrCapable,expected);
  assert.strictEqual(app.onload,app.onWindowLoad,'startup must still be registered');
}
console.log('product_info_test: optional model and HDR information cannot block startup PASS');
