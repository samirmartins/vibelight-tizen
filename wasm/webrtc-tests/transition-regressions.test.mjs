import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {defaults,Preferences} from '../platform/webrtc/src/preferences.mjs';
import {GatewayClient} from '../platform/webrtc/src/gateway-client.mjs';
import {SessionController} from '../platform/webrtc/src/session-controller.mjs';
import {WebRtcMedia} from '../platform/webrtc/src/webrtc-media.mjs';
import {NativeWebSocketNetwork} from '../platform/webrtc/src/native-websocket.mjs';
import {NativeGatewayDiscovery} from '../platform/webrtc/src/lan-discovery.mjs';
import {DiscoveryController} from '../platform/webrtc/src/discovery-controller.mjs';

const fingerprint='a'.repeat(64),token='b'.repeat(64),deviceId='c'.repeat(32);
const target={host:'192.168.50.10',port:8000,fingerprint,token,deviceId};
const info={ip:'192.168.50.2',mask:'255.255.255.240'};
const flush=()=>new Promise(resolve=>setImmediate(resolve));
class Clock {
  constructor(){this.tasks=new Map();this.next=0;}
  setTimeout(fn,delay){const id=++this.next;this.tasks.set(id,{fn,delay});return id;}
  clearTimeout(id){this.tasks.delete(id);}
}
function transport(){
  const clock=new Clock(),sockets=[];
  class Socket {
    constructor(url){Object.assign(this,{url,readyState:0,bufferedAmount:0,sent:[],closed:0});sockets.push(this);}
    message(value){this.onmessage?.({data:JSON.stringify({version:1,...value})});}
    hello(pin=fingerprint,extra={}){this.readyState=1;this.onopen?.();this.message({type:'authentication-required',transport:'lan-ws',fingerprint:pin,...extra});}
    send(text){this.sent.push(JSON.parse(text));}
    close(){this.readyState=3;this.closed++;this.onclose?.();}
  }
  return {clock,sockets,create:()=>new NativeWebSocketNetwork(Socket,clock)};
}
function offer(settings,sessionId){
  const name={h264:'H264',hevc:'H265',av1:'AV1'}[settings.codec];
  return {type:'offer',sessionId,sdp:`v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=rtpmap:96 ${name}/90000\r\na=imageattr:96 send [x=[${settings.width}:${settings.width}],y=[${settings.height}:${settings.height}],fps=[${settings.fps}:${settings.fps}]]\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=rtpmap:111 opus/48000/2\r\na=fmtp:111 stereo=1\r\n`};
}
async function session(){
  const f=transport(),network=f.create(),gateway=new GatewayClient(network,f.clock);
  const authenticate=async()=>{
    const connected=gateway.connect(target),socket=f.sockets.at(-1);socket.hello();await flush();
    for(const type of ['gateway-status','capabilities','session-status'])socket.message({type,state:'idle'});
    await connected;return socket;
  };
  let socket=await authenticate();const peers=[],errors=[],changes=[];
  class Peer {
    constructor(){this.ice=[];peers.push(this);}
    async setRemoteDescription(value){this.description=value;if(this.gate)await this.gate;}
    async createAnswer(){return {type:'answer',sdp:this.description.sdp};}
    async setLocalDescription(value){this.localDescription=value;}
    async addIceCandidate(value){this.ice.push(value);}
    close(){this.closed=true;}
  }
  class Stream {constructor(){this.tracks=[];}getTracks(){return this.tracks;}}
  const media=new WebRtcMedia({pause(){}},message=>gateway.send(message),()=>{},Peer,Stream);
  const input={prepare(settings){this.settings={...settings};},start(){this.starts=(this.starts??0)+1;},stop(){}};
  const controller=new SessionController(gateway,media,input,state=>changes.push(state),f.clock);
  controller.onError=message=>errors.push(message);
  return {...f,gateway,media,input,controller,peers,errors,changes,get socket(){return socket;},
    async reconnect(){socket=await authenticate();return socket;},
    cleanup(){controller.dispose();gateway.close();}};
}

