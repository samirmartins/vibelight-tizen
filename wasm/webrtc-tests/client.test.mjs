import test from 'node:test';
import assert from 'node:assert/strict';
import {Preferences,defaults,streamRequest} from '../platform/webrtc/src/preferences.mjs';
import {NetworkWorker} from '../platform/webrtc/src/network-worker.mjs';
import {GatewayClient,PC_CHECK_REACH_MS} from '../platform/webrtc/src/gateway-client.mjs';
import {WebRtcMedia} from '../platform/webrtc/src/webrtc-media.mjs';
import {applyLowLatencyPlayout,VIDEO_PLAYOUT_FLOOR_MS} from '../platform/webrtc/src/webrtc-media.mjs';
import {SessionController} from '../platform/webrtc/src/session-controller.mjs';
import {WakeService} from '../platform/webrtc/src/wake-service.mjs';

class Clock {
  constructor(){this.tasks=new Map();this.next=1;}
  setTimeout(fn){const id=this.next++;this.tasks.set(id,fn);return id;}
  clearTimeout(id){this.tasks.delete(id);}
  fire(){const pending=[...this.tasks.values()];this.tasks.clear();for(const task of pending)task();}
}
class Network {
  constructor(){this.calls=[];this.onEvent=()=>{};this.fail=null;}
  request(type,payload){this.calls.push({type,payload});return this.fail?Promise.reject(this.fail):Promise.resolve({});}
  close(){this.closed=true;}
  emit(message){this.onEvent({type:'message',text:JSON.stringify({version:1,...message})});}
}
const fixture={host:'gateway.test',fingerprint:'b'.repeat(64),token:'a'.repeat(64)};
const flush=()=>new Promise(resolve=>setImmediate(resolve));
async function connected(){
  const network=new Network(),clock=new Clock(),client=new GatewayClient(network,clock);
  const pending=client.connect(fixture);
  await flush();
  network.emit({type:'authentication-required'});network.emit({type:'gateway-status'});
  network.emit({type:'capabilities'});network.emit({type:'session-status',state:'idle'});
  await pending;return {network,clock,client};
}

