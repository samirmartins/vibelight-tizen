// The TV's glue (platform/webrtc-bridge.js) over a small DOM: the pairing dialog, the mode selector, Add Host routing,
// the cards of WebRTC hosts and their menus, with the real engine and, where it matters, the real phone-side host.
import test from 'node:test';
import assert from 'node:assert/strict';
import {loadTv,MemoryStorage} from './helpers/tv-env.mjs';
import {FakeDocument,pairingPage} from './helpers/fake-dom.mjs';
import {harnessAvailable,startHarness} from './helpers/harness.mjs';

const skip=!harnessAvailable&&'needs the android-host/core harness';
const SCRIPTS=['platform/dual-host-store.js','platform/dual-pairing.js','platform/webrtc-pairing.js','platform/webrtc-host.js','platform/webrtc-session.js','platform/transport-router.js','platform/webrtc-bridge.js'];
const FP1='a'.repeat(64),FP2='b'.repeat(64);
const PT={'Continue':'Continuar','Cancel':'Cancelar','WASM (Default)':'WASM (Padrão)','Both (WASM + WebRTC)':'Ambos (WASM + WebRTC)'};
const tick=(ms=0)=>new Promise(r=>setTimeout(r,ms));
async function until(check,what,ms=8000){const end=Date.now()+ms;while(Date.now()<end){if(check())return;await tick(10);}assert.fail('timed out waiting for '+what);}

function tv({translate=false,storage=new MemoryStorage(),inGame=false}={}){
  const doc=new FakeDocument(),page=pairingPage(doc),snacks=[];
  const globals={document:doc,isInGame:inGame,snackbarLogLong:t=>snacks.push(t),snackbarLog:t=>snacks.push(t),
    MenuI18n:translate?{text:s=>PT[s]||s}:undefined};
  const {context}=loadTv({scripts:SCRIPTS,globals,storage});
  return {doc,page,snacks,context,bridge:context.WebRtcBridge,store:context.DualHostStore,storage,
    dialogTexts:()=>page.dialog.texts(),buttons:()=>page.dialog.querySelectorAll('button'),
    button:label=>page.dialog.querySelectorAll('button').find(b=>b.textContent===label),
    trust:()=>new context.VibeLightWebRtc.TrustStore.TrustStore(context.localStorage)};
}

test('loading the bridge changes nothing: no sockets, no timers, no cards',()=>{
  const t=tv();assert.equal(t.page.dialog.open,false);assert.equal(t.doc.getElementById('host-grid').children.length,0);
  for(const name of ['probeForAddHost','routeAddHost','pairWebRtc','renderStoredWebRtcHosts','extraHostMenuActions','menuActionsFor','decorateHostCard','enabled'])
    assert.equal(typeof t.bridge[name],'function',name);
  assert.equal(t.bridge.enabled(),true);
});

test('the mode selector lists WASM first and recommended, then WebRTC, then both, in the owner\'s language, focusing the first',()=>{
  const t=tv({translate:true});let chosen=null;
  t.bridge.openDualModeDialog({address:'192.0.2.10',hostname:'Gaming PC',hasWasm:true,hasWebRtc:true},{onWasm:()=>chosen='wasm',onWebRtc:()=>chosen='webrtc',onBoth:()=>chosen='both'});
  assert.equal(t.page.dialog.open,true);
  assert.deepEqual(t.buttons().map(b=>b.textContent),['WASM (Padrão)','WebRTC','Ambos (WASM + WebRTC)','Cancelar']);
  assert.equal(t.doc.activeElement,t.buttons()[0]);
  t.buttons()[2].click();assert.equal(chosen,'both');assert.equal(t.page.dialog.open,false);
});

test('Add Host: a PC that only answers WASM goes straight to WASM pairing, with no extra step',async()=>{
  const t=tv();const calls=[];
  await t.bridge.routeAddHost({address:'192.0.2.10',wasmOk:true,rtc:null,startWasm:()=>{calls.push('wasm');return Promise.resolve({serverUid:'u'});}});
  assert.deepEqual(calls,['wasm']);assert.equal(t.page.dialog.open,false);
});

test('Add Host: nothing answers, so the caller is told and no dialog opens',async()=>{
  const t=tv();let none=0;
  await t.bridge.routeAddHost({address:'192.0.2.10',wasmOk:false,rtc:null,startWasm:()=>assert.fail('no WASM host'),onNone:()=>none++});
  assert.equal(none,1);assert.equal(t.page.dialog.open,false);
});

test('Add Host: a host that answers both asks which to pair; "Both" pairs WASM first and keeps it if WebRTC fails',async()=>{
  const t=tv();const order=[];
  const rtc={address:'192.0.2.10',port:8000,fingerprint:FP1,deviceKind:'pc',name:'Gaming PC'};
  // WebRTC pairing is replaced by a refusal; WASM pairs.
  t.bridge.__setFlowForTest({pair:async()=>{order.push('webrtc');return {status:'failed',code:'pairing-denied'};},cancel(){}});
  const done=t.bridge.routeAddHost({address:'192.0.2.10',wasmOk:true,rtc,startWasm:()=>{order.push('wasm');return Promise.resolve({serverUid:'u'});}});
  await until(()=>t.button('Both (WASM + WebRTC)'),'the selector');
  t.button('Both (WASM + WebRTC)').click();
  const outcome=await done;
  assert.deepEqual(order,['wasm','webrtc']);assert.equal(outcome.status,'wasm-only');assert.equal(outcome.code,'pairing-denied');
  assert.ok(t.snacks.some(s=>/WebRTC/.test(s)&&/declined/i.test(s)),'the owner is told WASM stays paired and why WebRTC did not: '+t.snacks.join('|'));
});

