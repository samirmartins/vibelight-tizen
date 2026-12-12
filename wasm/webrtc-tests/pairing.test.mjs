import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {TrustStore} from '../platform/webrtc/src/trust-store.mjs';
import {PairingController} from '../platform/webrtc/src/pairing-controller.mjs';
import {GatewayClient} from '../platform/webrtc/src/gateway-client.mjs';
import {ConnectionError,connectionMessage} from '../platform/webrtc/src/connection-errors.mjs';

const fingerprint='b'.repeat(64),requestId='c'.repeat(32),token='d'.repeat(64),deviceId='e'.repeat(32);
const record={host:'gateway.test',port:8000,fingerprint,token,deviceId};
const flush=()=>new Promise(resolve=>setImmediate(resolve));
class Storage {
  constructor(){this.value=null;this.writes=0;}
  getItem(key){assert.equal(key,'vibelight.webrtc.trust.v1');return this.value;}
  setItem(key,value){assert.equal(key,'vibelight.webrtc.trust.v1');this.value=value;++this.writes;}
}
class Clock {
  constructor(){this.tasks=new Map();this.next=0;}
  setTimeout(fn,delay){this.lastDelay=delay;const id=++this.next;this.tasks.set(id,fn);return id;}
  clearTimeout(id){this.tasks.delete(id);}
  fire(){const tasks=[...this.tasks.values()];this.tasks.clear();for(const task of tasks)task();}
}
class Network {
  constructor(){this.calls=[];this.onEvent=()=>{};}
  request(type,payload){this.calls.push({type,payload});return Promise.resolve(type==='probe'?{fingerprint}:{});}
  close(){++this.closed;}
  emit(value){this.onEvent({type:'message',text:JSON.stringify({version:1,...value})});}
}
function fixture() {
  const network=new Network(),storage=new Storage(),store=new TrustStore(storage),clock=new Clock(),states=[];
  let allowed=true;
  const controller=new PairingController(network,store,()=>allowed,{clock,crypto:webcrypto,onState:value=>states.push(value)});
  return {network,storage,store,clock,states,controller,block:()=>{allowed=false;}};
}
async function pending(f=fixture(),expiresInMs=120000) {
  await f.controller.probe('gateway.test');
  const result=f.controller.confirm();result.catch(()=>{});await flush();
  f.network.emit({type:'authentication-required'});await flush();
  const sent=f.network.calls.filter(call=>call.type==='send').map(call=>JSON.parse(call.payload.text));
  const nonce=sent[0].nonce;
  const message={requestId,nonce,code:'cccc-cccc',expiresInMs};
  f.network.emit({type:'pairing-pending',...message});
  return {...f,result,message};
}
const approve=f=>f.network.emit({type:'pairing-approved',requestId,nonce:f.message.nonce,token,deviceId});

