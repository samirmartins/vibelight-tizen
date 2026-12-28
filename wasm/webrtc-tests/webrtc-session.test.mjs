// Starting and ending a stream with a WebRTC host (platform/webrtc-session.js): the TV's own stream settings become the
// engine's request, the engine's SessionController runs the conversation with the real phone-side host, and everything is
// released at the end. The video itself needs a screen; its negotiation is checked with the TV's own verifier.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadTv,MemoryStorage} from './helpers/tv-env.mjs';
import {harnessAvailable,startHarness} from './helpers/harness.mjs';

const skip=!harnessAvailable&&'needs the android-host/core harness';
const SCRIPTS=['platform/dual-host-store.js','platform/webrtc-pairing.js','platform/webrtc-host.js','platform/webrtc-session.js'];
const until=async(check,what,ms=8000)=>{const end=Date.now()+ms;while(Date.now()<end){if(check())return;await new Promise(r=>setTimeout(r,10));}assert.fail('timed out waiting for '+what);};
const UI={resolution:'1920:1080',frameRate:'60',bitrate:20,codec:'HEVC',hdr:false,audio:'Stereo'};

function fakeVideo(){return {hidden:true,srcObject:null,paused:false,pause(){this.paused=true;},play(){return Promise.resolve();}};}

test('the TV\'s stream settings become the engine\'s request, and what the engine cannot send is refused before any network',()=>{
  const {context}=loadTv({scripts:SCRIPTS}),S=context.WebRtcSession,rt=context.VibeLightWebRtc;
  const s=S.settingsFrom(UI,rt.Preferences.defaults);
  assert.deepEqual({w:s.width,h:s.height,f:s.fps,c:s.codec,b:s.bitrateKbps,h2:s.hdr,a:s.audioChannels},{w:1920,h:1080,f:60,c:'hevc',b:20000,h2:false,a:2});
  assert.equal(rt.Preferences.streamRequest('1',s).type,'start-session');
  const surround=S.settingsFrom({...UI,audio:'51Surround',frameRate:'30',resolution:'1280:720',codec:'AV1',bitrate:7.5,hdr:true},rt.Preferences.defaults);
  assert.deepEqual({w:surround.width,f:surround.fps,c:surround.codec,b:surround.bitrateKbps,hdr:surround.hdr,a:surround.audioChannels},{w:1280,f:30,c:'av1',b:7500,hdr:true,a:6});
  assert.throws(()=>rt.Preferences.streamRequest('1',S.settingsFrom({...UI,frameRate:'120'},rt.Preferences.defaults)),/Invalid stream request/);
  assert.equal(S.problemWith({...UI,frameRate:'120'},rt.Preferences),'frame rate','the owner is told which setting is the problem');
  assert.equal(S.problemWith({...UI,resolution:'1000:700'},rt.Preferences),'resolution');
  assert.equal(S.problemWith(UI,rt.Preferences),null);
  const changed=S.settingsFrom({...UI,rumble:false,mouseByStart:true,fullRange:true,playHostAudio:true,optimizeGames:false,disableWarnings:true},rt.Preferences.defaults);
  for(const [key,value] of Object.entries({rumble:false,mouseByStart:true,fullRange:true,playHostAudio:true,optimizeGames:false,disableWarnings:true}))assert.equal(changed[key],value,key);
});

test('the WebRTC session uses a snapshot of the common controller profiles without modifying either store',()=>{
  const storage=new MemoryStorage();
  const {context}=loadTv({scripts:['platform/controller-mapping.js','platform/controller-tuning.js',...SCRIPTS],storage});
  const map=context.ControllerMapping.get();
  context.ControllerMapping.assign(map,'xbox',0,1);
  assert.equal(context.ControllerMapping.save(map),true);
  const tune=context.ControllerTuning.get();
  tune.profiles.xbox.enabled=true;tune.profiles.xbox.deadzone=0.2;
  assert.equal(context.ControllerTuning.save(tune),true);
  const rt=context.VibeLightWebRtc;
  const adapted=context.WebRtcSession.controllerStorage(storage);
  const engine=new rt.ControllerMapping.ControllerMapping(adapted,()=>false);
  const input=new rt.GameplayInput.GameplayInput(engine);
  input.prepare({...rt.Preferences.defaults,rumble:false});
  assert.equal(input.map.xbox[0],1);assert.equal(input.tuningProfiles.xbox.deadzoneX1000,200);
  assert.equal(storage.getItem('vibelight.webrtc.controller-mapping.v2'),null);
  assert.equal(storage.getItem('vibelight.webrtc.controller-tuning.v2'),null);
  input.stop();
});