test('Add Host: only WebRTC answers (a phone): pairing opens directly',async()=>{
  const t=tv();let target=null;
  t.bridge.__setFlowForTest({pair:async x=>{target=x;return {status:'paired',record:{}};},cancel(){}});
  await t.bridge.routeAddHost({address:'192.0.2.25',wasmOk:false,rtc:{address:'192.0.2.25',port:8000,fingerprint:FP2,deviceKind:'android',name:'Pixel 8'},startWasm:()=>assert.fail('no WASM here')});
  assert.equal(target.address,'192.0.2.25');assert.equal(target.port,8000);assert.equal(target.name,'Pixel 8');
});

test('cards: a WebRTC-only host gets a card made like a PC card (menu button, status icon, badge), once, and loses it when removed',()=>{
  const t=tv();
  t.store.upsertWebRtc({fingerprint:FP2,hostname:'Pixel 8',address:'192.0.2.25',port:8000,deviceKind:'android',paired:true});
  t.bridge.renderStoredWebRtcHosts({hasCredential:()=>true});t.bridge.renderStoredWebRtcHosts({hasCredential:()=>true});
  const grid=t.doc.getElementById('host-grid'),cards=grid.querySelectorAll('.host-container');
  assert.equal(cards.length,1);const card=cards[0];
  assert.equal(card.getAttribute('role'),'link');assert.equal(card.tabIndex,0);assert.equal(card.getAttribute('aria-label'),'Pixel 8');
  assert.ok(card.querySelector('.host-menu')&&card.querySelector('.host-center-icon')&&card.querySelector('.host-transport-tag'));
  assert.deepEqual(card.querySelectorAll('.host-transport-label').map(label=>label.textContent),['Android','WebRTC']);assert.equal(card.querySelector('.host-text').textContent,'Pixel 8');
  t.store.removeHost(t.store.list()[0].id);t.bridge.renderStoredWebRtcHosts({hasCredential:()=>true});
  assert.equal(grid.querySelectorAll('.host-container').length,0,'a removed host leaves no card');
});

test('cards: a PC that also has WASM keeps its single WASM card; only its badge says WebRTC too',()=>{
  const t=tv();
  const wasmCard=t.doc.page('div','host-container-uid1',t.doc.getElementById('host-grid'));wasmCard.className='host-container';
  const title=t.doc.createElement('div');title.className='host-title';wasmCard.appendChild(title);
  t.store.upsertWasm({serverUid:'uid1',hostname:'PC',address:'192.0.2.10',paired:true});
  t.store.upsertWebRtc({fingerprint:FP1,hostname:'PC',address:'192.0.2.10',port:8000,deviceKind:'pc',paired:true,wasmUid:'uid1'});
  t.bridge.renderStoredWebRtcHosts({hasCredential:()=>true});
  assert.equal(t.doc.getElementById('host-grid').querySelectorAll('.host-container').length,1);
  assert.deepEqual(title.querySelectorAll('.host-transport-label').map(label=>label.textContent),['WASM','WebRTC']);
});

test('start-up forgets a WebRTC host whose credential is gone, instead of showing a card that cannot connect',()=>{
  const t=tv();
  t.store.upsertWebRtc({fingerprint:FP2,hostname:'Pixel 8',address:'192.0.2.25',port:8000,deviceKind:'android',paired:true});
  t.bridge.renderStoredWebRtcHosts(); // asks the engine's trust store, which holds nothing
  assert.equal(t.store.list().length,0);assert.equal(t.doc.getElementById('host-grid').querySelectorAll('.host-container').length,0);
});

test('forgetting a host also forgets its credential in the engine\'s trust store (the dead-code scan found nobody wired this)',()=>{
  const t=tv();
  t.store.upsertWebRtc({fingerprint:FP2,hostname:'Pixel 8',address:'192.0.2.25',port:8000,deviceKind:'android',paired:true});
  t.trust().save({host:'192.0.2.25',port:8000,fingerprint:FP2,deviceId:'e'.repeat(32),token:'f'.repeat(64)});
  t.bridge.renderStoredWebRtcHosts(); // the bridge connects the two lists when it first looks at them
  t.bridge.menuActionsFor(t.store.list()[0])[1].action();
  assert.equal(t.store.list().length,0);assert.equal(t.trust().load(FP2),null,'the token must not outlive the host');
  // and so for Remove WebRTC on a PC that also has WASM, and for Delete all hosts
  t.trust().save({host:'192.0.2.10',port:8000,fingerprint:FP1,deviceId:'e'.repeat(32),token:'f'.repeat(64)});
  t.store.upsertWasm({serverUid:'uid1',hostname:'PC',address:'192.0.2.10',paired:true});
  t.store.upsertWebRtc({fingerprint:FP1,hostname:'PC',address:'192.0.2.10',port:8000,deviceKind:'pc',paired:true,wasmUid:'uid1'});
  t.bridge.extraHostMenuActions({serverUid:'uid1',hostname:'PC',address:'192.0.2.10'})[1].action();
  assert.equal(t.trust().load(FP1),null);
  t.trust().save({host:'192.0.2.25',port:8000,fingerprint:FP2,deviceId:'e'.repeat(32),token:'f'.repeat(64)});
  t.store.upsertWebRtc({fingerprint:FP2,hostname:'Pixel 8',address:'192.0.2.25',port:8000,deviceKind:'android',paired:true});
  t.bridge.onAllHostsRemoved();assert.equal(t.trust().load(FP2),null);
});