test('defaults are isolated and preserve the agreed settings',()=>{
  const keys=[],store={getItem:key=>{keys.push(key);return null;}};
  assert.deepEqual(new Preferences(store).load(),defaults);
  assert.equal(defaults.width,1920);assert.equal(defaults.codec,'hevc');assert.equal(defaults.bitrateKbps,30000);
  assert.equal(defaults.rumble,true);assert.equal(defaults.mouseByStart,false);assert.equal(defaults.diagnostics,false);
  assert.ok(keys.every(key=>key.startsWith('vibelight.webrtc.')));
});
test('saved user preferences are not overwritten by defaults',()=>{
  let saved=null;const store={getItem:()=>saved,setItem:(_,value)=>{saved=value;}};
  const preferences=new Preferences(store),value={...defaults,codec:'av1',rumble:false,bitrateKbps:40000};
  preferences.save(value);assert.deepEqual(preferences.load(),value);
  assert.throws(()=>preferences.save({...value,height:720}));
});
test('opaque app ID zero is valid and quality is not silently substituted',()=>{
  const request=streamRequest('0',{...defaults,codec:'av1'});
  assert.equal(request.appId,'0');assert.equal(request.video.codec,'av1');
  assert.throws(()=>streamRequest('',defaults));
});
test('worker is lazy and rejects media/input jobs',async()=>{
  let created=0;const network=new NetworkWorker(()=>{created++;return {};},new Clock());
  assert.equal(created,0);await assert.rejects(network.request('video-frame'),/Unsupported/);
  await assert.rejects(network.request('gamepad-state'),/Unsupported/);assert.equal(created,0);
});
test('old worker replies/errors cannot affect the next connection',async()=>{
  const workers=[],clock=new Clock(),network=new NetworkWorker(()=>{
    const worker={messages:[],postMessage(message){this.messages.push(message);
      if(message.type==='shutdown')this.onmessage({data:{type:'shutdown-complete'}});},terminate(){this.stopped=true;}};
    workers.push(worker);return worker;
  },clock);
  const first=network.request('connect');const rejected=assert.rejects(first,/closed/);
  network.close();await rejected;
  const second=network.request('connect');workers[0].onerror();
  assert.equal(workers[1].stopped,undefined);
  workers[1].onmessage({data:{id:workers[1].messages[0].id,result:'ready'}});
  assert.equal(await second,'ready');assert.equal(clock.tasks.size,0);network.close();
});
test('a timed-out worker connect is cancelled, not completed late',async()=>{
  const clock=new Clock(),worker={postMessage(message){
    if(message.type==='shutdown')this.onmessage({data:{type:'shutdown-complete'}});},terminate(){this.stopped=true;}};
  const network=new NetworkWorker(()=>worker,clock);const pending=network.request('connect');
  const rejected=assert.rejects(pending,/timed out/);clock.fire();await rejected;
  assert.equal(worker.stopped,true);assert.equal(network.pending.size,0);
});
test('worker failure notifies the authenticated client without recursive close',async()=>{
  const clock=new Clock(),worker={postMessage(message){
    if(message.type==='shutdown')this.onmessage({data:{type:'shutdown-complete'}});},terminate(){}};
  const network=new NetworkWorker(()=>worker,clock),client=new GatewayClient(network,clock);
  let failure;const receive=network.onEvent;network.onEvent=event=>{failure=event;receive(event);};
  network.ensure();client.ready=true;worker.onerror();
  assert.equal(failure.code,'worker-unavailable');
  assert.equal(client.ready,false);assert.equal(network.worker,null);assert.equal(clock.tasks.size,0);
});
test('malformed JSON response shape closes the connection instead of escaping the handler',()=>{
  const network=new Network(),client=new GatewayClient(network,new Clock());
  client.ready=true;network.onEvent({type:'message',text:'null'});assert.equal(client.ready,false);
});
test('worker closes natively before termination, with a bounded unresponsive fallback',async()=>{
  const clock=new Clock(),worker={postMessage(){},terminate(){this.stopped=true;}};
  const network=new NetworkWorker(()=>worker,clock);network.ensure();network.close();
  assert.equal(worker.stopped,undefined);assert.equal(network.retiring.size,1);
  worker.onmessage({data:{type:'shutdown-complete'}});
  assert.equal(worker.stopped,true);assert.equal(clock.tasks.size,0);
  worker.stopped=false;network.ensure();network.close();clock.fire();
  assert.equal(worker.stopped,true);assert.equal(network.retiring.size,0);
});
test('credentials are sent only after pinned worker connect and auth challenge',async()=>{
  const network=new Network(),client=new GatewayClient(network,new Clock());
  const pending=client.connect(fixture);
  assert.equal(network.calls[0].type,'connect');assert.equal(network.calls[0].payload.token,undefined);
  await flush();
  network.emit({type:'authentication-required'});
  assert.equal(JSON.parse(network.calls[1].payload.text).token,fixture.token);
  network.emit({type:'gateway-status'});assert.equal(client.ready,false);
  network.emit({type:'capabilities'});network.emit({type:'session-status',state:'idle'});
  await pending;assert.equal(client.ready,true);
});
test('an early challenge cannot release credentials before transport verification finishes',async()=>{
  const network=new Network();let rejectConnect;
  network.request=(type,payload)=>{
    network.calls.push({type,payload});return new Promise((_,reject)=>{rejectConnect=reject;});
  };
  const client=new GatewayClient(network,new Clock()),pending=client.connect(fixture);
  network.emit({type:'authentication-required'});assert.equal(network.calls.length,1);
  rejectConnect(new Error('Certificate pin mismatch'));
  await assert.rejects(pending,/pin mismatch/);assert.equal(network.calls.length,1);
});
test('no apps/start commands are accepted before gateway authentication',async()=>{
  const network=new Network(),client=new GatewayClient(network,new Clock());
  await assert.rejects(client.listApps(),/authenticated/);await assert.rejects(client.start('0',defaults),/authenticated/);
  assert.equal(network.calls.length,0);
});
test('switch-session carries the same validated stream settings as start-session',async()=>{
  const network=new Network(),client=new GatewayClient(network,new Clock());
  client.ready=true;
  await client.switchSession('8',defaults);
  const sent=JSON.parse(network.calls.at(-1).payload.text);
  assert.equal(sent.type,'switch-session');
  assert.equal(sent.appId,'8');
  assert.equal(sent.video.width,defaults.width);
  assert.equal(sent.video.bitrateKbps,defaults.bitrateKbps);
  assert.throws(()=>client.switchSession('',defaults),/Invalid stream request/i);
});
test('catalog and artwork operations resolve by type and opaque app ID',async()=>{
  const {network,client,clock}=await connected();
  const apps=client.listApps(),art=client.artwork('0');
  network.emit({type:'app-artwork',appId:'0',available:false});
  network.emit({type:'apps',apps:[{id:'0',title:'Fixture'}]});
  assert.equal((await art).appId,'0');assert.equal((await apps).apps[0].id,'0');assert.equal(clock.tasks.size,0);
});
test('close rejects pending queries and clears their timers',async()=>{
  const {client,clock}=await connected();const apps=client.listApps();
  const rejected=assert.rejects(apps,/closed/);client.close();await rejected;assert.equal(clock.tasks.size,0);
});
test('late auth-send failure cannot close a new connection',async()=>{
  const {network,client}=await connected();
  let rejectOld;network.request=(type,payload)=>type==='send'?
    new Promise((_,reject)=>{rejectOld=reject;}):Promise.resolve({});
  const old=client.connect(fixture);old.catch(()=>{});await flush();network.emit({type:'authentication-required'});
  const next=client.connect(fixture);next.catch(()=>{});rejectOld(new Error('old transport failed'));
  await flush();assert.ok(client.connection);client.close();await assert.rejects(old);await assert.rejects(next);
});

