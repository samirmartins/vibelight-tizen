'use strict';
// Exercise the common, real in-stream overlay through its external transport.
const assert = require('assert');
const {fixture} = require('./fixtures/stream-overlay.cjs');
const f = fixture(), messages=[], masks=[];
let stats=false, disconnects=0, ends=0;
f.c.Module.sendKeyboardEvent=()=>{throw Error('WebRTC must not use WASM keyboard input');};
f.c.WebRtcBridge={
  streamActive:()=>true, streamPending:()=>false, streamEnding:()=>false,
  suppressStreamInput:on=>masks.push(on), streamStatsVisible:()=>stats,
  streamStatsRecording:()=>stats, toggleStreamStats:()=>{stats=!stats;},
  sendStreamInput:message=>messages.push(message),
  stopWebRtcStream:()=>{disconnects++;return true;},
  endWebRtcHostGame:()=>{ends++;return true;}
};
const node=id=>f.document.getElementById(id);
const tap=state=>{f.press(state);f.release();};
function open(){f.setPad({});assert.equal(f.c.StreamOverlay.open(),true);f.step();}
function select(index){f.c.FocusManager.select(index);tap({0:true});}
open();
assert.deepEqual(masks,[true]);assert.deepEqual(f.calls.suppressed,[]);
node('streamOverlay-stats').onclick();assert.equal(stats,true);assert.equal(f.calls.toggleStats,0);
node('streamOverlay-shortcuts').onclick();
node('streamOverlayShortcut-alt-tab').onclick(); // Alt+Tab, return to gameplay, then release both keys
const hold=[...f.timers.values()].find(t=>t.ms===40);assert.ok(hold);hold.handler();
assert.deepEqual(messages.map(({type,key,pressed,modifiers})=>[type,key,pressed,modifiers]),[
  ['keyboard',18,true,4],['keyboard',9,true,4],['keyboard',9,false,4],['keyboard',18,false,0]
]);
assert.equal(f.c.StreamOverlay.isOpen(),false);
f.step();
assert.deepEqual(masks,[true,false]);
open();select(4);
node('streamOverlayTextInput').value='Test é';
select(1);
assert.equal(messages.at(-1).type,'text');assert.equal(messages.at(-1).text,'Test é');
open();select(6);select(0);
assert.equal(ends,1);assert.equal(f.calls.quit,0);
f.c.StreamOverlay.close(true);
open();
f.c.tvKey={KEY_REMOTE_ENTER:65376,KEY_RETURN:10009};
f.c.FocusManager.select(5);assert.equal(f.c.StreamOverlay.handleKey({keyCode:65376}),true,'Samsung remote-enter alias is handled by the external overlay');assert.equal(disconnects,1);assert.equal(f.calls.stop,0);
f.c.StreamOverlay.close(true);
assert.deepEqual(f.calls.suppressed,[]);
console.log('webrtc_stream_overlay_test: native-free WebRTC mask, statistics, shortcuts, text and session actions PASS');

const phone = fixture();
phone.c.WebRtcBridge = {...f.c.WebRtcBridge, androidSession:()=>true};
phone.setPad({});
assert(phone.c.StreamOverlay.open());
assert.deepEqual(phone.document.getElementById('streamOverlayActions').children.map(node=>node.attrs['data-action']),['resume','volume','stats','disconnect']);
