// Pairing a TV with a WebRTC host through the TV's own flow (platform/webrtc-pairing.js) over the engine's real
// PairingController: with a fake engine for the rules, and with the fixture for the real conversation.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadTv} from './helpers/tv-env.mjs';
import {harnessAvailable,startHarness} from './helpers/harness.mjs';

const skip=!harnessAvailable&&'needs the build-tools/webrtc-fixture harness';
const FP='d'.repeat(64);
const settle=()=>new Promise(r=>setImmediate(r));

function recorder({confirm=true,onCode=null}={}){
  const calls=[],ui={calls,
    probing(target){calls.push('probing');ui.target=target;},
    compare(info,go,stop){calls.push('compare');ui.info=info;ui.go=go;ui.stop=stop;if(confirm===true)go();else if(confirm===false)stop();},
    connecting(){calls.push('connecting');},
    code(info){calls.push('code');ui.codeInfo=info;if(onCode)onCode(info);},
    paired(record){calls.push('paired');ui.record=record;},
    failed(code){calls.push('failed:'+code);},
    close(){calls.push('close');}};
  return ui;
}
function env(runtime){
  const {context}=loadTv({scripts:['platform/dual-host-store.js','platform/webrtc-pairing.js']});
  const rt=runtime||context.VibeLightWebRtc;
  const trust=new context.VibeLightWebRtc.TrustStore.TrustStore(context.localStorage);
  return {context,rt,trust,store:context.DualHostStore,WebRtcPairing:context.WebRtcPairing};
}

// ---- the rules, with a fake engine -------------------------------------------------------------------------------
function fakeRuntime({probe,confirm}){
  class Pairing{
    constructor(network,store,canPair,{onState}){this.canPair=canPair;this.onState=onState;Pairing.last=this;}
    async probe(host,port){if(!this.canPair())throw Object.assign(new Error('x'),{code:'pairing-cancelled'});this.onState({state:'probing'});return probe(host,port,this);}
    async confirm(){this.onState({state:'connecting'});return confirm(this);}
    cancel(){this.cancelled=true;if(this.reject)this.reject(Object.assign(new Error('cancelled'),{code:'pairing-cancelled'}));}
  }
  return {PairingController:{PairingController:Pairing},NativeWebSocket:{NativeWebSocketNetwork:class{}},TrustStore:{TrustStore:class{}}};
}
const candidate={host:'192.0.2.10',port:8000,fingerprint:FP,deviceKind:'pc',name:'Test PC'};

test('a host that cannot be reached is reported by the engine\'s own code and nothing is stored',async()=>{
  const e=env(),ui=recorder();
  const flow=e.WebRtcPairing.create({runtime:fakeRuntime({probe:()=>{throw Object.assign(new Error('x'),{code:'gateway-unreachable'});}}),store:e.store,trust:e.trust,ui,canPair:()=>true});
  const result=await flow.pair({address:'192.0.2.10',port:8000});
  assert.deepEqual(JSON.parse(JSON.stringify(result)),{status:'failed',code:'gateway-unreachable'});
  assert.deepEqual(ui.calls,['probing','failed:gateway-unreachable']);assert.equal(e.store.list().length,0);
});

test('pairing is refused outside the menu and never reaches the network',async()=>{
  const e=env(),ui=recorder();let probed=false;
  const flow=e.WebRtcPairing.create({runtime:fakeRuntime({probe:()=>{probed=true;}}),store:e.store,trust:e.trust,ui,canPair:()=>false});
  const result=await flow.pair({address:'192.0.2.10',port:8000});
  assert.equal(result.status,'failed');assert.equal(probed,false);assert.equal(ui.calls.at(-1).startsWith('failed:'),true);
});

test('cancelling at the comparison ends the attempt before the PC is asked anything',async()=>{
  const e=env(),ui=recorder({confirm:false});let confirmed=false;
  const flow=e.WebRtcPairing.create({runtime:fakeRuntime({probe:()=>candidate,confirm:()=>{confirmed=true;}}),store:e.store,trust:e.trust,ui,canPair:()=>true});
  const result=await flow.pair({address:'192.0.2.10',port:8000});
  assert.equal(result.status,'cancelled');assert.equal(confirmed,false);assert.equal(e.store.list().length,0);
  assert.equal(ui.calls.at(-1),'close');assert.ok(ui.info.fingerprint===FP&&ui.info.name==='Test PC'&&ui.info.deviceKind==='pc');
});