class Stream {
  constructor(){this.tracks=[];}addTrack(track){this.tracks.push(track);}
  getTracks(){return this.tracks;}getVideoTracks(){return this.tracks.filter(t=>t.kind==='video');}
  getAudioTracks(){return this.tracks.filter(t=>t.kind==='audio');}
}
class Peer {
  static instances=[];
  constructor(config){this.config=config;this.remoteGate=null;this.ice=[];this.receivers=[];Peer.instances.push(this);}
  getReceivers(){return this.receivers;}
  async setRemoteDescription(value){this.description=value;if(this.remoteGate)await this.remoteGate;}
  async createAnswer(){return {type:'answer',sdp:offer.sdp};}
  async setLocalDescription(value){this.localDescription=value;}
  async addIceCandidate(value){this.ice.push(value);}close(){this.closed=true;}
}
const offer={type:'offer',sessionId:1,sdp:'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=rtpmap:96 H264/90000\r\na=imageattr:96 send [x=[1920:1920],y=[1080:1080],fps=[60:60]]\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=rtpmap:111 opus/48000/2\r\na=fmtp:111 stereo=1\r\n'};
function media(){const video={pause(){},play(){this.played=true;return Promise.resolve();}},sent=[];
  const result=new WebRtcMedia(video,message=>{sent.push(message);return Promise.resolve();},()=>{},Peer,Stream);
  return {result,video,sent};}