test('menus: a WebRTC-only host can be opened and forgotten; a PC with only WASM is offered WebRTC sync',()=>{
  const t=tv();
  t.store.upsertWebRtc({fingerprint:FP2,hostname:'Pixel 8',address:'192.0.2.25',port:8000,deviceKind:'android',paired:true});
  const rtcOnly=t.bridge.menuActionsFor(t.store.list()[0]);
  assert.deepEqual(Array.from(rtcOnly.map(a=>a.text)),['Open via WebRTC','Forget this host']);
  rtcOnly[1].action();assert.equal(t.store.list().length,0);
  const wasm={serverUid:'uid1',hostname:'PC',address:'192.0.2.10'};
  assert.deepEqual(Array.from(t.bridge.extraHostMenuActions(wasm).map(a=>a.text)),['Add WebRTC sync']);
  t.store.upsertWasm({serverUid:'uid1',hostname:'PC',address:'192.0.2.10',paired:true});
  t.store.upsertWebRtc({fingerprint:FP1,hostname:'PC',address:'192.0.2.10',port:8000,deviceKind:'pc',paired:true,wasmUid:'uid1'});
  assert.deepEqual(Array.from(t.bridge.extraHostMenuActions(wasm).map(a=>a.text)),['Open via WebRTC','Remove WebRTC']);
});

test('Find PCs: a gateway nobody paired yet shows up as a card that starts pairing; paired ones are not duplicated',async()=>{
  const t=tv();let paired=null;
  t.bridge.__setFlowForTest({pair:async x=>{paired=x;return {status:'cancelled'};},cancel(){}});
  const found=[{host:'192.168.50.25',port:8000,name:'Pixel 8',deviceKind:'android',fingerprint:FP2}];
  const network={request:()=>Promise.resolve({hosts:found,complete:true}),close(){}};
  assert.equal(await t.bridge.discoverGateways({network,networkInfo:async()=>({ip:'192.168.50.9',mask:'255.255.255.0'})}),1);
  const card=t.doc.getElementById('host-grid').querySelector('.webrtc-found-card');
  assert.ok(card);assert.equal(card.querySelector('.host-text').textContent,'Pixel 8');
  assert.deepEqual(card.querySelectorAll('.host-transport-label').map(label=>label.textContent),['Android','WebRTC']);
  card.click();assert.deepEqual({address:paired.address,port:paired.port,name:paired.name},{address:'192.168.50.25',port:8000,name:'Pixel 8'});
  // once paired, the same gateway is "known": no new card, but a changed address is followed
  t.store.upsertWebRtc({fingerprint:FP2,hostname:'Pixel 8',address:'192.168.50.20',port:8000,deviceKind:'android',paired:true});
  t.trust().save({host:'192.168.50.20',port:8000,fingerprint:FP2,deviceId:'e'.repeat(32),token:'f'.repeat(64)});
  assert.equal(await t.bridge.discoverGateways({network,networkInfo:async()=>({ip:'192.168.50.9',mask:'255.255.255.0'})}),0);
  assert.equal(t.doc.getElementById('host-grid').querySelectorAll('.webrtc-found-card').length,0);
  assert.equal(t.store.list()[0].address,'192.168.50.25','the card follows the host to its new address');
  assert.equal(t.trust().load(FP2).host,'192.168.50.25','and so does the credential, unchanged otherwise');assert.equal(t.trust().load(FP2).token,'f'.repeat(64));
});

test('pairing from a found card: the selection moves to the new card and stays visible',async()=>{
  const t=tv();const view={index:0};
  t.context.Views={Hosts:{view}};t.context.Navigation={isCurrent:v=>v===t.context.Views.Hosts,push(){},pop(){}};
  const grid=t.doc.getElementById('host-grid');
  const other=t.doc.createElement('div');other.id='host-container-u1';other.className='host-container';grid.appendChild(other);
  t.bridge.__setFlowForTest({cancel(){},pair:async()=>{
    const record=t.store.upsertWebRtc({fingerprint:FP2,hostname:'Pixel 8',address:'192.168.50.25',port:8000,deviceKind:'android',paired:true});
    t.trust().save({host:'192.168.50.25',port:8000,fingerprint:FP2,deviceId:'e'.repeat(32),token:'f'.repeat(64)});
    return {status:'paired',record};
  }});
  const found=[{host:'192.168.50.25',port:8000,name:'Pixel 8',deviceKind:'android',fingerprint:FP2}];
  await t.bridge.discoverGateways({network:{request:()=>Promise.resolve({hosts:found,complete:true}),close(){}},networkInfo:async()=>({ip:'192.168.50.9',mask:'255.255.255.0'})});
  const card=grid.querySelector('.webrtc-found-card');view.index=grid.children.indexOf(card);card.classList.add('hovered');
  card.click();await tick(30);
  const selected=grid.children[view.index];
  assert.equal(selected.id,'host-container-rtc-'+FP2.slice(0,16),'OK would open the card just paired');
  assert.ok(selected.classList.contains('hovered'),'and the owner can see which one that is');
  assert.equal(grid.children.filter(c=>c.classList.contains('hovered')).length,1);
});

