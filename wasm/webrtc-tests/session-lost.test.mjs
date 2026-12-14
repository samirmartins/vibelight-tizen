// A connection that drops while a game is streaming ends the stream and returns to the library, as WASM 4.0.7 does
// ("Connection terminated"); there is no automatic reconnection.
import test from 'node:test';
import assert from 'node:assert/strict';
import {SessionController} from '../platform/webrtc/src/session-controller.mjs';
import {defaults} from '../platform/webrtc/src/preferences.mjs';

const flush=async()=>{for(let i=0;i<8;i++)await Promise.resolve();};
class Clock {
  constructor(){this.time=0;this.id=0;this.tasks=new Map();}
  setTimeout(fn,delay){const id=++this.id;this.tasks.set(id,{fn,at:this.time+delay});return id;}
  clearTimeout(id){this.tasks.delete(id);}
  async advance(ms){const end=this.time+ms;while(true){const next=[...this.tasks].filter(([,v])=>v.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];
    if(!next)break;this.time=next[1].at;this.tasks.delete(next[0]);next[1].fn();await flush();}this.time=end;await flush();}
}
function fixture(){
  const clock=new Clock(),sent=[],states=[],errors=[],terminated=[];let listener;
  // The gateway still advertises session recovery: the client must not use it.
  const gateway={ready:true,capabilities:{sessionRecovery:'resume-v1'},gatewayStatus:{runningAppId:'7'},
    subscribe(fn){listener=fn;return ()=>{listener=null;};},start:async(app,settings)=>sent.push({type:'start',app,settings:{...settings}}),
    resume:async(app,settings)=>sent.push({type:'resume',app,settings:{...settings}}),
    endHostGame:async()=>sent.push({type:'stop-host-session'}),
    disconnectStream:async()=>sent.push({type:'stop'}),close(){this.ready=false;this.capabilities=null;listener?.({type:'connection-closed'});}};
  const media={prepared:[],closed:0,prepare(s){this.prepared.push({...s});},close(){this.closed++;},offer:async()=>{}};
  const input={starts:0,stops:0,prepared:[],prepare(s){this.prepared.push({...s});},start(){this.starts++;},stop(){this.stops++;},waitForNeutral(){this.neutral=true;}};
  const controller=new SessionController(gateway,media,input,state=>states.push(state),clock,{start(){},stop(){},rateX100:()=>5994});
  controller.onError=e=>errors.push(e);controller.onTerminated=()=>terminated.push(controller.state);
  const message=async value=>{listener?.(value);await flush();};
  const streaming=async(id=1)=>{await message({type:'session-status',state:'streaming',sessionId:id});media.onReady();await flush();};
  return {controller,clock,gateway,media,input,sent,states,errors,terminated,message,streaming};
}

test('a connection lost while streaming ends the stream once and never reconnects',async()=>{
  const f=fixture();await f.controller.start('7',{...defaults});await f.streaming();
  f.gateway.close();await flush();
  assert.equal(f.controller.state,'idle');
  assert.equal(f.terminated.length,1,'the screen is told once that the connection ended');
  assert.deepEqual(f.errors,[],'it is not a startup failure');
  assert.ok(!f.states.includes('reconnecting'),'there is no reconnecting state: '+f.states.join(','));
  assert.ok(f.input.stops>0&&f.media.closed>0,'input and media are released');
  await f.clock.advance(120000);
  assert.deepEqual(f.sent.map(m=>m.type),['start'],'nothing is resumed or launched again');
  assert.equal(f.clock.tasks.size,0);f.controller.dispose();
});

test('a media or host failure while streaming ends it the same way, and duplicates end it once',async()=>{
  const media=fixture();await media.controller.start('7',{...defaults});await media.streaming();
  media.media.onConnectionLost('Media connection failed');media.media.onConnectionLost('Media connection failed');await flush();
  assert.equal(media.terminated.length,1);assert.equal(media.controller.state,'idle');assert.deepEqual(media.errors,[]);
  const host=fixture();await host.controller.start('7',{...defaults});await host.streaming();
  await host.message({type:'session-status',state:'error',sessionId:1});
  assert.equal(host.terminated.length,1);assert.equal(host.controller.state,'idle');
  assert.ok(!host.sent.some(m=>m.type==='resume'));
});