test('receiver playout hints request the lowest delay when the engine exposes them',()=>{
  const receiver={jitterBufferTarget:180,playoutDelayHint:.25};
  assert.equal(applyLowLatencyPlayout(receiver),true);
  assert.equal(receiver.jitterBufferTarget,0);
  assert.equal(receiver.playoutDelayHint,0);
  // Video asks for no floor: with the gateway's playout delay (min 0, max 50 ms) the browser uses its low-latency
  // renderer, and any floor above zero would switch that renderer off (0.1.2, user decision).
  assert.equal(VIDEO_PLAYOUT_FLOOR_MS,0);
  const video={jitterBufferTarget:180,playoutDelayHint:.25};
  assert.equal(applyLowLatencyPlayout(video,VIDEO_PLAYOUT_FLOOR_MS),true);
  assert.equal(video.jitterBufferTarget,0);assert.equal(video.playoutDelayHint,0);
  const readOnly={get jitterBufferTarget(){return 120;},set jitterBufferTarget(_){throw new Error('read-only');},
    get playoutDelayHint(){return .1;},set playoutDelayHint(_){throw new Error('read-only');}};
  assert.doesNotThrow(()=>applyLowLatencyPlayout(readOnly));
  assert.equal(applyLowLatencyPlayout(null),false);
  assert.doesNotThrow(()=>applyLowLatencyPlayout({}));
});
for(const first of ['video','audio']) test(`media keeps native A/V grouping when ${first} arrives first`,async()=>{
  const {result,video,sent}=media();await result.offer(offer);
  const peer=result.peer;const track=kind=>({kind,enabled:true,stop(){this.stopped=true;}});
  const audio=track('audio'),image=track('video');
  const videoReceiver={jitterBufferTarget:100,playoutDelayHint:.2},audioReceiver={jitterBufferTarget:100,playoutDelayHint:.2};
  peer.ontrack({track:first==='video'?image:audio,receiver:first==='video'?videoReceiver:audioReceiver});
  assert.equal(video.srcObject,null);
  peer.ontrack({track:first==='video'?audio:image,receiver:first==='video'?audioReceiver:videoReceiver});
  assert.equal(videoReceiver.jitterBufferTarget,0);assert.equal(videoReceiver.playoutDelayHint,0);
  assert.equal(audioReceiver.jitterBufferTarget,0);assert.equal(audioReceiver.playoutDelayHint,0);
  assert.equal(video.srcObject,result.stream);
  assert.deepEqual(video.srcObject.getVideoTracks(),[image]);
  assert.deepEqual(video.srcObject.getAudioTracks(),[audio]);
  assert.equal(video.played,true);
  assert.equal(sent[0].type,'answer');result.close();assert.equal(audio.enabled,false);assert.equal(image.stopped,true);
});
test('unnegotiated Samsung video mode fails explicitly',async()=>{
  const {result}=media();await assert.rejects(result.offer({...offer,sdp:'v=0'}),/Samsung/);
  assert.equal(result.peer,null);
});
test('ICE is queued until remote description and wrong session is ignored',async()=>{
  const {result}=media();const negotiation=result.offer(offer);
  await result.candidate({sessionId:1,candidate:'fixture',mid:'video'});
  await result.candidate({sessionId:99,candidate:'stale',mid:'video'});await negotiation;
  assert.equal(result.peer.ice.length,1);result.close();
});
test('stale tracks are stopped after session disposal',async()=>{
  const {result}=media();await result.offer(offer);const callback=result.peer.ontrack;result.close();
  const track={kind:'video',stop(){this.stopped=true;}};callback({track});assert.equal(track.stopped,true);
});
function session(refresh=null){
  let listener;const gateway={ready:true,start:async()=>{},disconnectStream:async()=>{gateway.stops++;},
    endHostGame:async()=>{gateway.ends=(gateway.ends??0)+1;},stops:0,close(){this.ready=false;},
    subscribe(fn){listener=fn;return()=>{};}};
  const input={prepare(){},start(){this.starts=(this.starts??0)+1;},stop(){this.stops=(this.stops??0)+1;}};
  const media={offer:async()=>{},candidate:async()=>{},close(){}};
  const clock=new Clock(),controller=new SessionController(gateway,media,input,()=>{},clock,refresh);
  return {controller,gateway,input,media,clock,emit:message=>listener(message)};
}
test('duplicate Play cannot start two streams',async()=>{
  const {controller}=session();await controller.start('0',defaults);
  await assert.rejects(controller.start('0',defaults),/already/);controller.disconnect();
});
test('Smart Hub neutralizes input and foreground never auto-resumes',async()=>{
  const {controller,gateway,input,emit}=session();await controller.start('0',defaults);
  controller.visibility(true);controller.visibility(false);assert.equal(controller.state,'stopping');
  assert.equal(input.stops,1);assert.equal(gateway.stops,1);
  emit({type:'session-status',state:'idle'});assert.equal(controller.state,'idle');
});
test('late session callbacks cannot restart input after leaving the game',async()=>{
  const {controller,input,emit}=session();await controller.start('0',defaults);controller.disconnect();
  emit({type:'session-status',state:'streaming',sessionId:1});await flush();
  assert.equal(input.starts,undefined);assert.equal(controller.state,'stopping');
});
test('a new stream waits for stop acknowledgment and missing acknowledgment is bounded',async()=>{
  const {controller,gateway,clock}=session();await controller.start('0',defaults);controller.disconnect();
  await assert.rejects(controller.start('0',defaults),/already/);clock.fire();
  assert.equal(controller.state,'idle');assert.equal(gateway.ready,false);assert.equal(clock.tasks.size,0);
});
test('stop acknowledgment clears deadline and duplicate streaming starts input only once',async()=>{
  const {controller,input,media,clock,emit}=session();await controller.start('0',defaults);
  emit({type:'session-status',state:'streaming',sessionId:1});
  assert.equal(input.starts,undefined);media.onReady();
  emit({type:'session-status',state:'streaming',sessionId:1});assert.equal(input.starts,1);
  controller.disconnect();emit({type:'session-status',state:'idle',sessionId:1});
  assert.equal(controller.state,'idle');assert.equal(clock.tasks.size,0);
});
test('a stream which never starts cannot wait indefinitely',async()=>{
  const {controller,gateway,clock}=session();await controller.start('0',defaults);
  clock.fire();assert.equal(controller.state,'stopping');assert.equal(gateway.stops,1);
  clock.fire();assert.equal(controller.state,'idle');assert.equal(gateway.ready,false);
});
test('startup stays bounded until both host streaming and browser playback are ready',async()=>{
  const f=session();await f.controller.start('0',defaults);f.media.onReady();assert.equal(f.clock.tasks.size,1);
  f.emit({type:'session-status',state:'streaming',sessionId:1});assert.equal(f.clock.tasks.size,0);f.controller.disconnect();
  const g=session();await g.controller.start('0',defaults);g.emit({type:'session-status',state:'streaming',sessionId:1});
  assert.equal(g.clock.tasks.size,1);g.media.onReady();assert.equal(g.clock.tasks.size,0);g.controller.disconnect();
});
test('early ICE waits for a matching offer instead of being lost or applied to another session',async()=>{
  const f=session(),received=[];f.media.candidate=async message=>received.push(message.candidate);
  await f.controller.start('0',defaults);
  await f.controller.handle({type:'candidate',sessionId:1,candidate:'first'},f.controller.generation);
  await f.controller.handle({type:'candidate',sessionId:2,candidate:'other'},f.controller.generation);
  await f.controller.handle({...offer},f.controller.generation);assert.deepEqual(received,['first']);f.controller.disconnect();
});
test('Wake is finite, menu-only and independent of gateway availability',async()=>{
  const network=new Network();let inGame=true;const wake=new WakeService(network,
    ()=>({ip:'192.0.2.1',mask:'255.255.255.0'}),()=>inGame);
  await assert.rejects(wake.wake('02:00:00:00:00:01'),/menus/);assert.equal(network.calls.length,0);
  inGame=false;await wake.wake('02:00:00:00:00:01');assert.equal(network.calls[0].type,'wake');
  assert.equal(network.calls.filter(c=>c.type==='connect').length,0);
  await assert.rejects(wake.wake('ff:ff:ff:ff:ff:ff'),/MAC/);
});