test('Find PCs: no network information means no scan and no cards, never a guess',async()=>{
  const t=tv();
  const network={request(){assert.fail('must not scan');},close(){}};
  assert.equal(await t.bridge.discoverGateways({network,networkInfo:async()=>{throw new Error('no network');}}),0);
});

test('Find PCs uses the active Tizen interface when the Samsung API cannot read its mask',async()=>{
  const t=tv();
  t.context.webapis={network:{getIp:()=> '192.168.50.9',getSubnetMask(){throw Error('unavailable');}}};
  t.context.tizen={systeminfo:{getPropertyValue(kind,done){
    done(kind==='ETHERNET_NETWORK'?{ipAddress:'192.168.50.9',subnetMask:'255.255.255.0'}:null);
  }}};
  let request;
  const network={request(action,payload){
    request={action,ip:payload.ip,mask:payload.mask,ports:Array.from(payload.ports)};
    return Promise.resolve({hosts:[{host:'192.168.50.25',port:8000,name:'Gateway',fingerprint:FP2}]});
  },close(){}};
  assert.equal(await t.bridge.discoverGateways({network}),1);
  assert.deepEqual(request,{action:'discover',ip:'192.168.50.9',mask:'255.255.255.0',ports:[8000]});
});

test('Find PCs can cancel an outstanding WebRTC search without displaying late results',async()=>{
  const t=tv();
  let reply;
  let closes=0;
  const network={request:()=>new Promise(resolve=>{reply=resolve;}),close(){closes++;}};
  const pending=t.bridge.discoverGateways({network,networkInfo:async()=>({ip:'192.168.50.9',mask:'255.255.255.0'})});
  await until(()=>reply,'the gateway request');
  const before=closes;
  t.bridge.cancelDiscovery();
  assert.equal(closes,before+1);
  reply({hosts:[{host:'192.168.50.25',port:8000,name:'Gateway',fingerprint:FP2}]});
  assert.equal(await pending,0);
  assert.equal(t.doc.getElementById('host-grid').children.length,0);
});

test('settings only WASM honours are marked while a WebRTC host is open, and unmarked after',()=>{
  const t=tv();for(const id of ['framePacingMenu','gameModeMenu','audioJitterMenu'])t.doc.page('div',id);
  const notes=()=>t.doc.querySelectorAll('.wasm-only-setting-note').length;
  t.context.TransportRouter.setHost({id:'h',defaultTransport:'webrtc',canSwitch:false},'webrtc');assert.equal(notes(),3);
  t.context.TransportRouter.setHost({id:'h',defaultTransport:'webrtc',canSwitch:false},'webrtc');assert.equal(notes(),3,'not added twice');
  t.context.TransportRouter.clearHost();assert.equal(notes(),0);
});

test('the badge of a PC with both protocols switches the Library to the other one, and does nothing for a PC with one',async()=>{
  const t=tv(),calls=[];
  const badge=t.doc.page('span','transportBadge');t.doc.page('span','transportBadgeLabel',badge);
  const opened=[];
  t.context.hosts={uid1:{serverUid:'uid1',hostname:'PC'}};
  t.context.showApps=host=>{opened.push(host.serverUid);return Promise.resolve();};
  t.context.ConsoleLibrary={open(host){opened.push(host.serverUid);return Promise.resolve();},visible:()=>false,suspend(){}};
  t.store.upsertWasm({serverUid:'uid1',hostname:'PC',address:'192.0.2.10',paired:true});
  t.store.upsertWebRtc({fingerprint:FP1,hostname:'PC',address:'192.0.2.10',port:8000,deviceKind:'pc',paired:true,wasmUid:'uid1'});
  const card=t.store.list()[0];
  t.bridge.renderStoredWebRtcHosts({hasCredential:()=>true});
  t.context.TransportRouter.setHost(card,'wasm');
  badge.click();await tick(20);
  assert.ok(opened.some(uid=>/^rtc-/.test(uid)),'from WASM it opens the WebRTC library: '+opened.join(','));
  opened.length=0;t.context.TransportRouter.setHost(card,'webrtc');
  badge.click();await tick(20);assert.deepEqual(Array.from(opened),['uid1'],'from WebRTC it opens the WASM library of the same PC');
  opened.length=0;t.context.TransportRouter.setHost({...card,canSwitch:false},'wasm');
  badge.click();await tick(20);assert.equal(opened.length,0);
});

// The parts of index.js and the Library the bridge drives while a stream owns the screen, as recording stand-ins.
function appShell(t,calls){
  const g=t.context;
  g.ConsoleLibrary={open(host){calls.push('library-open:'+host.hostname);g.__libraryHost=host;return Promise.resolve();},suspend(){calls.push('library-suspend');},visible:()=>true};
  g.Navigation={push(){calls.push('nav-push');},switch(){},change(){},stop(){calls.push('nav-stop');},start(){calls.push('nav-start');}};
  g.Views={Apps:{}};g.isDialogOpen=false;
  g.showApps=host=>g.ConsoleLibrary.open(host);
  g.showAppsMode=()=>{calls.push('apps-mode');g.isInGame=false;g.Navigation.start();};
  g.currentStreamSettings=()=>({resolution:'1920:1080',frameRate:'60',bitrate:20,codec:'H264',hdr:false,audio:'Stereo'});
  g.Controller={stopWatching(){calls.push('pads-stop');},startWatching(){}};
  g.stopPollingHosts=()=>calls.push('polling-stop');
  const video=t.doc.page('video','webrtcVideo');video.hidden=true;video.pause=()=>{};
  t.doc.page('div','main-header');t.doc.page('div','main-content');
}

