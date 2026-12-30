// Starting and ending a stream with a WebRTC host (platform/webrtc-session.js): the TV's own stream settings become the
// engine's request, the engine's SessionController runs the conversation with the real phone-side host, and everything is
// released at the end. The video itself needs a screen; its negotiation is checked with the TV's own verifier.
import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from '../fixtures/console-library.cjs';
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

function answerOffer(gateway){const media={prepare(){},close(){this.closed=true;},candidate:async()=>{},async offer(message){await gateway.send({version:1,type:'answer',sessionId:message.sessionId,sdp:'v=0\r\n'});media.onReady();}};return media;}

test('ten Android sessions return to an authenticated Library without manual refresh',{skip},async()=>{
  const host=await startHarness();
  try{
    const {context,rt,h,video}=await connected(host);
    const f=fixture(),library=f.c.ConsoleLibrary;
    let started,opening,streaming;
    const session=context.WebRtcSession.create({runtime:rt,video,storage:context.localStorage,mediaFactory:answerOffer,
      onState:state=>{streaming=state==='streaming';},
      onEnded(){f.c.isInGame=false;opening=library.open(h);}});
    h.play=id=>{
      f.suspend();
      started=session.start(h,h.appIdFor(id),UI);
      return started;
    };
    await library.open(h);
    for(let cycle=1;cycle<=10;cycle++){
      started=opening=null;
      f.node('libraryPlay').click();
      assert.equal((await started).status,'started');
      await until(()=>streaming,'streaming');
      session.stop();await until(()=>opening,'automatic return');await opening;
      if(cycle===5){
        h.gateway().close();
        const retry=[...f.timers].find(([,timer])=>timer.ms===4000);
        assert(retry,'detect the late disconnect');
        f.timers.delete(retry[0]);retry[1].fn();
        await until(()=>h.online&&/Phone connected · 2 apps/.test(f.node('libraryStatus').textContent),'automatic recovery');
      }
      assert(h.online&&h.gateway().ready,'authenticated after cycle '+cycle);
      assert.match(f.node('libraryStatus').textContent,/Phone connected · 2 apps/);
    }
    library.hide();assert.equal(await host.settle(0),0);
  }finally{await host.stop();}
});