test('ending the host game uses the gateway stop-host-session request',async()=>{
  const {network,client}=await connected();
  const pending=client.endHostGame();
  network.emit({type:'host-session-status',state:'stopped'});await pending;
  const sent=network.calls.filter(call=>call.type==='send').map(call=>JSON.parse(call.payload.text));
  assert.ok(sent.some(message=>message.type==='stop-host-session'));
  assert.ok(!sent.some(message=>message.type==='stop-session'));
});
test('end game stays pending until the gateway acknowledges and cannot be duplicated',async()=>{
  const {controller,gateway,emit}=session();await controller.start('7',defaults);
  let resolve;gateway.endHostGame=()=>new Promise(yes=>{gateway.ends=(gateway.ends??0)+1;resolve=yes;});
  const pending=controller.endHostGame();assert.equal(controller.isEndingHostGame(),true);
  await assert.rejects(controller.endHostGame(),/already/);assert.equal(gateway.ends,1);
  emit({type:'session-status',state:'idle'});assert.equal(controller.isEndingHostGame(),true);
  resolve({state:'stopped'});await pending;
  assert.equal(controller.isPending(),false);assert.equal(controller.state,'idle');controller.dispose();
});
test('a menu-owned display cadence is sent without restarting its sampler from session cleanup',async()=>{
  const refresh={starts:0,stops:0,rateX100:()=>5994,start(){this.starts++;},stop(){this.stops++;}};
  const {controller,gateway}=session(refresh);
  const started=[];gateway.start=async(appId,settings)=>{started.push({appId,settings});};
  await controller.start('0',defaults);
  assert.equal(refresh.stops,1);
  assert.equal(started[0].settings.refreshRateX100,5994);
  controller.disconnect();
  assert.equal(refresh.starts,0,'only the menu owner may restart an injected sampler');
});