test('opening a WebRTC card opens the Library on a host shaped like a PC; not during a game or a dialog',{skip},async()=>{
  const host=await startHarness();
  try{
    await host.send('open-pairing');await host.send('auto approve');
    const t=tv(),calls=[];appShell(t,calls);
    const paired=t.bridge.pairWebRtc({address:'127.0.0.1',port:host.port});
    await until(()=>t.button('Continue'),'the comparison screen');t.button('Continue').click();await paired;
    const card=t.store.list()[0];
    assert.equal(await t.bridge.openWebRtcLibrary(card),true);
    const opened=t.context.__libraryHost;
    assert.equal(opened.external,true);assert.equal(opened.hostname,'Harness Phone');assert.equal(opened.paired,true);
    assert.deepEqual(calls,['nav-push','library-open:Harness Phone']);
    t.context.isInGame=true;assert.equal(await t.bridge.openWebRtcLibrary(card),false,'not while a game runs');
    t.context.isInGame=false;t.context.isDialogOpen=true;assert.equal(await t.bridge.openWebRtcLibrary(card),false,'not under a dialog');
  }finally{await host.stop();}
});

test('an Android setting outside the advertised profile is refused without leaving the Library',{skip},async()=>{
  const host=await startHarness();
  try{
    await host.send('open-pairing');await host.send('auto approve');
    const t=tv(),calls=[];appShell(t,calls);
    const paired=t.bridge.pairWebRtc({address:'127.0.0.1',port:host.port});
    await until(()=>t.button('Continue'),'the comparison screen');t.button('Continue').click();await paired;
    await t.bridge.openWebRtcLibrary(t.store.list()[0]);
    const opened=t.context.__libraryHost;await opened.connect();const apps=await opened.getAppListWithCacheFlush();
    calls.length=0;
    // 4K is not advertised by the phone-side host: the Library remains present and no stream is requested.
    t.context.currentStreamSettings=()=>({resolution:'3840:2160',frameRate:'60',bitrate:80,codec:'H264',hdr:false,audio:'Stereo'});
    const started=await opened.play(apps[0].id,true);
    assert.equal(started.status,'failed');assert.match(started.problem,/resolution/i);
    assert.equal(calls.includes('library-suspend'),false);
    assert.equal(calls.includes('nav-stop'),false);
    assert.equal(t.context.isInGame,false);
    assert.ok(t.snacks.some(message=>/resolution/i.test(message)));
    assert.equal(host.events.filter(event=>event.startsWith('START')).length,0);
    opened.close();
  }finally{await host.stop();}
});

test('Play with a setting the engine cannot send names it and starts nothing',{skip},async()=>{
  const host=await startHarness();
  try{
    await host.send('open-pairing');await host.send('auto approve');
    const t=tv(),calls=[];appShell(t,calls);
    const paired=t.bridge.pairWebRtc({address:'127.0.0.1',port:host.port});
    await until(()=>t.button('Continue'),'the comparison screen');t.button('Continue').click();await paired;
    await t.bridge.openWebRtcLibrary(t.store.list()[0]);
    const opened=t.context.__libraryHost;await opened.connect();const apps=await opened.getAppListWithCacheFlush();
    t.context.currentStreamSettings=()=>({resolution:'1920:1080',frameRate:'120',bitrate:20,codec:'H264',hdr:false,audio:'Stereo'});
    calls.length=0;
    const result=await opened.play(apps[0].id,true);
    assert.equal(result.status,'failed');assert.equal(result.problem,'frame rate');
    assert.deepEqual(calls,[],'the Library never gave up the screen: '+calls.join(','));assert.equal(t.context.isInGame,false);
    assert.ok(t.snacks.some(s=>/frame rate/.test(s)&&/Settings/.test(s)),t.snacks.join('|'));
    assert.equal(host.events.filter(e=>e.startsWith('START')).length,0);
  }finally{await host.stop();}
});

// ---- with the real phone-side host ------------------------------------------------------------------------------
test('pairing for real: approval shows the phone card and its library opens without pairing again',{skip},async()=>{
  const host=await startHarness();
  try{
    await host.send('open-pairing');await host.send('auto approve');
    const t=tv({translate:true});appShell(t,[]);
    const paired=t.bridge.pairWebRtc({address:'127.0.0.1',port:host.port});
    await until(()=>t.button('Continuar'),'the comparison screen');
    const groups=t.page.dialog.querySelectorAll('.pairing-fingerprint-group');
    assert.equal(groups.length,16);assert.ok(groups.every(g=>/^[0-9a-f]{4}$/.test(g.textContent)));
    assert.ok(t.dialogTexts().some(x=>x.includes('Harness Phone')),'the host is named');
    t.button('Continuar').click();
    const result=await paired;
    assert.equal(result.status,'paired');assert.equal(t.page.dialog.open,false);
    const card=t.doc.getElementById('host-grid').querySelector('.host-container');
    assert.equal(card.querySelector('.host-text').textContent,'Harness Phone');
    assert.deepEqual(card.querySelectorAll('.host-transport-label').map(label=>label.textContent),['Android','WebRTC']);
    assert.ok(t.trust().load(t.store.list()[0].webrtc.fingerprint));assert.equal(await host.settle(0),0);
    card.click();
    const firstLibrary=t.context.__libraryHost;
    await firstLibrary.connect();
    const apps=await firstLibrary.getAppListWithCacheFlush();
    assert.ok(apps.length>0,'the authenticated library contains apps');
    firstLibrary.close();
    const reopened=tv({storage:t.storage});appShell(reopened,[]);
    reopened.bridge.renderStoredWebRtcHosts();
    reopened.doc.getElementById('host-grid').querySelector('.host-container').click();
    const savedLibrary=reopened.context.__libraryHost;
    await savedLibrary.connect();
    assert.deepEqual(Array.from(await savedLibrary.getAppListWithCacheFlush(),app=>app.title),Array.from(apps,app=>app.title));
    savedLibrary.close();
  }finally{await host.stop();}
});

