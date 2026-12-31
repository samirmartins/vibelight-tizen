// The TV's own code against the PC gateway itself (the C++ program, on Linux, with its built-in test media source), not a
// stand-in: the greeting, pairing with the gateway's real approval window, the games list and the media offer that the TV
// checks. Run by build-tools/webrtc-fixture/gateway-acceptance.sh, which starts the gateway and clicks the approval.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadTv} from './helpers/tv-env.mjs';
import {FakeDocument,pairingPage} from './helpers/fake-dom.mjs';

const port=Number(process.env.VL_GATEWAY_PORT||0);
const skip=!port&&'needs a running gateway (build-tools/webrtc-fixture/gateway-acceptance.sh)';
const SCRIPTS=['platform/dual-host-store.js','platform/webrtc-pairing.js','platform/webrtc-host.js'];
const until=async(check,what,ms=15000)=>{const end=Date.now()+ms;while(Date.now()<end){if(check())return;await new Promise(r=>setTimeout(r,20));}assert.fail('timed out waiting for '+what);};

test('the gateway greets with its fingerprint, its kind and its name',{skip},async()=>{
  const {context}=loadTv({scripts:SCRIPTS}),rt=context.VibeLightWebRtc;
  const hello=await new rt.NativeWebSocket.NativeWebSocketNetwork().request('probe',{host:'127.0.0.1',port});
  assert.match(hello.fingerprint,/^[0-9a-f]{64}$/);assert.equal(hello.deviceKind,'pc');
  assert.ok(hello.name&&hello.name.length>0,'a PC card can be named before any credential exists');
});

test('pair, list games and recover the media session after stop and disconnect',{skip,timeout:90000},async t=>{
  const {context}=loadTv({scripts:SCRIPTS}),rt=context.VibeLightWebRtc;
  const trust=new rt.TrustStore.TrustStore(context.localStorage),shown=[];
  const ui={probing(){},compare(info,go){shown.push(info);go();},connecting(){},code(c){shown.push(c);},paired(){},failed(code){shown.push('failed:'+code);},close(){}};
  const flow=context.WebRtcPairing.create({runtime:rt,store:context.DualHostStore,trust,ui,canPair:()=>true});
  const result=await flow.pair({address:'127.0.0.1',port});
  assert.equal(result.status,'paired',JSON.stringify(shown));
  const card=context.DualHostStore.list()[0];
  assert.equal(card.deviceKind,'pc');assert.equal(card.badge,'WebRTC');assert.ok(card.hostname.length>0);
  assert.ok(trust.load(card.webrtc.fingerprint));

  const host=context.WebRtcHost.create({runtime:rt,trust,store:context.DualHostStore,storage:context.localStorage,entry:card});
  t.after(()=>host.close());
  await host.connect();
  const apps=await host.getAppListWithCacheFlush();
  assert.deepEqual(Array.from(apps.map(a=>a.title)),['Test Media']);
  assert.ok(Number.isInteger(apps[0].id)&&apps[0].id>0);
  await assert.rejects(host.getBoxArt(apps[0].id,{active:true},false,false),'the test source has no cover');

  // The offer the TV would receive, judged by the TV's own verifier.
  const gateway=host.gateway(),messages=[];
  gateway.subscribe(m=>messages.push(m));
  const catalog=await gateway.listApps();
  assert.equal(catalog.sourceId,'test-source');
  assert.deepEqual(JSON.parse(JSON.stringify(catalog.apps)),[
    {id:'test',title:'Test Media',artworkAvailable:false,running:false}
  ]);
  await gateway.send({version:1,type:'get-app-artwork',appId:'test'});
  await until(()=>messages.some(m=>m.type==='app-artwork'),'legacy artwork response');
  assert.equal(messages.find(m=>m.type==='app-artwork').available,false);
  const settings={...rt.Preferences.defaults,width:1920,height:1080,fps:60,codec:'h264',bitrateKbps:20000,audioChannels:2,hdr:false};
  await gateway.start(host.appIdFor(apps[0].id),settings);
  await until(()=>messages.some(m=>m.type==='offer'),'the gateway\'s offer');
  const offer=messages.find(m=>m.type==='offer');
  assert.ok(Number.isSafeInteger(offer.sessionId)&&offer.sessionId>0);
  assert.doesNotThrow(()=>rt.MediaNegotiation.verifyMediaSdp(offer.sdp,settings,{offer:true}),'the TV accepts the gateway\'s media offer');
  await gateway.disconnectStream();
  await until(()=>messages.some(m=>m.type==='session-status'&&m.state==='idle'),'the end of the session');
  // A late answer from the old offer must not cancel the replacement session.
  messages.length=0;
  await gateway.start('test',settings);
  await until(()=>messages.some(m=>m.type==='offer'),'replacement offer');
  const replacement=messages.find(m=>m.type==='offer');
  assert.notEqual(replacement.sessionId,offer.sessionId);
  await gateway.send({version:1,type:'answer',sessionId:offer.sessionId,sdp:'stale'});
  await gateway.send({version:1,type:'candidate',sessionId:offer.sessionId,candidate:'stale',mid:'0'});
  await gateway.listApps(); // Ordered response after the two stale messages.
  assert.ok(!messages.some(m=>m.type==='error'||m.state==='error'));

  // Drop the socket during negotiation. The next authenticated client can take
  // ownership only after the old connection's media thread and lease are gone.
  host.close();
  await host.connect();
  const next=host.gateway(),events=[];
  next.subscribe(m=>events.push(m));
  await next.start('test',settings);
  await until(()=>events.some(m=>m.type==='offer'),'offer after reconnect');
  assert.notEqual(events.find(m=>m.type==='offer').sessionId,replacement.sessionId);
  await Promise.all([next.disconnectStream(),next.disconnectStream()]);
  await until(()=>events.filter(m=>m.type==='session-status'&&m.state==='idle').length===2,
    'both stop requests acknowledged');
  assert.equal(events.filter(m=>m.state==='stopping').length,1);
  assert.equal(next.gatewayStatus.sessionActive,false);
});

test('the gateway refuses a TV that was never paired',{skip},async()=>{
  const {context}=loadTv({scripts:SCRIPTS}),rt=context.VibeLightWebRtc;
  const gateway=new rt.GatewayClient.GatewayClient(new rt.NativeWebSocket.NativeWebSocketNetwork());
  const hello=await new rt.NativeWebSocket.NativeWebSocketNetwork().request('probe',{host:'127.0.0.1',port});
  await assert.rejects(gateway.connect({host:'127.0.0.1',port,fingerprint:hello.fingerprint,deviceId:'1'.repeat(32),token:'2'.repeat(64)}));
  gateway.close();
});
