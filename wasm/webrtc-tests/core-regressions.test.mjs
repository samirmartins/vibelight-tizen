import test from 'node:test';
import assert from 'node:assert/strict';
import {SessionController} from '../platform/webrtc/src/session-controller.mjs';
import {Preferences,defaults,streamRequest} from '../platform/webrtc/src/preferences.mjs';

function fixture() {
  const tasks=new Map(),listeners=new Set(),errors=[],requests=[];let next=0;
  const clock={setTimeout(fn,delay){const id=++next;tasks.set(id,{fn,delay});return id;},clearTimeout(id){tasks.delete(id);}};
  const gateway={ready:true,subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn);},
    async start(appId,settings){requests.push({type:'start',appId,settings});},
    async disconnectStream(){requests.push({type:'stop'});},close(){this.ready=false;requests.push({type:'close'});}};
  const media={prepare(settings){this.settings=settings;},async offer(){},async candidate(){},close(){this.closes=(this.closes??0)+1;}};
  const input={prepare(){},start(){this.starts=(this.starts??0)+1;},stop(){this.stops=(this.stops??0)+1;}};
  const controller=new SessionController(gateway,media,input,()=>{},clock);controller.onError=e=>errors.push(e);
  return {controller,gateway,media,input,clock,tasks,listeners,errors,requests,
    async message(message){await controller.handle(message,controller.generation);}};
}
const offer={version:1,type:'offer',sessionId:1,sdp:'fixture'};
const running={version:1,type:'session-status',state:'streaming',sessionId:1};
test('host streaming cannot release input or finish startup before media playback',async()=>{
  const f=fixture();await f.controller.start('7',defaults);await f.message(offer);await f.message(running);
  assert.notEqual(f.controller.state,'streaming');assert.equal(f.input.starts??0,0);assert.equal(f.tasks.size,1);
  f.media.onReady();assert.equal(f.controller.state,'streaming');assert.equal(f.input.starts,1);assert.equal(f.tasks.size,0);
  f.controller.dispose();
});
test('playback before host streaming still waits for both conditions exactly once',async()=>{
  const f=fixture();await f.controller.start('7',defaults);await f.message(offer);f.media.onReady();
  assert.notEqual(f.controller.state,'streaming');assert.equal(f.input.starts??0,0);await f.message(running);await f.message(running);f.media.onReady();
  assert.equal(f.controller.state,'streaming');assert.equal(f.input.starts,1);assert.equal(f.tasks.size,0);f.controller.dispose();
});
test('cancel during playback wait cannot later activate the controls',async()=>{
  const f=fixture();await f.controller.start('7',defaults);await f.message(offer);await f.message(running);f.controller.disconnect();f.media.onReady();
  assert.notEqual(f.controller.state,'streaming');assert.equal(f.input.starts??0,0);
  await f.message({type:'session-status',state:'idle',sessionId:1});assert.equal(f.controller.state,'idle');assert.equal(f.tasks.size,0);f.controller.dispose();
});
test('dispose releases timers/listeners and cannot close a future gateway connection',async()=>{
  const f=fixture();await f.controller.start('7',defaults);f.controller.dispose();f.controller.dispose();
  assert.equal(f.tasks.size,0);assert.equal(f.listeners.size,0);assert.equal(f.controller.state,'idle');
  f.media.onReady();f.media.onFailure('late media error');f.input.onFailure('late input error');
  assert.equal(f.errors.length,0);assert.equal(f.input.starts??0,0);assert.equal(f.requests.filter(r=>r.type==='stop').length,1);
  await assert.rejects(f.controller.start('7',defaults));assert.equal(f.requests.filter(r=>r.type==='start').length,1);
});
test('configuration with an unsupported option fails before timers, media or launch',async()=>{
  const f=fixture();await assert.rejects(f.controller.start('7',{...defaults,framePacing:true}));
  assert.equal(f.requests.length,0);assert.equal(f.tasks.size,0);assert.equal(f.media.settings,undefined);f.controller.dispose();
});
test('legacy unsupported values are preserved for migration instead of starting with defaults',()=>{
  const record={version:1,value:{...defaults,width:2560,height:1440,framePacing:true}};
  const store=new Preferences({getItem:()=>JSON.stringify(record),setItem(){assert.fail('read cannot rewrite storage');}});
  const loaded=store.load();assert.equal(loaded.width,2560);assert.equal(loaded.framePacing,true);
  assert.throws(()=>streamRequest('7',loaded));assert.throws(()=>store.save(loaded));
});
test('unknown root choices are never silently discarded from the stream request',()=>{
  for(const key of ['framePacing','audioJitterMs','unknownOption'])assert.throws(()=>streamRequest('7',{...defaults,[key]:true}));
  const request=streamRequest('7',{...defaults,width:2560,height:1440,codec:'hevc',bitrateKbps:150000,audioChannels:8});
  assert.equal(request.video.width,2560);assert.equal(request.video.bitrateKbps,150000);assert.equal(request.audio.channels,8);
});
