// 0.1.2 brings the WASM bitrate defaults (1440p 40/50, 4K 60/80 Mbps at 30/60 FPS). A saved bitrate that still equals the
// old WebRTC default of its resolution and frame rate moves to the new default, once; any other value is the user's own.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Preferences,defaults} from '../platform/webrtc/src/preferences.mjs';

const memory=(record)=>{let saved=record===undefined?null:JSON.stringify(record);return {getItem:()=>saved,setItem:(_,value)=>{saved=value;},read:()=>JSON.parse(saved)};};
const stored=(width,height,fps,bitrateKbps,extra={})=>({version:1,...extra,value:{...defaults,width,height,fps,bitrateKbps}});

test('a saved old default moves to the new default of its resolution and frame rate',()=>{
  for(const [w,h,fps,old,now] of [[2560,1440,30,30000,40000],[2560,1440,60,40000,50000],[3840,2160,30,40000,60000],[3840,2160,60,50000,80000]]){
    const storage=memory(stored(w,h,fps,old));
    assert.equal(new Preferences(storage).load().bitrateKbps,now,`${w}x${h}@${fps}`);
  }
});

test('values that were never an old default of their resolution are kept',()=>{
  for(const [w,h,fps,kbps] of [[2560,1440,60,45000],[3840,2160,60,60000],[1920,1080,60,30000],[1280,720,60,15000],[3840,2160,30,50000]])
    assert.equal(new Preferences(memory(stored(w,h,fps,kbps))).load().bitrateKbps,kbps,`${w}x${h}@${fps}`);
});

test('the move happens once: it is stored, and a value chosen later is never moved again',()=>{
  const storage=memory(stored(2560,1440,60,40000));
  const preferences=new Preferences(storage);
  assert.equal(preferences.load().bitrateKbps,50000);
  assert.equal(storage.read().value.bitrateKbps,50000,'the new value is stored');
  preferences.save({...preferences.load(),bitrateKbps:40000});
  assert.equal(new Preferences(storage).load().bitrateKbps,40000,'40 Mbps chosen by hand at 1440p60 stays');
});

test('new installs and unreadable storage get the defaults',()=>{
  assert.deepEqual(new Preferences(memory()).load(),{...defaults});
  const failing={getItem:()=>stored(2560,1440,60,40000)&&JSON.stringify(stored(2560,1440,60,40000)),setItem(){throw Error('quota');}};
  assert.equal(new Preferences(failing).load().bitrateKbps,50000,'a storage that cannot write still shows the new value');
});