async function connected(host){
  await host.send('open-pairing');await host.send('auto approve');
  const {context}=loadTv({scripts:SCRIPTS,storage:new MemoryStorage()});
  const rt=context.VibeLightWebRtc,trust=new rt.TrustStore.TrustStore(context.localStorage);
  const flow=context.WebRtcPairing.create({runtime:rt,store:context.DualHostStore,trust,ui:{probing(){},compare(i,go){go();},connecting(){},code(){},paired(){},failed(){},close(){}},canPair:()=>true});
  assert.equal((await flow.pair({address:'127.0.0.1',port:host.port})).status,'paired');
  const entry=context.DualHostStore.list()[0],h=context.WebRtcHost.create({runtime:rt,trust,store:context.DualHostStore,storage:context.localStorage,entry});
  await h.connect();await h.getAppListWithCacheFlush();
  return {context,rt,h,video:fakeVideo()};
}

test('a stream runs to "streaming", reports its states, and is released completely when stopped',{skip},async()=>{
  const host=await startHarness();
  try{
    const e=await connected(host),states=[];
    const session=e.context.WebRtcSession.create({runtime:e.rt,video:e.video,storage:e.context.localStorage,onState:s=>states.push(s),
      // The video negotiation needs a browser; here the engine's own media is replaced by one that answers like it.
      mediaFactory:(gateway,input)=>{const media={prepare(){},close(){this.closed=true;},candidate:async()=>{},async offer(message){await gateway.send({version:1,type:'answer',sessionId:message.sessionId,sdp:'v=0\r\n'});media.onReady();}};return media;}});
    const started=await session.start(e.h,'1',UI);
    assert.equal(started.status,'started',JSON.stringify(started));
    await until(()=>states.includes('streaming'),'streaming');
    assert.equal(session.active(),true);assert.match(await host.waitFor('START 1:h264:1920x1080@60'),/START 1:h264:1920x1080@60/);
    session.stop();await until(()=>!session.active(),'the end of the session');
    assert.ok(states.includes('idle'));assert.equal(e.video.hidden,true);assert.equal(e.video.srcObject,null);
    assert.equal(await host.settle(0),0,'no socket left open on the host');
  }finally{await host.stop();}
});

test('settings the engine cannot send never reach the network and are named to the owner',{skip},async()=>{
  const host=await startHarness();
  try{
    const e=await connected(host),errors=[];
    const session=e.context.WebRtcSession.create({runtime:e.rt,video:e.video,storage:e.context.localStorage,onState(){},onError:m=>errors.push(m)});
    const result=await session.start(e.h,'1',{...UI,frameRate:'120'});
    assert.equal(result.status,'failed');assert.equal(result.problem,'frame rate');assert.equal(session.active(),false);
    assert.equal(host.events.filter(x=>x.startsWith('START')).length,0);
  }finally{await host.stop();}
});

test('a host that cannot serve the request reports it, and the TV ends the attempt cleanly',{skip},async()=>{
  const host=await startHarness();
  try{
    const e=await connected(host),errors=[],states=[];
    const session=e.context.WebRtcSession.create({runtime:e.rt,video:e.video,storage:e.context.localStorage,onState:s=>states.push(s),onError:m=>errors.push(m),
      mediaFactory:()=>({prepare(){},close(){},candidate:async()=>{},offer:async()=>{}})});
    // 4K is not something the phone-side host offers (the settings are valid for the engine, refused by the host).
    await session.start(e.h,'1',{...UI,resolution:'3840:2160',bitrate:80});
    await until(()=>errors.length>0,'the host\'s refusal');
    assert.match(errors[0],/resolution/i);await until(()=>!session.active(),'the end of the attempt');
    assert.equal(e.video.hidden,true);
  }finally{await host.stop();}
});

test('losing the connection while streaming ends the session once and releases the video',{skip},async()=>{
  const host=await startHarness();
  try{
    const e=await connected(host),states=[],ended=[];
    const session=e.context.WebRtcSession.create({runtime:e.rt,video:e.video,storage:e.context.localStorage,onState:s=>states.push(s),onEnded:r=>ended.push(r),
      mediaFactory:(gateway)=>({prepare(){},close(){},candidate:async()=>{},async offer(message){await gateway.send({version:1,type:'answer',sessionId:message.sessionId,sdp:'v=0\r\n'});this.onReady();}})});
    await session.start(e.h,'1',UI);await until(()=>states.includes('streaming'),'streaming');
    await host.stop();
    await until(()=>ended.length>0,'the end');assert.equal(ended.length,1);assert.equal(session.active(),false);assert.equal(e.video.hidden,true);
  }finally{await host.stop();}
});

test('only one stream at a time',{skip},async()=>{
  const host=await startHarness();
  try{
    const e=await connected(host);
    const session=e.context.WebRtcSession.create({runtime:e.rt,video:e.video,storage:e.context.localStorage,onState(){},
      mediaFactory:()=>({prepare(){},close(){},candidate:async()=>{},offer:async()=>{}})});
    assert.equal((await session.start(e.h,'1',UI)).status,'started');
    assert.equal((await session.start(e.h,'com.game',UI)).status,'busy');
    session.stop();
  }finally{await host.stop();}
});
