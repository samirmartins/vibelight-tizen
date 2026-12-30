'use strict';
// Add PC dialog: Down on Continue/Cancel stays put. In the numeric IP-field mode it used to jump
// to the second octet field (index 1 is only Continue in the text mode).
const assert = require('assert');
const {load} = require('./fixtures/navigation-fixture.cjs');

function dialog(fieldMode) {
  const f = load();
  f.el('ipAddressFieldModeSwitch').checked = fieldMode;
  const view = f.views.AddHostDialog;
  const at = id => { view.view.index = view.view.func().indexOf(id); assert(view.view.index >= 0, id); };
  return {f, view, at, current: () => view.view.current()};
}

// Field mode: Down on a button does nothing; Down on a field still lowers its value.
for (const button of ['continueAddHost', 'cancelAddHost']) {
  const d = dialog(true); d.at(button); d.f.log.length = 0;
  d.view.down();
  assert.strictEqual(d.current(), button, 'field mode: Down on ' + button + ' stays');
  assert.deepStrictEqual(d.f.log, [], 'no focus change');
}
{
  const d = dialog(true); d.at('ipAddressField2'); d.f.el('ipAddressField2').value = '10';
  d.view.down();
  assert.strictEqual(d.f.el('ipAddressField2').value, 9, 'Down on a field lowers it');
  assert.strictEqual(d.current(), 'ipAddressField2');
  d.view.up();
  assert.strictEqual(d.f.el('ipAddressField2').value, 10, 'Up raises it');
}
// Field mode: Up on a button still goes to the first field.
{
  const d = dialog(true); d.at('continueAddHost');
  d.view.up();
  assert.strictEqual(d.current(), 'ipAddressField1');
}
// Text mode: Down from the address box reaches Continue; Down on a button stays; Up goes back to the box.
{
  const d = dialog(false); d.at('ipAddressTextInput');
  d.view.down();
  assert.strictEqual(d.current(), 'continueAddHost');
  d.view.down();
  assert.strictEqual(d.current(), 'continueAddHost', 'text mode: Down on Continue stays');
  d.at('cancelAddHost'); d.view.down();
  assert.strictEqual(d.current(), 'cancelAddHost', 'text mode: Down on Cancel stays');
  d.view.up();
  assert.strictEqual(d.current(), 'ipAddressTextInput');
}
console.log('navigation_addhost_test: Down on Add PC buttons stays put in both address modes PASS');

{
  const d = dialog(true);
  d.at('ipAddressField1');
  for (let i = 1; i <= 4; i++) {
    const field = d.f.el('ipAddressField' + i);
    field.value = '42';
    field.click = () => assert.fail('OK must not open a native selector');
    d.view.accept();
    assert.strictEqual(field.value, '42');
    assert.strictEqual(d.current(), i === 4 ? 'continueAddHost' : 'ipAddressField' + (i + 1));
  }
}

// Exercise the actual remote handler across consecutive modal visits.
{
  const f = load({tvKey:{KEY_ENTER:13, KEY_UP:38, KEY_RIGHT:39}});
  require('vm').runInContext(require('fs').readFileSync(__dirname+'/platform/remote_controller.js','utf8'),f.c);
  const nav=f.c.Navigation, remote=(keyCode,repeat=false)=>{
    let blocked=false;
    f.c.remoteControllerHandler({keyCode,repeat,cancelable:true,preventDefault(){blocked=true;}});
    assert(blocked);
  };
  f.el('ipAddressFieldModeSwitch').checked=true;
  for(let i=1;i<=4;i++) Object.assign(f.el('ipAddressField'+i),{tagName:'SELECT',value:'11'});
  nav.start(); nav.push({enter(){},leave(){}}); nav.push(f.views.AddHostDialog);
  f.el('ipAddressField1').focus(); remote(38);
  assert.equal(f.el('ipAddressField1').value,12);
  remote(49); remote(50); remote(53);
  assert.equal(f.el('ipAddressField1').value,125);
  remote(39); remote(98); remote(101); remote(102);
  assert.equal(f.el('ipAddressField2').value,25, 'reject overflow');
  nav.left();
  for(let i=1;i<=4;i++) remote(13);
  remote(13,true);
  assert(!f.log.includes('click:continueAddHost'));
  f.views.AddHostDialog.enter(true);
  assert(!f.el('continueAddHost').classList.contains('hovered'), 'clear the previous button on retry');
  assert(f.el('ipAddressField1').classList.contains('hovered'));
  const css=require('fs').readFileSync(__dirname+'/static/css/style.css','utf8');
  assert.match(css,/\.ip-address-select-field\.hovered\s*~\s*#octetHelp\s*\{\s*display: block/, 'show hints with delegated focus');
  nav.pop(); nav.push(f.views.AddHostDialog);
  assert.equal(nav.current().view.current(),'ipAddressField1');
  nav.pop();
  let buttons=['dualPairContinue','dualPairCancel'];
  f.c.document.querySelectorAll=()=>buttons.map(f.el);
  nav.push(f.views.DualPairingDialog); remote(39); remote(13);
  assert.equal(f.log.at(-1),'click:dualPairCancel');
  nav.pop(); nav.push(f.views.DualPairingDialog);
  f.el('dualPairContinue').focus(); remote(13);
  assert.equal(f.log.at(-1),'click:dualPairContinue');
}

{
  const f = load({});
  const dialog = f.views.PairingDialog;
  dialog.enter(true);
  for (const direction of ['left', 'right', 'up', 'down']) {
    dialog[direction]();
    assert.equal(dialog.view.current(), 'cancelPairing', direction + ' stays on Cancel');
  }
  dialog.back();
  assert.equal(f.log.at(-1), 'click:cancelPairing');
  const html = require('fs').readFileSync('wasm/index.html', 'utf8');
  const pin = html.match(/<dialog id="pairingDialog"[\s\S]*?<\/dialog>/)[0];
  assert.match(pin, /id="pairingDialogText"/);
  assert.equal(pin.match(/<button\b/g).length, 1);
  assert.match(pin, /<button[^>]*id="cancelPairing"/);
  assert.doesNotMatch(pin, /GeForce Experience|GameStream/);
  assert.match(require('fs').readFileSync('wasm/static/css/webrtc-ui.css','utf8'), /\.pairing-fingerprint .*repeat\(4,/);
}