test('the media object reports which playout mechanisms the engine accepted for this session',async()=>{
  const sent=[],video={play:()=>Promise.resolve(),pause(){}};
  const made=new WebRtcMedia(video,message=>{sent.push(message);return Promise.resolve();},()=>{},Peer,Stream);
  made.prepare({...defaults,audioChannels:2});
  assert.deepEqual(made.mediaFacts(),{hints:null,extension:false},'nothing is known before a session');
  await made.offer(offer);
  const peer=Peer.instances.at(-1);
  const accepting={jitterBufferTarget:null,track:{kind:'video'}},refusing=Object.freeze({track:{kind:'audio'}});
  peer.receivers=[accepting,refusing];
  peer.ontrack({receiver:accepting,track:{kind:'video',stop(){}}});
  peer.ontrack({receiver:refusing,track:{kind:'audio',stop(){}}});
  assert.deepEqual(made.mediaFacts().hints,{video:true,audio:false},'the video receiver took a hint, the audio one did not');
  assert.equal(accepting.jitterBufferTarget,VIDEO_PLAYOUT_FLOOR_MS/1);
  made.close();
  assert.deepEqual(made.mediaFacts().hints,{video:true,audio:false},'a closed session keeps its facts: the record is written after the media closes');
  await made.offer({...offer,sessionId:offer.sessionId+1});
  assert.deepEqual(made.mediaFacts(),{hints:null,extension:false},'the next session starts with nothing known');
});

// HEVC is the default since 0.1.2 for new installs and Restore defaults; saved preferences keep their codec.
test('HEVC is the default codec and a saved codec stays as it was',()=>{
  assert.equal(defaults.codec,'hevc');
  const stored=value=>({getItem:()=>JSON.stringify({version:1,value}),setItem(){}});
  assert.equal(new Preferences(stored({...defaults,codec:'h264'})).load().codec,'h264');
  assert.equal(new Preferences({getItem:()=>null,setItem(){}}).load().codec,'hevc');
});
test('a PC without HEVC: the H.264 offer is taken, the session continues in H.264 and says so once',async()=>{
  const video={play:()=>Promise.resolve(),pause(){}};
  const made=new WebRtcMedia(video,()=>Promise.resolve(),()=>{},Peer,Stream);
  const notes=[];made.onCodecFallback=codec=>notes.push(codec);
  made.prepare({...defaults,codec:'hevc',hdr:false,audioChannels:2});
  await made.offer(offer);
  assert.equal(made.settings.codec,'h264');assert.deepEqual(notes,['h264']);
  const hdr=new WebRtcMedia(video,()=>Promise.resolve(),()=>{},Peer,Stream);
  hdr.onCodecFallback=()=>notes.push('hdr');
  hdr.prepare({...defaults,codec:'hevc',hdr:true,audioChannels:2});
  await assert.rejects(hdr.offer({...offer,sessionId:2}),/H265/);
  assert.deepEqual(notes,['h264'],'HDR never falls back to H.264');
  const av1=new WebRtcMedia(video,()=>Promise.resolve(),()=>{},Peer,Stream);
  av1.prepare({...defaults,codec:'av1',hdr:false,audioChannels:2});
  await assert.rejects(av1.offer({...offer,sessionId:3}),/AV1/);
});

test('a PC check can limit only the time to reach the gateway (WASM 4.0.8: 3 s)',async()=>{
  const network=new Network(),client=new GatewayClient(network,new Clock());
  client.connect(fixture,{reachMs:PC_CHECK_REACH_MS}).catch(()=>{});
  assert.equal(PC_CHECK_REACH_MS,3000);
  assert.equal(network.calls[0].payload.reachMs,3000);
  const plain=new Network(),other=new GatewayClient(plain,new Clock());
  other.connect(fixture).catch(()=>{});
  assert.equal('reachMs' in plain.calls[0].payload,false,'an ordinary connect has no reach limit');
});