test('fifteen-minute PC enrollment is accepted without changing transport deadlines',async()=>{
  const f=await pending(fixture(),900000);assert.equal(f.clock.lastDelay,902000);
  assert.equal(f.states.at(-1).state,'authorize-on-pc');approve(f);assert.deepEqual(await f.result,record);
  for(const duration of [900001,0,-1]){
    const denied=await pending(fixture(),duration);await assert.rejects(denied.result);assert.equal(denied.storage.writes,0);
  }
});
test('transport errors retain safe phase-specific messages and never expose arbitrary details',async()=>{
  const f=fixture();f.network.request=()=>Promise.reject(new ConnectionError('gateway-dns'));
  await assert.rejects(f.controller.probe('gateway.test'),error=>error.code==='gateway-dns');
  assert.equal(f.states.at(-1).code,'gateway-dns');assert.match(connectionMessage(new ConnectionError('gateway-dns')),/local IP/);
  for(const error of [new Error('private-token-fixture'),{code:'gateway-dns',message:'private-token-fixture'},'private-token-fixture'])
    assert.ok(!connectionMessage(error).includes('private-token-fixture'));
  assert.equal(new ConnectionError({toString:null}).code,'connection-failed');
});
test('PC rejection errors are bound to nonce and pending request and cannot establish trust',async()=>{
  for(const code of ['pairing-unavailable','pairing-denied','pairing-pc-storage','pairing-pc-dialog','pairing-closed']){
    const f=await pending();f.network.emit({type:'pairing-error',nonce:f.message.nonce,requestId,code});
    await assert.rejects(f.result,error=>error.code===code);assert.equal(f.storage.writes,0);assert.equal(f.states.at(-1).code,code);
  }
  const f=await pending();f.network.emit({type:'pairing-error',nonce:'0'.repeat(32),requestId,code:'pairing-denied'});
  await assert.rejects(f.result,error=>error.code==='pairing-response');assert.equal(f.storage.writes,0);
});
test('TV storage failure is distinguished from PC approval failure without overwriting trust',async()=>{
  const f=await pending();f.storage.setItem=()=>{throw Error('synthetic private storage failure');};approve(f);
  await assert.rejects(f.result,error=>error.code==='pairing-tv-storage');assert.equal(f.storage.writes,0);
});
test('missing secure randomness is reported before any pairing request is sent',async()=>{
  const f=fixture();await f.controller.probe('gateway.test');f.controller.crypto=null;
  await assert.rejects(f.controller.confirm(),error=>error.code==='tv-randomness-unavailable');
  assert.equal(f.states.at(-1).code,'tv-randomness-unavailable');assert.equal(f.network.calls.some(call=>call.type==='send'),false);
});
test('what the probe learned about the host (kind and name) rides with the certificate to the comparison',async()=>{
  const f=fixture();f.network.request=(type,payload)=>{f.network.calls.push({type,payload});return Promise.resolve(type==='probe'?{fingerprint,deviceKind:'android',name:'Pixel 8'}:{});};
  const candidate=await f.controller.probe('gateway.test');
  assert.equal(candidate.deviceKind,'android');assert.equal(candidate.name,'Pixel 8');assert.equal(candidate.fingerprint,fingerprint);
  assert.equal(f.states.at(-1).state,'compare-certificate');assert.equal(f.states.at(-1).deviceKind,'android');assert.equal(f.states.at(-1).name,'Pixel 8');
  const bare=fixture();const plain=await bare.controller.probe('gateway.test');
  assert.equal(plain.deviceKind,'pc');assert.equal(plain.name,null);
});
test('invalid address is actionable and a cancelled probe cannot replace the next state',async()=>{
  const f=fixture();await assert.rejects(f.controller.probe('http://gateway.test'),error=>error.code==='invalid-gateway');
  assert.equal(f.states.at(-1).code,'invalid-gateway');
  const original=f.network.request.bind(f.network);let rejectFirst;
  f.network.request=()=>new Promise((_,reject)=>{rejectFirst=reject;});const stale=f.controller.probe('first.test');stale.catch(()=>{});
  f.network.request=original;await f.controller.probe('second.test');const latest=f.states.at(-1);
  rejectFirst(new ConnectionError('gateway-unreachable'));await assert.rejects(stale);
  assert.equal(f.states.at(-1),latest);assert.equal(latest.state,'compare-certificate');
});