test('cancelling on the comparison screen closes the dialog and keeps nothing',{skip},async()=>{
  const host=await startHarness();
  try{
    await host.send('open-pairing');
    const t=tv();const paired=t.bridge.pairWebRtc({address:'127.0.0.1',port:host.port});
    await until(()=>t.button('Cancel'),'the comparison screen');t.button('Cancel').click();
    assert.equal((await paired).status,'cancelled');assert.equal(t.page.dialog.open,false);assert.equal(t.store.list().length,0);
    assert.equal(host.events.filter(e=>e.startsWith('PROMPT')).length,0,'the owner of the host was never bothered');
  }finally{await host.stop();}
});

test('declined on the host: the TV explains it in plain words and the dialog waits for OK',{skip},async()=>{
  const host=await startHarness();
  try{
    await host.send('open-pairing');await host.send('auto decline');
    const t=tv();const paired=t.bridge.pairWebRtc({address:'127.0.0.1',port:host.port});
    await until(()=>t.button('Continue'),'the comparison screen');t.button('Continue').click();
    assert.equal((await paired).code,'pairing-denied');
    assert.ok(t.dialogTexts().some(x=>/declined/i.test(x)));assert.equal(t.page.dialog.open,true);
    t.button('OK').click();assert.equal(t.page.dialog.open,false);
  }finally{await host.stop();}
});

test('Add WebRTC sync on a WASM card never merges a phone that answers at the same endpoint',{skip},async()=>{
  const host=await startHarness();
  try{
    await host.send('open-pairing');await host.send('auto approve');
    const t=tv();t.store.upsertWasm({serverUid:'uid1',hostname:'PC',address:'127.0.0.1',paired:true});
    const action=t.bridge.extraHostMenuActions({serverUid:'uid1',hostname:'PC',address:'127.0.0.1',rtcPort:host.port})[0];
    action.action();
    await until(()=>t.button('Continue'),'the comparison screen');t.button('Continue').click();
    await until(()=>t.store.list().length===2,'the separate Android card');
    assert.equal(t.store.list().find(x=>x.wasm).badge,'WASM');
    assert.equal(t.store.list().find(x=>x.webrtc).badge,'Android · WebRTC');
  }finally{await host.stop();}
});

test('probing for Add Host reports what the host is, and a closed port is simply "no WebRTC"',{skip},async()=>{
  const host=await startHarness();
  try{
    const t=tv();
    const found=await t.bridge.probeForAddHost('127.0.0.1',host.port);
    assert.equal(found.deviceKind,'android');assert.equal(found.name,'Harness Phone');assert.match(found.fingerprint,/^[0-9a-f]{64}$/);assert.equal(found.port,host.port);
    assert.equal(await t.bridge.probeForAddHost('127.0.0.1',1),null);
    assert.equal(await t.bridge.probeForAddHost('8.8.8.8',8000),null,'a public address is never probed');
  }finally{await host.stop();}
});

test('forgetting a host from its menu leaves the remote on a card that still exists, as deleting a PC does',()=>{
  const t=tv();let resets=0,switches=0;const view={index:2,reset(){this.index=0;resets++;}};
  t.context.Views={Hosts:{view}};t.context.Navigation={isCurrent:v=>v===t.context.Views.Hosts,switch(){switches++;},push(){},pop(){}};
  t.store.upsertWebRtc({fingerprint:FP2,hostname:'Pixel 8',address:'192.0.2.25',port:8000,deviceKind:'android',paired:true});
  t.trust().save({host:'192.0.2.25',port:8000,fingerprint:FP2,deviceId:'e'.repeat(32),token:'f'.repeat(64)});
  t.bridge.renderStoredWebRtcHosts();
  t.bridge.menuActionsFor(t.store.list()[0])[1].action();
  assert.equal(view.index,0,'the focus goes back to the first card');assert.equal(resets,1);assert.equal(switches,1,'and is drawn there');
});

test('the saved WebRTC library preference resolves only a paired current credential and follows address changes',()=>{
  const t=tv();
  const uid='rtc-'+FP2.slice(0,16);
  t.store.upsertWebRtc({fingerprint:FP2,hostname:'Phone',address:'192.0.2.25',port:8000,deviceKind:'android',paired:true});
  assert.equal(t.bridge.preferredHost(uid),null,'a forgotten credential cannot be opened');
  t.trust().save({host:'192.0.2.25',port:8000,fingerprint:FP2,deviceId:'e'.repeat(32),token:'f'.repeat(64)});
  const host=t.bridge.preferredHost(uid);
  assert.equal(host.serverUid,uid);assert.equal(host.external,true);
  t.store.upsertWebRtc({fingerprint:FP2,hostname:'Moved Phone',address:'192.0.2.26',port:8001,deviceKind:'android',paired:true});
  assert.equal(t.bridge.preferredHost(uid),host);
  assert.equal(host.hostname,'Moved Phone');assert.equal(host.address,'192.0.2.26');assert.equal(host.port,8001);
  t.trust().forget(FP2);
  assert.equal(t.bridge.preferredHost(uid),null);
});