test('a connection lost before the stream started is a startup failure, not a terminated stream',async()=>{
  const f=fixture();await f.controller.start('7',{...defaults});
  f.media.onConnectionLost('Media connection failed');await flush();
  assert.equal(f.controller.state,'idle');assert.equal(f.terminated.length,0);assert.deepEqual(f.errors,['Media connection failed']);
  assert.ok(!f.sent.some(m=>m.type==='resume'));f.controller.dispose();
});

test('ending the game on the PC, disconnecting and disposing never report a terminated stream',async()=>{
  const end=fixture();await end.controller.start('7',{...defaults});await end.streaming();
  await end.controller.endHostGame();end.gateway.close();await end.clock.advance(60000);
  assert.equal(end.terminated.length,0);assert.equal(end.sent.filter(m=>m.type==='stop-host-session').length,1);end.controller.dispose();
  const stop=fixture();await stop.controller.start('7',{...defaults});await stop.streaming();
  stop.controller.disconnect();await flush();assert.equal(stop.terminated.length,0);stop.controller.dispose();
  const gone=fixture();await gone.controller.start('7',{...defaults});await gone.streaming();
  gone.controller.dispose();assert.equal(gone.terminated.length,0);
});

test('synchronous UI disposal during Disconnect cannot leave a later timer closing the library connection',async()=>{
  const f=fixture();await f.controller.start('7',{...defaults});await f.streaming();
  f.controller.onState=state=>{if(state==='idle')f.controller.dispose();};
  f.controller.disconnect();await flush();assert.equal(f.controller.disposed,true);
  assert.equal(f.clock.tasks.size,0);assert.equal(f.gateway.ready,true);
  assert.equal(f.sent.filter(m=>m.type==='stop').length,1);
});

test('a socket closed while stopping releases the stop deadline immediately',async()=>{
  const f=fixture();await f.controller.start('7',{...defaults});await f.streaming();
  f.controller.disconnect();assert.equal(f.controller.state,'stopping');
  f.gateway.close();assert.equal(f.controller.state,'idle');assert.equal(f.clock.tasks.size,0);f.controller.dispose();
});

test('the gateway media facts are kept only when exactly well formed and are dropped with the session',async()=>{
  const f=fixture(),facts=[];
  f.controller.onMediaFacts=message=>facts.push(message);
  await f.controller.start('7',{...defaults});
  const good={version:1,type:'media-facts',playoutDelayNegotiated:true,networkPriority:'marked'};
  await f.message({type:'session-status',state:'streaming',sessionId:1});
  await f.message({...good,networkPriority:'maybe'});await f.message({...good,extra:1});await f.message({...good,type:'media-facts-2'});
  assert.equal(facts.length,0,'malformed messages never reach the record');assert.equal(f.controller.mediaFacts,null);
  await f.message(good);
  assert.deepEqual(facts,[good]);assert.deepEqual(f.controller.mediaFacts,good);
});

test('a startup the host refuses says why, using the host message',async()=>{
  const f=fixture();await f.controller.start('7',{...defaults});
  await f.message({type:'session-status',state:'error',sessionId:1,message:'Allow screen capture on the phone, then start again'});
  assert.equal(f.controller.state,'idle');assert.equal(f.terminated.length,0);
  assert.deepEqual(f.errors,['Allow screen capture on the phone, then start again']);f.controller.dispose();
  // A host that gives no reason still does not leave the owner guessing, and a normal idle stays silent.
  const mute=fixture();await mute.controller.start('7',{...defaults});
  await mute.message({type:'session-status',state:'error',sessionId:1});
  assert.deepEqual(mute.errors,['Could not start the stream']);mute.controller.dispose();
  const idle=fixture();await idle.controller.start('7',{...defaults});
  await idle.message({type:'session-status',state:'idle',sessionId:1});
  assert.deepEqual(idle.errors,[]);idle.controller.dispose();
});

test('the reasons a phone gives for not starting are shown in the three languages of the TV',async()=>{
  const {readFileSync}=await import('node:fs');
  const table=new Function(readFileSync(new URL('../platform/menu-translations.js',import.meta.url),'utf8')+';return MenuTranslations;')();
  for(const reason of ['Allow screen capture on the phone, then start again',"The phone's encoder does not offer H.264"]){
    const row=table.find(entry=>entry[0]===reason);
    assert.ok(row&&row[1]&&row[2],'no translation for: '+reason);
  }
});
