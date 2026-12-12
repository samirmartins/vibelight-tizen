import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {NativeWebSocketNetwork,lanWebSocketUrl} from '../platform/webrtc/src/native-websocket.mjs';
import {GatewayClient} from '../platform/webrtc/src/gateway-client.mjs';
import {PairingController} from '../platform/webrtc/src/pairing-controller.mjs';
import {TrustStore} from '../platform/webrtc/src/trust-store.mjs';

const fingerprint='a'.repeat(64),token='b'.repeat(64),deviceId='c'.repeat(32),requestId='d'.repeat(32);
const target={host:'192.168.50.10',port:8000,fingerprint};
const flush=()=>new Promise(resolve=>setImmediate(resolve));
class Clock {
  constructor(){this.tasks=new Map();this.next=0;}
  setTimeout(fn,delay){const id=++this.next;this.tasks.set(id,{fn,delay});return id;}
  clearTimeout(id){this.tasks.delete(id);}
  fire(){const tasks=[...this.tasks.values()];this.tasks.clear();for(const {fn} of tasks)fn();}
}
function fixture(){
  const sockets=[],clock=new Clock();
  class Socket {
    constructor(url){this.url=url;this.sent=[];this.readyState=0;this.bufferedAmount=0;sockets.push(this);}
    open(){this.readyState=1;this.onopen?.();}
    message(value){this.onmessage?.({data:JSON.stringify({version:1,...value})});}
    hello(pin=fingerprint,extra={}){this.open();this.message({type:'authentication-required',transport:'lan-ws',fingerprint:pin,...extra});}
    send(text){this.sent.push(JSON.parse(text));}
    close(){this.readyState=3;this.closed=true;this.onclose?.();}
  }
  const network=new NativeWebSocketNetwork(Socket,clock);
  return {network,clock,sockets};
}
test('native LAN URLs reject public, ambiguous, URL and injected endpoints before creating a socket',async()=>{
  for(const host of ['10.0.0.1','172.16.0.1','172.31.255.254','192.168.50.10','127.0.0.1','169.254.1.2'])
    assert.equal(lanWebSocketUrl(host),`ws://${host}:8000/`);
  const f=fixture();
  for(const host of ['8.8.8.8','192.0.2.10','172.32.0.1','172.15.0.1','0.0.0.0',
      '010.0.0.1','0x7f000001','2130706433','127.1','10.0.0.999','169.254.0.1','169.254.255.1',
      '192.168.0.1/path','ws://192.168.0.1','192.168.0.1@other.test','-bad.local','bad-.local','a..b'])
    await assert.rejects(f.network.request('probe',{host}));
  for(const port of [0,65536,NaN,'8000'])await assert.rejects(f.network.request('probe',{...target,port}));
  assert.equal(f.sockets.length,0);assert.equal(f.clock.tasks.size,0);
});
test('LAN hostnames are accepted and resolved by the TV browser',async()=>{
  for(const host of ['gateway.test','living-room-pc','PC-01.local','localhost'])
    assert.equal(lanWebSocketUrl(host,8000),`ws://${host}:8000/`);
  const f=fixture();const result=f.network.request('probe',{host:'living-room-pc',port:8000});
  assert.equal(f.sockets.length,1);assert.equal(f.sockets[0].url,'ws://living-room-pc:8000/');
  f.sockets[0].hello();await result;
});
test('probing uses a native socket only, waits for the protocol hello and never sends credentials or stores trust',async()=>{
  const f=fixture();assert.equal(f.sockets.length,0);
  const result=f.network.request('probe',target),socket=f.sockets[0];socket.open();
  assert.equal(f.clock.tasks.size,1);assert.equal(socket.sent.length,0);
  socket.hello();assert.deepEqual(await result,{fingerprint,deviceKind:'pc',name:null});assert.equal(socket.closed,true);
  assert.equal(f.network.current,null);assert.equal(f.clock.tasks.size,0);assert.equal(socket.sent.length,0);
});
test('the greeting says what kind of host it is and its name; anything unusable is ignored, never shown',async()=>{
  const probe=async extra=>{const f=fixture();const result=f.network.request('probe',target);f.sockets[0].hello(fingerprint,extra);return result;};
  assert.deepEqual(await probe({deviceKind:'android',name:'Pixel 8'}),{fingerprint,deviceKind:'android',name:'Pixel 8'});
  assert.deepEqual(await probe({deviceKind:'pc',name:'Gaming PC'}),{fingerprint,deviceKind:'pc',name:'Gaming PC'});
  for(const bad of [{deviceKind:'toaster'},{deviceKind:7},{name:''},{name:'bad\nname'},{name:'x'.repeat(97)},{name:7},{name:['a']}]){
    const got=await probe(bad);
    assert.equal(got.deviceKind,'pc');assert.equal(got.name,null);
  }
  assert.equal((await probe({name:'x'.repeat(96)})).name,'x'.repeat(96));
});
test('a changed identity is rejected before any bearer credential is sent',async()=>{
  const f=fixture(),client=new GatewayClient(f.network,f.clock);
  const result=client.connect({...target,token,deviceId});const failed=assert.rejects(result,/changed/);
  f.sockets[0].hello('e'.repeat(64));await failed;
  assert.equal(f.sockets[0].sent.length,0);assert.equal(client.ready,false);assert.equal(f.clock.tasks.size,0);
});
test('real GatewayClient handles an early native hello, authenticates once and accepts only the complete initial state',async()=>{
  const f=fixture(),client=new GatewayClient(f.network,f.clock);
  const result=client.connect({...target,token,deviceId}),socket=f.sockets[0];socket.hello();await flush();
  assert.deepEqual(socket.sent,[{version:1,type:'authenticate',token,deviceId}]);
  for(const type of ['gateway-status','capabilities','session-status'])socket.message({type});
  await result;assert.equal(client.ready,true);assert.equal(f.clock.tasks.size,0);
  const apps=client.listApps();socket.message({type:'apps',apps:[]});assert.deepEqual((await apps).apps,[]);
  socket.onclose();assert.equal(client.ready,false);assert.equal(f.network.current,null);
});
test('real PairingController still requires TV confirmation and PC approval before saving its own credential',async()=>{
  const f=fixture();let saved=null,writes=0;
  const store=new TrustStore({getItem:()=>saved,setItem:(_,value)=>{saved=value;writes++;}}),states=[];
  const pairing=new PairingController(f.network,store,()=>true,{clock:f.clock,crypto:webcrypto,onState:value=>states.push(value)});
  const probe=pairing.probe(target.host);f.sockets[0].hello();await probe;
  assert.equal(writes,0);assert.equal(f.sockets.length,1);
  const result=pairing.confirm(),socket=f.sockets[1];socket.hello();await flush();
  assert.equal(socket.sent[0].type,'pair-tv');assert.equal(writes,0);
  const nonce=socket.sent[0].nonce;
  socket.message({type:'pairing-pending',nonce,requestId,code:'dddd-dddd',expiresInMs:900000});
  assert.equal(writes,0);assert.equal(states.at(-1).state,'authorize-on-pc');
  socket.message({type:'pairing-approved',nonce,requestId,deviceId,token});
  assert.deepEqual(await result,{...target,deviceId,token});await flush();assert.equal(writes,1);
  assert.equal(socket.closed,true);assert.ok(!JSON.stringify(states).includes(token));assert.equal(f.clock.tasks.size,0);
});
test('native pairing denial and cancellation never establish trust',async()=>{
  for(const cancel of [false,true]){
    const f=fixture();let writes=0;
    const pairing=new PairingController(f.network,{save(){writes++;}},()=>true,{clock:f.clock,crypto:webcrypto});
    const probe=pairing.probe(target.host);f.sockets[0].hello();await probe;
    const result=pairing.confirm();const rejected=assert.rejects(result),socket=f.sockets[1];socket.hello();await flush();
    if(cancel)pairing.cancel();else socket.message({type:'pairing-error',nonce:socket.sent[0].nonce,code:'pairing-denied'});
    await rejected;assert.equal(writes,0);assert.equal(f.clock.tasks.size,0);assert.equal(socket.closed,true);
  }
});
test('cancelled and old native socket callbacks cannot change a replacement connection',async()=>{
  const f=fixture(),first=f.network.request('connect',target);const failed=assert.rejects(first,/cancelled/);
  const old=f.sockets[0],late=old.onmessage,lateError=old.onerror;
  const next=f.network.request('connect',target),socket=f.sockets[1];await failed;
  late({data:JSON.stringify({version:1,type:'authentication-required',transport:'lan-ws',fingerprint})});lateError();
  assert.equal(f.network.current.socket,socket);socket.hello();await next;assert.equal(f.clock.tasks.size,0);
  f.network.close();f.network.close();assert.equal(socket.closed,true);
});
test('native timeout, socket error and premature close are bounded and leak no raw error text',async()=>{
  for(const action of [f=>f.clock.fire(),f=>f.sockets[0].onerror({message:'private-path-fixture'}),f=>f.sockets[0].onclose()]){
    const f=fixture(),result=f.network.request('probe',target);const failed=assert.rejects(result,error=>!error.message.includes('private-path'));
    action(f);await failed;assert.equal(f.clock.tasks.size,0);assert.equal(f.network.current,null);assert.equal(f.sockets[0].closed,true);
  }
});
test('invalid hello, binary and oversized responses fail closed before authentication',async()=>{
  for(const data of ['null','[]','bad-json','x'.repeat(1048577),new Uint8Array(2),
      JSON.stringify({version:1,type:'authentication-required',fingerprint}),
      JSON.stringify({version:1,type:'authentication-required',transport:'lan-ws',fingerprint:'bad'})]){
    const f=fixture(),result=f.network.request('connect',target);const rejected=assert.rejects(result);
    f.sockets[0].onmessage({data});await rejected;assert.equal(f.sockets[0].sent.length,0);assert.equal(f.clock.tasks.size,0);
  }
});
test('signaling rejects non-signaling work, bounds send backlog, and removes its handshake timer after readiness',async()=>{
  const f=fixture();await assert.rejects(f.network.request('wake',{}));await assert.rejects(f.network.request('video-frame',{}));
  assert.equal(f.sockets.length,0);
  const result=f.network.request('connect',target);f.sockets[0].hello();await result;assert.equal(f.clock.tasks.size,0);
  f.sockets[0].bufferedAmount=1048577;await assert.rejects(f.network.request('send',{text:'{}'}));
  f.sockets[0].bufferedAmount=0;await f.network.request('send',{text:'{}'});assert.equal(f.sockets[0].sent.length,1);
  await assert.rejects(f.network.request('send',{text:'x'.repeat(1048577)}));
  f.network.close();await assert.rejects(f.network.request('send',{text:'{}'}));
});