test('Both passes the confirmed WASM UID only for the PC gateway explicitly selected by the owner',async()=>{
  const t=tv();let target=null;
  t.bridge.__setFlowForTest({pair:async x=>{target=x;return {status:'paired',record:{}};},cancel(){}});
  const rtc={address:'192.0.2.10',port:8000,fingerprint:FP1,deviceKind:'pc',name:'PC'};
  const done=t.bridge.routeAddHost({address:rtc.address,wasmOk:true,rtc,startWasm:async()=>({serverUid:'uid1',address:rtc.address,paired:true})});
  await until(()=>t.button('Both (WASM + WebRTC)'),'the selector');
  t.button('Both (WASM + WebRTC)').click();await done;
  assert.equal(target.wasmUid,'uid1');assert.equal(target.expectedFingerprint,FP1);
});

test('gateway cards become visible during a search, and cancellation ignores late hits and status',async()=>{
  const t=tv();let hit,phase,finish,closes=0;
  const progress=[];
  const network={request(_action,_payload,_timeout,onFound,onPhase){
    hit=onFound;phase=onPhase;return new Promise(resolve=>{finish=resolve;});
  },close(){closes++;}};
  const opts={network,networkInfo:async()=>({ip:'192.168.50.9',mask:'255.255.255.0'}),onProgress:s=>progress.push(s)};
  const pending=t.bridge.discoverGateways(opts);
  await until(()=>finish,'the network request');
  assert.equal(typeof hit,'function');
  const found={host:'192.168.50.25',port:8000,name:'Phone',deviceKind:'android',fingerprint:FP2};
  hit(found);hit(found);
  const grid=t.doc.getElementById('host-grid');
  assert.equal(grid.querySelectorAll('.webrtc-found-card').length,1,'a fast hit is selectable before search completion');
  assert.equal(progress.at(-1).count,1);
  phase('fallback');assert.equal(progress.at(-1).phase,'fallback');
  const count=progress.length,before=closes;
  t.bridge.cancelDiscovery();assert.equal(closes,before+1);
  hit({...found,host:'192.168.50.26',fingerprint:FP1});finish({hosts:[found],complete:false});
  assert.equal(await pending,0);
  assert.equal(progress.length,count);assert.equal(grid.querySelectorAll('.webrtc-found-card').length,1);
});

test('a discovered Android card can be paired again immediately after denial without reloading the TV',{skip},async()=>{
  const host=await startHarness();
  try{
    await host.send('open-pairing');await host.send('auto decline');
    const t=tv(),address='127.0.0.1',grid=t.doc.getElementById('host-grid');
    const hello=await t.bridge.probeForAddHost(address,host.port);
    assert.equal(hello.deviceKind,'android');
    const network={request:async()=>({hosts:[{...hello,host:address}],complete:true}),close(){}};
    assert.equal(await t.bridge.discoverGateways({network,networkInfo:async()=>({ip:address,mask:'255.255.255.0'})}),1);
    const card=grid.querySelector('.webrtc-found-card');
    card.click();await until(()=>t.button('Continue'),'first comparison');t.button('Continue').click();
    await until(()=>t.button('OK'),'denial');t.button('OK').click();
    assert.equal(t.store.list().length,0);
    await host.send('open-pairing');await host.send('auto approve');
    card.click();await until(()=>t.button('Continue'),'second comparison');t.button('Continue').click();
    await until(()=>t.store.list().length===1,'paired card');
    assert.equal(grid.querySelectorAll('.webrtc-found-card').length,0);
    assert.equal(t.trust().load(hello.fingerprint).host,address);
    assert.equal(t.page.dialog.open,false);
  }finally{await host.stop();}
});

test('manual Android entry tolerates a late hello and verifies identity again only on confirm',async()=>{
  const t=tv(),opened=[];
  t.context.WebSocket=class {
    constructor(url){
      opened.push(url);
      this.timer=setTimeout(()=>this.onmessage?.({data:JSON.stringify({
        type:'authentication-required',transport:'lan-ws',version:1,deviceKind:'android',
        fingerprint:opened.length===1?FP1:FP2
      })}),opened.length===1?1800:0);
    }
    close(){clearTimeout(this.timer);}
  };
  const address='192.168.50.254',rtc=await t.bridge.probeForAddHost(address,8000);
  assert.equal(rtc?.deviceKind,'android');
  const result=t.bridge.routeAddHost({address,wasmOk:false,rtc});
  await until(()=>t.button('Continue'),'comparison');
  assert.equal(opened.length,1);
  t.button('Continue').click();
  assert.equal((await result).webrtc.code,'certificate-mismatch');
  assert.equal(opened.length,2);
  assert.equal(t.store.list().length,0);
});

test('a synchronous setup fault cannot permanently occupy pairing',async()=>{
  const t=tv(),target={address:'192.168.50.8'};
  const rt=t.context.VibeLightWebRtc,real=rt.NativeWebSocket;
  rt.NativeWebSocket={NativeWebSocketNetwork:class {constructor(){throw Error('setup');}}};
  try {
    for(let i=0;i<2;i++)assert.equal((await t.bridge.pairWebRtc(target)).code,'pairing-response');
  } finally {rt.NativeWebSocket=real;}
});