test('a stream runs to "streaming", reports its states, and is released completely when stopped',{skip},async()=>{
  const host=await startHarness();
  try{
    const e=await connected(host),states=[];
    const session=e.context.WebRtcSession.create({runtime:e.rt,video:e.video,storage:e.context.localStorage,onState:s=>states.push(s),
      // The video negotiation needs a browser; here the engine's own media is replaced by one that answers like it.
      mediaFactory:answerOffer});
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

test('the live TV session attaches pointer input, uses the common overlay and records statistics only on request',async()=>{
  const {context}=loadTv({scripts:['platform/diagnostic-history.js',...SCRIPTS]});
  const base=context.VibeLightWebRtc,report=await import('../platform/webrtc/src/diagnostic-report.mjs');
  let attached=0, stopped=0, suppressed=[], sent=[], opens=0, closes=0, sampling=0, finished=0, ended=0,notices=[];
  const stats={style:{display:'none'},textContent:''},warning={style:{display:'none'},textContent:''};
  const doc={getElementById:id=>id==='performance-stats'?stats:id==='connection-warnings'?warning:null};
  const video=fakeVideo();
  context.StreamOverlay={open(){opens++;return true;},close(){closes++;},busy(){},failed(){}};
  class Input {
    constructor(mapping,navigator,frame,now,tuning,overlay){this.overlay=overlay;}
    attach(d,v){assert.equal(d,doc);assert.equal(v,video);attached++;}
    prepare(){}start(){}stop(){stopped++;this.overlay.terminate();}
    suppress(on){suppressed.push(on);}sendUser(message){sent.push(message);}
  }
  class Sampler {
    constructor(options){this.options=options;sampling++;}
    start(){} snapshot(){return {groups:{},live:{}};}
    stop(){finished++;return {groups:{},notes:[]};}
    engineFacts(){return null;}
  }
  let listener,hostClosed=0;
  const gateway={ready:true,subscribe(fn){listener=fn;return ()=>{};},start:async()=>{},disconnectStream:async()=>{},endHostGame:async()=>{}};
  const host={gateway:()=>gateway,close:()=>{hostClosed++;},_memCachedApplist:[],appIdFor:()=>null};
  const runtime={...base,GameplayInput:{GameplayInput:Input},DiagnosticReport:report,diagnosticId:()=> 'test-report',DiagnosticsSampler:{WebRtcDiagnosticsSampler:Sampler}};
  const session=context.WebRtcSession.create({runtime,video,storage:context.localStorage,document:doc,onEnded:()=>{ended++;},onNotice:message=>notices.push(message),
    mediaFactory:()=>({prepare(){},close(){},candidate:async()=>{},async offer(){this.onReady();}})});
  assert.equal((await session.start(host,'1',UI)).status,'started');
  listener({type:'session-status',state:'starting',sessionId:1,message:'Android Screen: H.264 requested'});
  listener({type:'session-status',state:'starting-webrtc',sessionId:1,message:'Android Screen: H.264 requested'});
  listener({type:'offer',sessionId:1,sdp:'fake'});listener({type:'session-status',state:'streaming',sessionId:1});
  await until(()=>video.hidden===false,'streaming');
  assert.deepEqual(notices,['Android Screen: H.264 requested']);
  assert.equal(attached,1);assert.equal(sampling,0,'stats off creates no sampler');
  assert.equal(session.pending(),false);
  listener({type:'connection-status',state:'poor'});
  assert.equal(warning.style.display,'block');assert.match(warning.textContent,/Poor network/);
  listener({type:'connection-status',state:'okay'});assert.equal(warning.style.display,'none');
  session.suppressInput(true);session.sendInput({type:'text',text:'a'});session.suppressInput(false);
  assert.deepEqual(suppressed,[true,false]);assert.deepEqual(sent,[{type:'text',text:'a'}]);
  assert.equal(session.toggleStats(),true);assert.equal(session.statsVisible(),true);assert.equal(sampling,1);
  assert.match(stats.textContent,/Transmission/);assert.equal(stats.style.display,'block');
  session.toggleStats();assert.equal(session.statsVisible(),false);assert.equal(session.statsRecording(),true);
  session.toggleStats();assert.equal(sampling,1);
  session.stop();
  await Promise.resolve();
  assert.equal(session.active(),true,'the transport stays open until stop acknowledgement');
  listener({type:'session-status',state:'idle',sessionId:1});
  await until(()=>!session.active(),'acknowledged stop');
  assert.equal(finished,1);assert.equal(ended,1);assert.equal(hostClosed,1);assert.ok(stopped);assert.ok(closes);
  const history=context.DiagnosticHistory.create(context.localStorage).list();
  assert.equal(history.ok,true);assert.equal(history.records.length,1);assert.equal(history.records[0].config.variant,'WebRTC');
  assert.equal((await session.start(host,'1',{...UI,disableWarnings:true})).status,'started');
  listener({type:'offer',sessionId:2,sdp:'fake'});listener({type:'session-status',state:'streaming',sessionId:2});
  await until(()=>video.hidden===false,'streaming without warnings');
  listener({type:'connection-status',state:'poor'});assert.equal(warning.style.display,'none');
  session.suspend();
});

test('Android capabilities reject out-of-profile quality settings and disclose the explicit compatible route',()=>{
  const {context}=loadTv({scripts:SCRIPTS}),S=context.WebRtcSession,defaults=context.VibeLightWebRtc.Preferences.defaults;
  const caps={videoModes:[{width:1920,height:1080,fps:60,codecs:['h264']}],codecs:['h264'],hdr:false,audioChannels:[2],
    bitrateRangeKbps:{min:500,max:40000},fullRange:false,optimizeGames:false,playHostAudio:false};
  const current={...UI,rumble:true,fullRange:true,optimizeGames:true,playHostAudio:true};
  const plan=S.androidPlan(current,caps,defaults);
  assert.equal(plan.problem,null);assert.equal(plan.values.codec,'H264');assert.equal(plan.values.bitrate,20);
  assert.equal(plan.values.fullRange,false);assert.equal(plan.values.optimizeGames,false);assert.equal(plan.values.playHostAudio,false);
  assert.equal(plan.values.rumble,true);assert.equal(current.codec,'HEVC');assert.equal(current.fullRange,true);
  assert.match(plan.notice,/H\.264/);assert.match(plan.notice,/full range/i);assert.match(plan.notice,/host audio/i);
  assert.match(S.androidPlan({...current,bitrate:41},caps,defaults).problem,/40 Mbps/);
  assert.match(S.androidPlan({...current,resolution:'3840:2160'},caps,defaults).problem,/resolution/i);
  assert.match(S.androidPlan({...current,audio:'51Surround'},caps,defaults).problem,/stereo/i);
  assert.match(S.androidPlan({...current,hdr:true},caps,defaults).problem,/HDR/);
  assert.match(S.androidPlan({...current,codec:'AV1'},caps,defaults).problem,/codec/i);
});

test('only a capable Android host receives the capture bounds flag',()=>{
  const {context}=loadTv({scripts:SCRIPTS}),rt=context.VibeLightWebRtc;
  for(const [kind,cap,expected] of [['pc',true,undefined],['android',undefined,undefined],['android',true,true]]){
    const settings=context.WebRtcSession.settingsFrom(UI,rt.Preferences.defaults,kind,{captureBounds:cap});
    assert.equal(rt.Preferences.streamRequest('7',settings).video.captureBounds,expected);
  }
});

test('one-session Android proposals must satisfy both endpoints without editing the profile',()=>{
  const {context}=loadTv({scripts:SCRIPTS}),S=context.WebRtcSession,prefs=context.VibeLightWebRtc.Preferences;
  const current=Object.freeze({...UI,frameRate:'120',audio:'51Surround',hdr:true,bitrate:80});
  const caps={videoModes:[{width:1920,height:1080,fps:30},{width:1920,height:1080,fps:60}],codecs:['h264'],
    hdr:false,audioChannels:[2],bitrateRangeKbps:{min:1000,max:40000}};
  const result=S.androidAlternative(current,caps,prefs);
  assert.equal(result.frameRate,'60');assert.equal(result.codec,'H264');assert.equal(result.bitrate,40);
  assert.equal(result.audio,'Stereo');assert.equal(result.hdr,false);
  assert.equal(S.problemWith(result,prefs),null);
  assert.equal(S.androidPlan(result,caps,prefs.defaults).problem,null);
  assert.equal(S.androidAlternative(current,{...caps,videoModes:[]},prefs),null);
  assert.equal(S.androidAlternative(current,{...caps,codecs:['other']},prefs),null);
});
