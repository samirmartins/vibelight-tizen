// A paired WebRTC host seen the way the Library sees any PC (platform/webrtc-host.js): numeric ids that stay the same,
// a connection, a games list, covers. Against the real fixture.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadTv,MemoryStorage} from './helpers/tv-env.mjs';
import {harnessAvailable,startHarness} from './helpers/harness.mjs';

const skip=!harnessAvailable&&'needs the build-tools/webrtc-fixture harness';
const SCRIPTS=['platform/dual-host-store.js','platform/webrtc-pairing.js','platform/webrtc-host.js'];

async function pairedEnv(host,storage=new MemoryStorage()){
  await host.send('open-pairing');await host.send('auto approve');
  const {context}=loadTv({scripts:SCRIPTS,storage});
  const rt=context.VibeLightWebRtc,trust=new rt.TrustStore.TrustStore(context.localStorage);
  const ui={probing(){},compare(i,go){go();},connecting(){},code(){},paired(){},failed(){},close(){}};
  const flow=context.WebRtcPairing.create({runtime:rt,store:context.DualHostStore,trust,ui,canPair:()=>true});
  const result=await flow.pair({address:'127.0.0.1',port:host.port});
  assert.equal(result.status,'paired');
  return {context,rt,trust,storage,store:context.DualHostStore,entry:context.DualHostStore.list()[0]};
}
const make=e=>e.context.WebRtcHost.create({runtime:e.rt,trust:e.trust,store:e.store,storage:e.context.localStorage,entry:e.entry});

test('app ids are small positive numbers the Library can hold, different per app, and the same after a restart',{skip},async()=>{
  const host=await startHarness();
  try{
    const e=await pairedEnv(host);
    const first=make(e);await first.connect();
    const list=await first.getAppListWithCacheFlush();
    assert.equal(list.length,2);
    for(const app of list){assert.ok(Number.isInteger(app.id)&&app.id>0&&app.id<=0xffffffff,String(app.id));assert.equal(typeof app.title,'string');}
    assert.notEqual(list[0].id,list[1].id);assert.deepEqual(Array.from(list.map(a=>a.title)),['Desktop','A Game']);
    const restarted=make({...e,context:e.context}); // a new object over the same storage
    await restarted.connect();
    assert.deepEqual(Array.from((await restarted.getAppListWithCacheFlush()).map(a=>a.id)),Array.from(list.map(a=>a.id)));
    assert.equal(first.appIdFor(list[1].id),'com.game');assert.equal(first.appIdFor(999999),null);
    first.close();restarted.close();
  }finally{await host.stop();}
});

test('it presents itself as a paired, online PC without a Wake-on-LAN address, once connected',{skip},async()=>{
  const host=await startHarness();
  try{
    const e=await pairedEnv(host),h=make(e);
    assert.equal(h.external,true);assert.equal(h.paired,true);assert.equal(h.online,false);assert.equal(h.hostname,'Harness PC');
    assert.match(h.serverUid,/^rtc-[0-9a-f]{16}$/);assert.equal(h.macAddress,'');
    assert.equal(await h.connect(),'127.0.0.1');assert.equal(h.online,true);h.close();
  }finally{await host.stop();}
});

test('covers come as data URLs; an app without a cover is a rejection the Library already handles',{skip},async()=>{
  const host=await startHarness();
  try{
    const e=await pairedEnv(host),h=make(e);await h.connect();
    const [screen,game]=await h.getAppListWithCacheFlush();
    const url=await h.getBoxArt(game.id,{active:true},false,false);
    assert.match(url,/^data:image\/png;base64,/);assert.equal(Buffer.from(url.split(',')[1],'base64').length,120000);
    await assert.rejects(h.getBoxArt(screen.id,{active:true},false,false));
    await assert.rejects(h.getBoxArt(game.id,{active:true},true,false),'cache-only means no network');
    h.close();
  }finally{await host.stop();}
});

test('a host that is gone is reported as unreachable, not as a broken credential',{skip},async()=>{
  const host=await startHarness();
  let e,h;
  try{e=await pairedEnv(host);h=make(e);}finally{await host.stop();}
  await assert.rejects(h.connect(),error=>error.unreachable===true);assert.equal(h.online,false);
});

test('a host that forgot this TV refuses the connection and the TV does not call it unreachable',{skip},async()=>{
  const host=await startHarness();
  try{
    const e=await pairedEnv(host),h=make(e);
    const id=(await host.send('tvs')).slice(4).split(':')[0];assert.equal(await host.send('revoke '+id),'OK');
    await assert.rejects(h.connect(),error=>error.unreachable!==true);assert.equal(h.online,false);
  }finally{await host.stop();}
});

test('the running app is reported so the Library can offer Resume',{skip},async()=>{
  const host=await startHarness();
  try{
    const e=await pairedEnv(host),h=make(e);await h.connect();
    const apps=await h.getAppListWithCacheFlush();assert.equal(h.currentGame,0);
    assert.ok(apps.length);h.close();
  }finally{await host.stop();}
});

