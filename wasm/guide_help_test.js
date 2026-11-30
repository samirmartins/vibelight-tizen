'use strict';
const assert=require('assert'),fs=require('fs'),vm=require('vm'),loadIndexApp=require('./fixtures/index-app.cjs');
const url='https://samirmartins.github.io/vibelight-tizen/';
const html=fs.readFileSync('wasm/index.html','utf8');
assert(html.includes('id="guideHelpDialog"'),'dedicated guide dialog is bundled');
assert(html.includes(url),'a readable destination accompanies the QR');
const svg=fs.readFileSync('wasm/static/res/guide-qr.svg','utf8');
assert(svg.includes('<title>'+url+'</title>'));
assert(!/<script|<image|href=|onload=|https?:/i.test(svg.replace(url,'').replace('http://www.w3.org/2000/svg','')),'QR is self-contained geometry');
const source=fs.readFileSync('wasm/platform/guide-help.js','utf8');
assert(!/fetch\(|XMLHttpRequest|setTimeout|setInterval|localStorage|navigator\./.test(source),'guide has no network, storage or polling');
const calls=[],nodes={guideHelpControls:{},guideHelpClose:{}};
const c={isInGame:false,isDialogOpen:false,document:{hidden:false,getElementById:id=>nodes[id]},
 openUtilityDialog(...args){calls.push(['open',...args]);c.isDialogOpen=true;},
 closeUtilityDialog(id){calls.push(['close',id]);c.isDialogOpen=false;},
 navigationGuideDialog(back){calls.push(['controls']);c.returnFromControls=back;}};
vm.runInNewContext(source,c);
c.GuideHelp.open();assert.equal(calls[0][1],'guideHelpDialog');
assert.deepStrictEqual(Array.from(calls[0][2]),['guideHelpClose','guideHelpControls'],'Back receives initial focus');
assert.equal(calls[0][4],'navigationGuideBtn');
c.GuideHelp.open();assert.equal(calls.length,1,'repeated activation does not stack dialogs');
nodes.guideHelpControls.onclick();assert.deepStrictEqual(calls.slice(1),[['close','guideHelpDialog'],['controls']]);
c.returnFromControls();assert.equal(calls.at(-1)[0],'open','controls return to the guide');
nodes.guideHelpClose.onclick();assert.equal(c.isDialogOpen,false);
for(const blocked of ['isInGame','isDialogOpen','hidden']){
 const count=calls.length;if(blocked==='hidden')c.document.hidden=true;else c[blocked]=true;
 c.GuideHelp.open();assert.equal(calls.length,count,blocked+' blocks an unrelated dialog');
 if(blocked==='hidden')c.document.hidden=false;else c[blocked]=false;
}
// The real index.js wires the Guide button to the dialog, and the legacy controls dialog still calls its close owner.
{
  const handlers={},chain=loadIndexApp.chain();
  const jq=selector=>{const q=new Proxy(function(){},{get:(t,name)=>name==='on'?(event,fn)=>{handlers[selector+' '+event]=fn;return q;}:name==='then'||typeof name==='symbol'?undefined:chain,apply:()=>q});return q;};
  const node=()=>({style:{},showModal(){},close(){}});
  const app=loadIndexApp({$:jq,document:{getElementById:()=>chain,querySelector:node},Navigation:{push(){},pop(){},switch(){}},Views:{NavigationGuideDialog:{}},
   GuideHelp:{open(){}},SessionDiagnostics:chain,DiagnosticView:chain,MenuI18n:chain,ControllerMappingMenu:chain,componentHandler:chain,Controller:chain,LibraryNavigation:chain,WakeHost:chain,loadHTTPCerts(){},
   changeUiModeForWasmLoad(){},moduleDidLoad(){},initIpAddressFields(){},filterUnsupportedResolutions(){},localStorage:{}});
  app.attachListeners();
  assert.strictEqual(handlers['#navigationGuideBtn click'],app.GuideHelp.open,'the Guide button opens the guide dialog');
  let closed=0;
  app.navigationGuideDialog(()=>closed++);
  handlers['#closeNavGuide click']();
  assert.strictEqual(closed,1,'legacy controls preserve their close owner and optional guide return');
  app.navigationGuideDialog();handlers['#closeNavGuide click']();assert.strictEqual(closed,1,'the return is optional');
}
console.log('guide_help_test: bundled destination, no network/polling, one dialog, safe controls handoff and lifecycle guards PASS');