for(const codec of ['h264','hevc','av1'])test(`${codec}: explicit 720p/1080p/720p restarts preserve requests, media settings and accepted SDP`,async()=>{
  const f=await session();let saved=null;
  const preferences=new Preferences({getItem:()=>saved,setItem:(_,value)=>{saved=value;}});
  try{
    let sessionId=0;
    for(const [width,height] of [[1280,720],[1920,1080],[1280,720]]){
      const settings={...defaults,width,height,codec};preferences.save(settings);
      await f.controller.start('7',preferences.load());
      const request=f.socket.sent.at(-1);
      assert.deepEqual(request.video,{width,height,fps:60,codec,bitrateKbps:30000,hdr:false,fullRange:false,refreshRateX100:6000});
      assert.equal(request.appId,'7');assert.equal(request.audio.channels,2);
      assert.deepEqual(f.media.settings,settings);assert.deepEqual(f.input.settings,settings);
      await f.controller.handle(offer(settings,++sessionId),f.controller.generation);
      f.socket.message({type:'session-status',state:'streaming',sessionId});f.media.onReady();
      assert.equal(f.controller.state,'streaming');assert.equal(f.clock.tasks.size,0);
      const answer=f.socket.sent.at(-1);assert.equal(answer.type,'answer');assert.equal(answer.sessionId,sessionId);
      assert.ok(answer.sdp.includes(`x=[${width}:${width}],y=[${height}:${height}]`));
      f.controller.disconnect();f.socket.message({type:'session-status',state:'idle',sessionId});
      assert.equal(f.controller.state,'idle');assert.equal(f.clock.tasks.size,0);
      assert.equal(f.peers.at(-1).closed,true);assert.deepEqual(preferences.load(),settings);
    }
    assert.deepEqual(f.errors,[]);assert.equal(f.input.starts,3);
  }finally{f.cleanup();}
});

test('wrong host resolution/FPS is rejected before answer or input, without rewriting the chosen settings',async()=>{
  for(const requested of [{...defaults,width:1280,height:720},defaults]){
    for(const returned of [{...requested,width:800,height:600},{...requested,fps:30}]){
      const f=await session();
      try{
        await f.controller.start('7',requested);const saved=structuredClone(f.media.settings);
        f.socket.message(offer(returned,1));await flush();
        assert.deepEqual(f.errors,['Media negotiation failed.']);assert.equal(f.controller.state,'stopping');
        assert.equal(f.peers.length,0);assert.equal(f.input.starts,undefined);
        assert.equal(f.socket.sent.filter(m=>m.type==='answer').length,0);
        assert.deepEqual(f.media.settings,saved);
        f.socket.message({type:'session-status',state:'idle',sessionId:1});assert.equal(f.clock.tasks.size,0);
      }finally{f.cleanup();}
    }
  }
});

test('late old SDP completion and ICE cannot answer or overwrite a replacement session',async()=>{
  const f=await session();let release;
  try{
    await f.controller.start('7',defaults);
    // Pause the already-created peer, not production media/session functions.
    const original=f.media.Peer;
    f.media.Peer=class extends original{constructor(){super();this.gate=new Promise(resolve=>{release=resolve;});}};
    const old=f.controller.handle(offer(defaults,1),f.controller.generation),oldGeneration=f.controller.generation;
    f.controller.disconnect();f.socket.message({type:'session-status',state:'idle',sessionId:1});
    const next={...defaults,width:1280,height:720};await f.controller.start('7',next);
    f.media.Peer=original;await f.controller.handle(offer(next,2),f.controller.generation);
    release();await old;
    await f.controller.handle({type:'candidate',sessionId:1,candidate:'stale'},oldGeneration);
    f.socket.message({type:'session-status',state:'streaming',sessionId:1});
    assert.notEqual(f.controller.state,'streaming');assert.deepEqual(f.peers.at(-1).ice,[]);
    assert.deepEqual(f.socket.sent.filter(m=>m.type==='answer').map(m=>m.sessionId),[2]);
    assert.equal(f.media.sessionId,2);assert.deepEqual(f.media.settings,next);assert.equal(f.peers[0].closed,true);
    f.socket.message({type:'session-status',state:'streaming',sessionId:2});f.media.onReady();
    assert.equal(f.controller.state,'streaming');assert.equal(f.clock.tasks.size,0);assert.deepEqual(f.errors,[]);
  }finally{f.cleanup();}
});