test('automatic discovery updates a focused card in place and removes it after a complete miss',async()=>{
  const t=tv(),grid=t.doc.getElementById('host-grid'),view={index:1};
  t.doc.page('div','addHost',grid);
  t.context.Views={Hosts:{view}};
  t.context.Navigation={isCurrent:v=>v===t.context.Views.Hosts};
  let paired;
  t.bridge.__setFlowForTest({pair:async target=>{paired=target;return {status:'cancelled'};}});
  const scan=hosts=>t.bridge.discoverGateways({automatic:true,
    network:{request:async()=>({hosts,complete:true}),close(){}},
    networkInfo:async()=>({ip:'192.168.50.9',mask:'255.255.255.0'})});
  const phone={host:'192.168.50.25',port:8000,name:'Phone',deviceKind:'android',fingerprint:FP2};
  assert.equal(await scan([phone]),1);
  const card=grid.querySelector('.webrtc-found-card');
  card.focus();
  const moved={...phone,host:'192.168.50.51',port:8001,name:'New phone name'};
  assert.equal(await scan([moved]),1);
  assert.equal(grid.querySelector('.webrtc-found-card'),card);
  assert.equal(t.doc.activeElement,card);
  card.click();
  assert.equal(paired.address,moved.host);
  assert.equal(paired.port,moved.port);
  assert.equal(paired.greeting.address,moved.host);
  assert.equal(card.querySelector('.host-text').textContent,moved.name);
  assert.equal(card.getAttribute('aria-label'),moved.name);
  assert.equal(await scan([]),0);
  assert.equal(grid.querySelector('.webrtc-found-card'),null);
  assert.equal(view.index,0);
  assert.equal(await scan([moved]),1);
});

test('partial scans tolerate one miss without keeping a disconnected phone indefinitely',async()=>{
  const t=tv(),grid=t.doc.getElementById('host-grid');
  const scan=hosts=>t.bridge.discoverGateways({automatic:true,
    network:{request:async()=>({hosts,complete:false}),close(){}},
    networkInfo:async()=>({ip:'192.168.50.9',mask:'255.255.255.0'})});
  await scan([{host:'192.168.50.25',port:8000,name:'Phone',deviceKind:'android',fingerprint:FP2}]);
  await scan([]);
  assert.ok(grid.querySelector('.webrtc-found-card'));
  await scan([]);
  assert.equal(grid.querySelector('.webrtc-found-card'),null);
});

test('phone review requires a choice, leaves the profile intact and refuses stale double acceptance',async()=>{
  const t=tv(), calls=[];
  appShell(t,calls);
  const current=Object.freeze({resolution:'3840:2160',frameRate:'60',bitrate:80,codec:'HEVC',audio:'Stereo',hdr:false,playHostAudio:true});
  t.context.currentStreamSettings=()=>current;
  const gateway={ready:true,capabilities:{playHostAudio:false,videoModes:[{width:1920,height:1080,fps:60}],codecs:['h264'],bitrateRangeKbps:{min:500,max:40000}}};
  t.context.WebRtcHost.create=()=>({deviceKind:'android',gateway:()=>gateway});
  await t.bridge.openWebRtcLibrary({id:'test',hostname:'Phone',webrtc:{fingerprint:FP1}});
  const answers=[];
  for(const label of ['Cancel','Edit profile','Use once']){
    assert(t.context.__libraryHost.reviewAndroid(1,value=>answers.push(value)));
    assert.match(t.dialogTexts().join(' '),/3840×2160 → 1920×1080/);
    assert.match(t.dialogTexts().join(' '),/Play audio on phone\s+On → Off/);
    const button=t.button(label);
    button.click();button.click();
  }
  assert.equal(answers.length,3);
  assert.equal(answers[0],null);assert.equal(answers[1],'edit');
  assert.equal(answers[2].bitrate,40);assert.equal(answers[2].codec,'H264');
  assert.equal(current.bitrate,80);assert.equal(t.context.isInGame,false);
});

test('phone capture permission stays actionable until streaming starts',async()=>{
  const t=tv(), calls=[];
  appShell(t,calls);
  let events;
  t.context.WebRtcSession.create=options=>{events=options;return {start(){}};};
  t.context.WebRtcHost.create=()=>({deviceKind:'android',appIdFor:()=>'1',gateway:()=>({ready:true,capabilities:{videoModes:[{width:1920,height:1080,fps:60}],codecs:['h264']}})});
  await t.bridge.openWebRtcLibrary({id:'test',hostname:'Phone',webrtc:{fingerprint:FP1}});
  const phone=t.context.__libraryHost;
  await phone.play(1);
  events.onError('Allow screen capture on the phone, then start again');
  events.onEnded();
  assert.equal(phone.captureRequired,true);
  await phone.play(1);
  events.onState('streaming');
  assert.equal(phone.captureRequired,false);
});

test('a removed phone app never triggers a PC game error or starts a stream',async()=>{
  const t=tv(), calls=[];
  appShell(t,calls);
  t.context.WebRtcHost.create=()=>({deviceKind:'android',appIdFor:()=>null});
  await t.bridge.openWebRtcLibrary({id:'test',hostname:'Phone',webrtc:{fingerprint:FP1}});
  const result=await t.context.__libraryHost.play(9);
  assert.equal(result.status,'failed');
  assert.equal(t.snacks.at(-1),'This app is no longer available on the phone.');
  assert.equal(t.context.isInGame,false);
});