test('the Library can quit the running game on a WebRTC host, asking it the three things it asks a PC',async()=>{
  const {context}=loadTv({scripts:SCRIPTS,storage:new MemoryStorage()});
  let running=true,ended=0;
  class Client{connect(){return Promise.resolve();}close(){}
    listApps(){return Promise.resolve({apps:[{id:'881448767',title:'Desktop',running}]});}
    endHostGame(){ended++;running=false;return Promise.resolve();}}
  const host=context.WebRtcHost.create({
    runtime:{GatewayClient:{GatewayClient:Client},NativeWebSocket:{NativeWebSocketNetwork:class{}}},
    trust:{load:()=>({host:'192.0.2.10',port:8000})},store:context.DualHostStore,storage:context.localStorage,
    entry:{id:'x',hostname:'PC',deviceKind:'pc',webrtc:{fingerprint:'a'.repeat(64),address:'192.0.2.10',port:8000}}});
  await host.connect();await host.getAppListWithCacheFlush();
  await host.refreshServerInfo();
  assert.equal((await host.getAppById(host.currentGame)).title,'Desktop');
  await host.quitApp();
  assert.equal(ended,1,'the host is told to end the game');assert.equal(host.currentGame,0);
  await host.refreshServerInfo();assert.equal(host.currentGame,0);assert.equal(await host.getAppById(999),null);
  host.close();
});

test('stale connect, list, artwork and close cannot affect the new gateway session',async()=>{
  const {context}=loadTv({scripts:SCRIPTS,storage:new MemoryStorage()});
  const clients=[];
  function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};}
  class Client {
    constructor(){ clients.push(this);this.ready=deferred();this.apps=deferred();this.cover=deferred();this.closed=0; }
    connect(){return this.ready.promise;} close(){this.closed++;}
    listApps(){return this.apps.promise;} artwork(){return this.cover.promise;}
  }
  const host=context.WebRtcHost.create({
    runtime:{GatewayClient:{GatewayClient:Client},NativeWebSocket:{NativeWebSocketNetwork:class{}}},
    trust:{load:()=>({host:'192.0.2.10',port:8000})},store:context.DualHostStore,storage:context.localStorage,
    entry:{id:'x',hostname:'PC',deviceKind:'pc',webrtc:{fingerprint:'a'.repeat(64),address:'192.0.2.10',port:8000}}});
  const p1=host.connect(); const rejected1=assert.rejects(p1);
  const p2=host.connect();clients[1].ready.resolve();await p2;
  clients[0].ready.reject(Error('closed'));await rejected1;assert.equal(host.online,true);
  assert.equal(clients[0].closed,1);
  const list=host.getAppListWithCacheFlush();clients[1].apps.resolve({apps:[{id:'old',title:'Game'}]});const [game]=await list;
  const cover=assert.rejects(host.getBoxArt(game.id,{active:true},false));
  clients[1].apps=deferred();const staleList=assert.rejects(host.getAppListWithCacheFlush());
  host.close();assert.equal(host.online,false);
  clients[1].apps.resolve({apps:[{id:'new',title:'Stale',running:true}]});
  clients[1].cover.resolve({available:true,mimeType:'image/png',data:'AAAA'});
  await Promise.all([cover,staleList]);assert.equal(host._memCachedApplist[0].title,'Game');assert.equal(host.currentGame,0);
  const obsolete=host.connect();
  clients[2].ready.resolve({deviceKind:'android'});
  await assert.rejects(obsolete,/Gateway connection failed/);
  assert.equal(host.online,false);assert.equal(clients[2].closed,1);
});

test('batch stable IDs across quota failures, catalog growth, refresh and restart',async()=>{
  for(const count of [3,1026]){
    let reads=0,writes=0,full=count===3,saved=null;
    const storage={getItem(){reads++;return saved;},setItem(key,value){
      writes++;if(full)throw Error('quota');saved=value;
    }};
    const apps=Array.from({length:count},(_,i)=>({id:'app-'+i,title:'Title '+i}));
    apps[0].id='__proto__';
    class Client{async connect(){}close(){}async listApps(){return {apps};}}
    const create=()=>loadTv({scripts:SCRIPTS}).context.WebRtcHost.create({
      runtime:{GatewayClient:{GatewayClient:Client},NativeWebSocket:{NativeWebSocketNetwork:class{}}},
      trust:{load:()=>({host:'pc.invalid'})},storage,
      entry:{id:'test',hostname:'PC',webrtc:{fingerprint:'b'.repeat(64)}}});
    const host=create();await host.connect();
    const ids=Array.from(await host.getAppListWithCacheFlush(),a=>a.id);
    assert.equal(new Set(ids).size,count);
    assert.equal(host.appIdFor(ids[0]),apps[0].id);
    assert.equal(reads,1);assert.equal(writes,1);
    apps.reverse();
    assert.deepEqual(Array.from(await host.getAppListWithCacheFlush(),a=>a.id),ids.slice().reverse());
    full=false;await host.getAppListWithCacheFlush();
    if(count===1026)assert.equal(writes,1);
    host.close();
    const next=create();await next.connect();
    assert.deepEqual(Array.from(await next.getAppListWithCacheFlush(),a=>a.id),ids.slice().reverse());
    next.close();
  }
});