test('asynchronous transport failure preserves its safe cause during PC approval',async()=>{
  const f=await pending();
  f.network.onEvent({type:'closed',code:'worker-unavailable'});
  await assert.rejects(f.result,error=>error.code==='worker-unavailable');
  assert.equal(f.states.at(-1).code,'worker-unavailable');
  assert.equal(f.storage.writes,0);assert.equal(f.clock.tasks.size,0);
});
test('probing requires a menu gate and never stores certificate trust',async()=>{
  const f=fixture();await f.controller.probe('gateway.test');
  assert.equal(f.storage.writes,0);assert.equal(f.store.load(fingerprint),null);
  assert.equal(f.states.at(-1).state,'compare-certificate');
  f.block();await assert.rejects(f.controller.confirm(),/outside gameplay/);
  await assert.rejects(f.controller.probe('gateway.test'),/outside gameplay/);
});
test('confirm requires an explicit successful probe',async()=>{
  const f=fixture();await assert.rejects(f.controller.confirm(),/confirm/);assert.equal(f.network.calls.length,0);
});
test('an early challenge waits for the pinned connection ACK',async()=>{
  const f=fixture();await f.controller.probe('gateway.test');let ready;
  const original=f.network.request.bind(f.network);
  f.network.request=(type,payload)=>type==='connect'?new Promise(resolve=>{ready=resolve;}):original(type,payload);
  const result=f.controller.confirm();result.catch(()=>{});
  f.network.emit({type:'authentication-required'});assert.equal(f.network.calls.filter(c=>c.type==='send').length,0);
  ready({});await flush();assert.equal(f.network.calls.filter(c=>c.type==='send').length,1);
  f.controller.cancel();await assert.rejects(result,/cancelled/);
});
test('approval persists only the whitelisted private record; UI receives no token',async()=>{
  const f=await pending();assert.equal(f.storage.writes,0);approve(f);
  assert.deepEqual(await f.result,record);await flush();
  assert.deepEqual(f.store.load(fingerprint),record);assert.equal(f.clock.tasks.size,0);
  assert.equal(f.states.at(-1).state,'paired');assert.ok(!JSON.stringify(f.states).includes(token));
  assert.ok(!f.network.calls.some(call=>JSON.stringify(call).includes('start-session')));
  assert.deepEqual(new TrustStore(f.storage).load(fingerprint),record);
});
test('wrong nonce, request identity or out-of-order approval cannot establish trust',async()=>{
  for(const field of ['nonce','requestId']) {
    const f=await pending();f.network.emit({type:'pairing-approved',requestId,nonce:f.message.nonce,token,deviceId,[field]:'0'.repeat(32)});
    await assert.rejects(f.result);assert.equal(f.storage.writes,0);assert.equal(f.clock.tasks.size,0);
  }
  const f=fixture();await f.controller.probe('gateway.test');const result=f.controller.confirm();result.catch(()=>{});await flush();
  f.network.emit({type:'pairing-approved',requestId,nonce:'0'.repeat(32),token,deviceId});
  await assert.rejects(result);assert.equal(f.storage.writes,0);
});
test('cancellation, timeout and gameplay transition reject late approval',async()=>{
  for(const action of [f=>f.controller.cancel(),f=>f.clock.fire(),f=>f.block()]) {
    const f=await pending();action(f);approve(f);await assert.rejects(f.result);assert.equal(f.storage.writes,0);
  }
});
test('repeated pending messages cannot extend authorization indefinitely',async()=>{
  const f=await pending();f.network.emit({type:'pairing-pending',...f.message});await assert.rejects(f.result);
  assert.equal(f.clock.tasks.size,0);assert.equal(f.storage.writes,0);
});
test('failed or corrupt TV storage fails closed without silent replacement',async()=>{
  for(const kind of ['full','corrupt']) {
    const f=await pending();
    if(kind==='full')f.storage.setItem=()=>{throw new Error('Full');};else f.storage.value='invalid-json';
    approve(f);await assert.rejects(f.result);assert.notEqual(f.states.at(-1).state,'paired');assert.equal(f.storage.writes,0);
  }
});
test('trust is certificate-keyed, preserves other gateways and bounds the registry',()=>{
  const storage=new Storage(),store=new TrustStore(storage);
  store.save(record);store.save({...record,host:'other.test'});assert.equal(store.read().length,1);
  for(let index=1;index<16;index++)store.save({...record,fingerprint:index.toString(16).padStart(64,'0')});
  assert.throws(()=>store.save({...record,fingerprint:'f'.repeat(64)}),/full/);
  store.forget(fingerprint);assert.equal(store.read().length,15);assert.equal(store.load(fingerprint),null);
  assert.throws(()=>store.save({...record,secret:'extra'}));
  const missingPort={...record,secret:'extra'};delete missingPort.port;
  assert.throws(()=>store.save(missingPort));
});
test('per-TV authentication uses its own device identity and the pinned transport',async()=>{
  const network=new Network(),client=new GatewayClient(network,new Clock());
  const result=client.connect(record);result.catch(()=>{});await flush();network.emit({type:'authentication-required'});
  const sent=JSON.parse(network.calls.find(call=>call.type==='send').payload.text);
  assert.equal(sent.deviceId,deviceId);assert.equal(sent.token,token);
  client.close();await assert.rejects(result);
});
test('late certificate probes and receipt completions cannot replace or close a new operation',async()=>{
  const f=fixture();let finishProbe;
  f.network.request=()=>new Promise(resolve=>{finishProbe=resolve;});
  const result=f.controller.probe('gateway.test');f.controller.cancel();finishProbe({fingerprint});
  await assert.rejects(result,/cancelled/);assert.equal(f.storage.writes,0);assert.equal(f.controller.candidate,null);
  const paired=await pending();let receipt;
  paired.network.request=()=>new Promise(resolve=>{receipt=resolve;});
  approve(paired);await paired.result;
  let closed=0;paired.network.close=()=>{closed++;};paired.controller.cancel();const count=closed;
  receipt({});await flush();assert.equal(closed,count);
});