// WASM 4.0.8 (87335ef): the PC check gives up on an address that has not made its connection after 3 s, but a PC that was
// reached keeps the whole time for its answer. Here: reachMs limits only the time until the socket opens.
test('a connect with reachMs gives up after that time if the socket never opened, and keeps the whole time once it opened',async()=>{
  const delays=f=>[...f.clock.tasks.values()].map(task=>task.delay).sort((a,b)=>a-b);
  const silent=fixture();
  const pending=silent.network.request('connect',{...target,reachMs:3000});
  assert.deepEqual(delays(silent),[3000,10000],'a reach limit next to the whole-time limit');
  const reach=[...silent.clock.tasks.entries()].find(([,task])=>task.delay===3000);
  silent.clock.tasks.delete(reach[0]);reach[1].fn();
  await assert.rejects(pending,error=>error.code==='gateway-timeout');
  assert.equal(silent.clock.tasks.size,0,'the failed attempt leaves no timer');
  const slow=fixture();
  const connected=slow.network.request('connect',{...target,reachMs:3000});
  slow.sockets[0].open();
  assert.deepEqual(delays(slow),[10000],'once the socket opened, only the whole-time limit remains');
  slow.sockets[0].message({type:'authentication-required',transport:'lan-ws',fingerprint});
  assert.deepEqual(await connected,{fingerprint,deviceKind:'pc',name:null});
  const probe=fixture();probe.network.request('probe',target).catch(()=>{});
  assert.deepEqual(delays(probe),[10000],'a probe has no reach limit');
  const bad=fixture();
  for(const reachMs of [0,-1,1.5,'3000',10001])await assert.rejects(bad.network.request('connect',{...target,reachMs}),error=>error.code==='invalid-network-request');
  assert.equal(bad.sockets.length,0);
});