test('the comparison shows the SHA-256 in groups a person can read aloud, and the card is made only after approval',async()=>{
  const e=env(),ui=recorder();
  const flow=e.WebRtcPairing.create({runtime:fakeRuntime({probe:()=>candidate,confirm:async p=>{p.onState({state:'authorize-on-pc',fingerprint:FP,code:'ab12-cd34'});return {host:'192.0.2.10',port:8000,fingerprint:FP,deviceId:'e'.repeat(32),token:'f'.repeat(64)};}}),store:e.store,trust:e.trust,ui,canPair:()=>true});
  const result=await flow.pair({address:'192.0.2.10',port:8000});
  assert.equal(result.status,'paired');
  assert.equal(ui.info.groups.length,16);assert.ok(ui.info.groups.every(g=>g.length===4)&&ui.info.groups.join('')===FP);
  assert.deepEqual(ui.calls,['probing','compare','connecting','code','paired','close']);assert.equal(ui.codeInfo.code,'ab12-cd34');
  const card=e.store.list()[0];assert.equal(card.webrtc.fingerprint,FP);assert.equal(card.hostname,'Test PC');assert.equal(card.badge,'WebRTC');
});

test('a gateway that answers pairing with an error is shown that error and leaves no card',async()=>{
  const e=env(),ui=recorder();
  const flow=e.WebRtcPairing.create({runtime:fakeRuntime({probe:()=>candidate,confirm:async()=>{throw Object.assign(new Error('x'),{code:'pairing-denied'});}}),store:e.store,trust:e.trust,ui,canPair:()=>true});
  assert.deepEqual(JSON.parse(JSON.stringify(await flow.pair({address:'192.0.2.10',port:8000}))),{status:'failed',code:'pairing-denied'});
  assert.equal(e.store.list().length,0);assert.equal(ui.calls.at(-1),'failed:pairing-denied');
});

test('only one pairing runs at a time; asking again while one is open is refused',async()=>{
  const e=env(),ui=recorder({confirm:null});
  const flow=e.WebRtcPairing.create({runtime:fakeRuntime({probe:()=>candidate,confirm:()=>new Promise(()=>{})}),store:e.store,trust:e.trust,ui,canPair:()=>true});
  const first=flow.pair({address:'192.0.2.10',port:8000});await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(await flow.pair({address:'192.0.2.11',port:8000}))),{status:'failed',code:'pairing-busy'});
  flow.cancel();assert.equal((await first).status,'cancelled');
});

// ---- the real conversation with the fixture ---------------------------------------------------------------
test('pairs for real: probe, compare, code, approval, and the credential is in the engine\'s trust store',{skip},async()=>{
  const host=await startHarness();
  try{
    await host.send('open-pairing');await host.send('auto approve');
    const e=env(),ui=recorder();
    const flow=e.WebRtcPairing.create({runtime:e.rt,store:e.store,trust:e.trust,ui,canPair:()=>true});
    const result=await flow.pair({address:'127.0.0.1',port:host.port});
    assert.equal(result.status,'paired');
    assert.deepEqual(ui.calls,['probing','compare','connecting','code','paired','close']);
    assert.match(ui.codeInfo.code,/^[0-9a-f]{4}-[0-9a-f]{4}$/);assert.equal(ui.codeInfo.code,(await host.waitFor('PROMPT ')).slice(7));
    const card=e.store.list()[0];
    assert.equal(card.hostname,'Harness PC');assert.equal(card.deviceKind,'pc');assert.equal(card.badge,'WebRTC');
    const trusted=e.trust.load(card.webrtc.fingerprint);assert.ok(trusted&&/^[0-9a-f]{64}$/.test(trusted.token)&&/^[0-9a-f]{32}$/.test(trusted.deviceId));
    assert.equal(trusted.host,'127.0.0.1');
    assert.ok(!e.context.localStorage.getItem(e.store.STORAGE_KEY).includes(trusted.token),'the host list holds no secret');
    assert.equal(await host.settle(0),0,'no socket is left open on the host');
  }finally{await host.stop();}
});