test('gateway restart rejects pending catalog, clears session, and reconnect requires explicit Play',async()=>{
  const f=await session();
  try{
    await f.controller.start('7',defaults);f.socket.message({type:'session-status',state:'streaming',sessionId:1});f.media.onReady();
    const pending=f.gateway.listApps(),rejected=assert.rejects(pending,/closed/);
    const old=f.socket,lateMessage=old.onmessage,lateError=old.onerror;old.onerror();await rejected;
    assert.equal(f.controller.state,'idle');assert.equal(f.gateway.ready,false);assert.equal(f.clock.tasks.size,0);
    const next=await f.reconnect();lateMessage({data:JSON.stringify({version:1,type:'session-status',state:'streaming',sessionId:1})});lateError();
    assert.equal(f.gateway.ready,true);assert.equal(f.controller.state,'idle');assert.equal(next.sent.length,1);
    const apps=f.gateway.listApps();next.message({type:'apps',apps:[]});assert.deepEqual((await apps).apps,[]);
    await f.controller.start('7',{...defaults,width:1280,height:720});
    assert.equal(next.sent.at(-1).video.width,1280);assert.equal(next.sent.filter(m=>m.type==='start-session').length,1);
  }finally{f.cleanup();}
});

test('a gateway found by the scan is named by its own greeting, not by its address',async()=>{
  const f=transport(),scanner=new NativeGatewayDiscovery(f.create,f.clock);
  const search=scanner.request('discover',{ip:'192.168.50.9',mask:'255.255.255.252',port:8000,nonce:'0'.repeat(32)},3000);await flush();
  for(const s of f.sockets)s.url.includes('192.168.50.10:')?s.hello(fingerprint,{deviceKind:'pc',name:'Test PC'}):s.onerror();
  const found=await search;
  assert.deepEqual(found.hosts,[{host:'192.168.50.10',port:8000,name:'Test PC',deviceKind:'pc',fingerprint}]);
});

test('a phone greeting never produces a PC discovery result',async()=>{
  const f=transport(),scanner=new NativeGatewayDiscovery(f.create,f.clock);
  const search=scanner.request('discover',{ip:'192.168.50.9',mask:'255.255.255.252',port:8000,nonce:'0'.repeat(32)},3000);await flush();
  for(const s of f.sockets)s.url.includes('192.168.50.10:')?s.hello(fingerprint,{deviceKind:'android',name:'Test PC'}):s.onerror();
  const found=await search;
  assert.deepEqual(found.hosts,[]);
});

test('integrated discovery cancellation closes all native probes and late callbacks cannot affect the next search',async()=>{
  const f=transport(),scanner=new NativeGatewayDiscovery(f.create,f.clock),states=[];let allowed=true;
  const controller=new DiscoveryController(scanner,async()=>info,()=>allowed,{crypto:webcrypto,onState:s=>states.push(s)});
  const first=controller.search();await flush();assert.equal(f.sockets.length,13);
  const oldCallbacks=f.sockets.map(s=>s.onmessage);allowed=false;controller.cancel();await first;
  assert.ok(f.sockets.every(s=>s.closed===1));assert.equal(f.clock.tasks.size,0);
  allowed=true;const next=controller.search();await flush();const current=f.sockets.slice(13);
  oldCallbacks.forEach(fn=>fn({data:JSON.stringify({version:1,type:'authentication-required',transport:'lan-ws',fingerprint})}));
  current.forEach(s=>s.url.includes(target.host+':')?s.hello():s.onerror());
  assert.deepEqual(await next,[{host:target.host,port:8000,name:'PC '+target.host,deviceKind:'pc',fingerprint}]);
  assert.equal(states.filter(s=>s.state==='found').length,1);assert.equal(f.clock.tasks.size,0);
  assert.ok(f.sockets.every(s=>s.closed===1&&s.sent.length===0));
});

test('an unreachable gateway is discoverable on explicit retry after recovery, without background scanning',async()=>{
  const f=transport(),scanner=new NativeGatewayDiscovery(f.create,f.clock),states=[];
  const controller=new DiscoveryController(scanner,async()=>info,()=>true,{crypto:webcrypto,onState:s=>states.push(s)});
  const failed=controller.search();await flush();f.sockets.forEach(s=>s.onerror());await failed;
  assert.equal(states.at(-1).state,'empty');assert.equal(f.clock.tasks.size,0);assert.equal(f.sockets.length,13);
  await flush();assert.equal(f.sockets.length,13);
  const next=controller.search();await flush();f.sockets.slice(13).forEach(s=>s.url.includes(target.host+':')?s.hello():s.onerror());
  assert.equal((await next)[0].host,target.host);assert.equal(states.at(-1).state,'found');
  assert.equal(f.clock.tasks.size,0);assert.ok(f.sockets.every(s=>s.closed===1&&s.sent.length===0));
});