test('the owner declines on the gateway: the TV says so, nothing is kept, no socket is left',{skip},async()=>{
  const host=await startHarness();
  try{
    await host.send('open-pairing');await host.send('auto decline');
    const e=env(),ui=recorder(),flow=e.WebRtcPairing.create({runtime:e.rt,store:e.store,trust:e.trust,ui,canPair:()=>true});
    const result=await flow.pair({address:'127.0.0.1',port:host.port});
    assert.deepEqual(JSON.parse(JSON.stringify(result)),{status:'failed',code:'pairing-denied'});
    assert.equal(e.store.list().length,0);assert.deepEqual(JSON.parse(e.context.localStorage.getItem('vibelight.webrtc.trust.v1')||'{"gateways":[]}').gateways,[]);
    assert.equal(await host.settle(0),0);
  }finally{await host.stop();}
});

test('pairing closed on the gateway: the TV is told it is unavailable',{skip},async()=>{
  const host=await startHarness();
  try{
    const e=env(),ui=recorder(),flow=e.WebRtcPairing.create({runtime:e.rt,store:e.store,trust:e.trust,ui,canPair:()=>true});
    const result=await flow.pair({address:'127.0.0.1',port:host.port});
    assert.deepEqual(JSON.parse(JSON.stringify(result)),{status:'failed',code:'pairing-unavailable'});assert.equal(e.store.list().length,0);
  }finally{await host.stop();}
});

test('cancelling on the TV while the code is shown leaves the gateway with nothing to approve',{skip},async()=>{
  const host=await startHarness();
  try{
    await host.send('open-pairing');
    const e=env();let flow;
    const ui=recorder({onCode:()=>setImmediate(()=>flow.cancel())});
    flow=e.WebRtcPairing.create({runtime:e.rt,store:e.store,trust:e.trust,ui,canPair:()=>true});
    const result=await flow.pair({address:'127.0.0.1',port:host.port});
    assert.equal(result.status,'cancelled');
    assert.equal(await host.settle(0),0,'the socket was closed');
    await host.send('approve'); // too late: the request is gone
    assert.equal(e.store.list().length,0);assert.equal((await host.send('tvs')),'TVS');
  }finally{await host.stop();}
});

test('pairing again with the same host replaces its credential and keeps one card',{skip},async()=>{
  const host=await startHarness();
  try{
    await host.send('open-pairing');await host.send('auto approve');
    const e=env();
    const make=()=>e.WebRtcPairing.create({runtime:e.rt,store:e.store,trust:e.trust,ui:recorder(),canPair:()=>true});
    assert.equal((await make().pair({address:'127.0.0.1',port:host.port})).status,'paired');
    const first=e.trust.load(e.store.list()[0].webrtc.fingerprint).token;
    await host.send('open-pairing');
    assert.equal((await make().pair({address:'127.0.0.1',port:host.port})).status,'paired');
    assert.equal(e.store.list().length,1);assert.notEqual(e.trust.load(e.store.list()[0].webrtc.fingerprint).token,first);
  }finally{await host.stop();}
});

test('explicit association requires an approved PC gateway with the previously observed fingerprint',async()=>{
  const e=env();
  e.store.upsertWasm({serverUid:'u1',hostname:'PC',address:'192.0.2.10',paired:true});
  const target={address:'192.0.2.10',port:8000,wasmUid:'u1',expectedFingerprint:FP};
  let confirmed=0;
  const pair=async greeting=>{
    const ui=recorder();
    const flow=e.WebRtcPairing.create({runtime:fakeRuntime({probe:()=>greeting,confirm:()=>{
      confirmed++;return {host:target.address,port:8000,fingerprint:greeting.fingerprint};
    }}),store:e.store,trust:e.trust,ui,canPair:()=>true});
    return flow.pair(target);
  };
  assert.equal((await pair({...candidate,fingerprint:'b'.repeat(64),deviceKind:'pc'})).code,'certificate-mismatch');
  assert.equal(confirmed,0,'the address changed identity before pairing; never link');
  assert.equal((await pair({...candidate,deviceKind:'android'})).status,'failed');
  assert.equal(confirmed,0,'never ask to authorize an unsupported host');
  assert.equal(e.store.list().length,1);
  const pc={...candidate,fingerprint:FP,deviceKind:'pc',name:'PC'};
  assert.equal((await pair(pc)).status,'paired');
  assert.equal(e.store.list().length,1);
  assert.equal(e.store.list()[0].badge,'WASM · WebRTC');
});
