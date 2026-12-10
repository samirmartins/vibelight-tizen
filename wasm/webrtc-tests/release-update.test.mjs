import test from 'node:test';
import assert from 'node:assert/strict';
import {ReleaseUpdate,releaseForProduct,releaseIdentity} from '../platform/webrtc/src/release-update.mjs';

const info={product:'vibelight-webrtc',applicationId:'VibeLightR.WebRTC',version:'0.1.0',variant:'Normal',
  update:{repository:'samirmartins/vibelight-tizen-webrtc',tagPrefix:'v',candidateLabel:'SamirMartins'}};
const root='https://github.com/'+info.update.repository;
function release(version='0.2.0'){
  const tag='v'+version,asset=name=>({name,state:'uploaded',size:100,browser_download_url:root+'/releases/download/'+tag+'/'+name});
  return {draft:false,prerelease:false,tag_name:tag,html_url:root+'/releases/tag/'+tag,
    assets:[asset('VibeLight-WebRTC-SamirMartins-'+version+'.wgt'),asset('VibeLight-WebRTC-SamirMartins-'+version+'.exe')]};
}
function fixture({shown=true}={}){
  const requests=[],notices=[],store=new Map();let allowed=true,time=0;
  class Xhr{
    open(method,url,async){Object.assign(this,{method,url,async});}send(){this.sent=true;}abort(){this.aborted=true;}
    respond(data,status=200){this.status=status;this.responseText=JSON.stringify(data);this.onload?.();}
  }
  const checker=new ReleaseUpdate({info:()=>info,storage:{getItem:key=>store.get(key)??null,setItem:(key,value)=>store.set(key,value)},
    requestFactory:()=>{const xhr=new Xhr();requests.push(xhr);return xhr;},canCheck:()=>allowed,canShow:()=>allowed,
    onRelease:notice=>{notices.push(notice);return shown;},now:()=>time});
  return {checker,requests,notices,store,hide(){allowed=false;checker.cancel();},advance(ms){time+=ms;}};
}

test('only the WebRTC app identity and its own release route can enable a check',()=>{
  assert.equal(releaseIdentity({...info,applicationId:'VibeLightWebRTC.WebRTC'}),null,'old invalid package identity is rejected');
  assert.equal(releaseIdentity(info).endpoint,'https://api.github.com/repos/samirmartins/vibelight-tizen-webrtc/releases/latest');
  for(const bad of [{}, {...info,product:'vibelight-wasm'}, {...info,applicationId:'Moonlight.TV'}, {...info,version:'5.5-os'},
    {...info,variant:'Other'},{...info,variant:'forcegm'}, {...info,update:{repository:'samirmartins/vibelight-tizen',tagPrefix:'v'}},
    {...info,update:{repository:'https://evil.test/x',tagPrefix:'v'}},
    // The asset label is part of the package identity: absent or unsafe labels disable the check.
    {...info,update:{repository:info.update.repository,tagPrefix:'v'}},
    ...['','../x','a/b','Sam irMartins','x'.repeat(33),7,null].map(candidateLabel=>({...info,update:{...info.update,candidateLabel}}))])
    assert.equal(releaseIdentity(bad),null);
});
test('the ForceGM widget checks the same release for its own WGT and the shared PC gateway',()=>{
  const forced={...info,variant:'ForceGM'};
  assert.ok(releaseIdentity(forced),'the ForceGM variant has an update route');
  assert.notEqual(releaseIdentity(forced).key,releaseIdentity(info).key,'each variant remembers its own notice');
  const data=release(),stem='VibeLight-WebRTC-SamirMartins-0.2.0';
  const add=(r,name)=>r.assets.push({...r.assets[0],name,browser_download_url:root+'/releases/download/'+r.tag_name+'/'+name});
  // Since 0.1.2 a release has one widget; a ForceGM identity takes it as well.
  assert.equal(releaseForProduct(data,forced).version,'0.2.0','the single WGT plus the PC gateway is offered to ForceGM');
  add(data,stem+'-ForceGM.wgt');
  assert.equal(releaseForProduct(data,forced).version,'0.2.0','ForceGM WGT plus the PC gateway is offered');
  assert.equal(releaseForProduct(data,info).version,'0.2.0','the Normal variant still finds its own WGT');
  const onlyForced=release();onlyForced.assets[0].name=stem+'-ForceGM.wgt';onlyForced.assets[0].browser_download_url=root+'/releases/download/v0.2.0/'+stem+'-ForceGM.wgt';
  assert.equal(releaseForProduct(onlyForced,info),null,'Normal never takes the ForceGM WGT');
  assert.equal(releaseForProduct(onlyForced,forced).version,'0.2.0');
});
test('the game mode widget of 0.1.2 updates to the single WGT plus the PC gateway',()=>{
  const game={...info,variant:'GameMode'};
  assert.ok(releaseIdentity(game),'the GameMode variant has an update route');
  assert.notEqual(releaseIdentity(game).key,releaseIdentity(info).key,'it remembers its own notice');
  assert.equal(releaseForProduct(release(),game).version,'0.2.0');
  const stem='VibeLight-WebRTC-SamirMartins-0.2.0',onlyForced=release();
  onlyForced.assets[0].name=stem+'-ForceGM.wgt';onlyForced.assets[0].browser_download_url=root+'/releases/download/v0.2.0/'+stem+'-ForceGM.wgt';
  assert.equal(releaseForProduct(onlyForced,game),null,'the game mode widget never takes a ForceGM file');
  const noExe=release();noExe.assets.pop();
  assert.equal(releaseForProduct(noExe,game),null,'the PC gateway is still required');
});
test('a newer stable release needs both the matching WebRTC WGT and the PC gateway',()=>{
  const next=releaseForProduct(release(),info);
  assert.equal(next.version,'0.2.0');assert.equal(next.url,root+'/releases/tag/v0.2.0');
  const named=(r,wgt,exe)=>{
    const rename=(asset,name)=>{asset.name=name;asset.browser_download_url=root+'/releases/download/'+r.tag_name+'/'+name;};
    if(wgt)rename(r.assets[0],wgt);if(exe)rename(r.assets[1],exe);
  };
  for(const mutate of [r=>r.draft=true,r=>r.prerelease=true,r=>r.assets.pop(),r=>r.assets.shift(),
    r=>r.assets[0].name='VibeLight-v4.0.4.wgt',r=>r.assets[0].name='VibeLight-WebRTC-SamirMartins-0.2.0-unsigned.wgt',
    r=>r.assets[0].name='VibeLight-WebRTC-SamirMartins-0.2.0-ForceGM.wgt',r=>r.assets[0].state='new',
    // Other labels, other versions and the former neutral names are not this product's candidate files.
    r=>named(r,'VibeLight-WebRTC-OtherPerson-0.2.0.wgt'),r=>named(r,null,'VibeLight-WebRTC-OtherPerson-0.2.0.exe'),
    r=>named(r,'VibeLight-WebRTC-SamirMartins-0.1.9.wgt'),r=>named(r,null,'VibeLight-WebRTC-SamirMartins-0.1.9.exe'),
    r=>named(r,'VibeLight-WebRTC-0.2.0-Normal.wgt'),r=>named(r,'VibeLight-WebRTC-0.2.0.wgt'),
    r=>named(r,null,'VibeLight-WebRTC-gateway.exe'),r=>named(r,null,'VibeLight-WebRTC-gateway-0.2.0.exe'),
    r=>named(r,null,'VibeLight-WebRTC-SamirMartins-0.2.0.zip'),r=>named(r,'VibeLight-WebRTC-SamirMartins-0.2.0.exe'),
    r=>r.assets[0].browser_download_url='https://evil.test/app.wgt',r=>r.html_url='https://github.com/other/repo/releases/tag/v0.2.0']){
    const data=release();mutate(data);assert.equal(releaseForProduct(data,info),null);
  }
});
test('versions compare numerically and reject equal, older, prerelease and ambiguous tags',()=>{
  assert.equal(releaseForProduct(release('0.10.0'),{...info,version:'0.9.9'}).version,'0.10.0');
  for(const version of ['0.1.0','0.0.9','0.2.0-rc.1','00.2.0','0.2','0.2.0.1','1000000.0.0'])
    assert.equal(releaseForProduct(release(version),info),null,version);
});
test('menu checking sends only a bounded public GET and persists the notice under a separate WebRTC key',()=>{
  const f=fixture();assert.equal(f.checker.check(),true);const xhr=f.requests[0];
  assert.equal(xhr.method,'GET');assert.equal(xhr.async,true);assert.equal(xhr.timeout,5000);assert.equal(xhr.withCredentials,false);
  assert.equal(xhr.url,'https://api.github.com/repos/samirmartins/vibelight-tizen-webrtc/releases/latest');
  xhr.respond(release());assert.equal(f.notices.length,1);
  const [key]=[...f.store.keys()];assert.match(key,/^vibelight\.webrtc\.release-notice/);
  assert.notEqual(key,'vibelight.release-notice.v1');f.advance(60000);f.checker.check();f.requests.at(-1).respond(release());
  assert.equal(f.notices.length,1,'the same release is not shown twice');
});
test('Cancel aborts immediately and old responses cannot open a dialog or mark a release seen',()=>{
  const f=fixture();f.checker.check();const xhr=f.requests[0],late=xhr.onload;
  f.hide();assert.equal(xhr.aborted,true);xhr.status=200;xhr.responseText=JSON.stringify(release());late();
  assert.equal(f.notices.length,0);assert.equal(f.store.size,0);assert.equal(f.checker.check(),false);
});
test('offline, timeout, rate limit, missing first release and malformed/oversized responses remain silent',()=>{
  for(const action of [xhr=>xhr.onerror(),xhr=>xhr.ontimeout(),xhr=>xhr.respond({},404),xhr=>xhr.respond({},403),
    xhr=>{xhr.status=200;xhr.responseText='{bad';xhr.onload();},
    xhr=>xhr.onprogress({loaded:262145}),xhr=>{xhr.status=200;xhr.responseText='x'.repeat(262145);xhr.onload();}]){
    const f=fixture();f.checker.check();action(f.requests[0]);assert.equal(f.notices.length,0);assert.equal(f.store.size,0);
    assert.equal(f.checker.request,null);assert.equal(f.checker.check(),false,'rapid menu activity cannot spam the API');
  }
});
test('a result blocked by another dialog is neither shown nor remembered',()=>{
  const f=fixture({shown:false});f.checker.check();f.requests[0].respond(release());assert.equal(f.store.size,0);
});
test('missing package metadata, invalid storage and request creation failure never break the menu',()=>{
  let calls=0;const checker=new ReleaseUpdate({info:()=>null,requestFactory:()=>{calls++;}});
  assert.equal(checker.check(),false);assert.equal(calls,0);
  const f=fixture();f.checker.storage={getItem(){throw Error('denied');},setItem(){throw Error('denied');}};
  f.checker.check();f.requests[0].respond(release());assert.equal(f.notices.length,1);
  const bad=new ReleaseUpdate({info:()=>info,canCheck:()=>true,requestFactory:()=>{throw Error('No XHR');}});
  assert.doesNotThrow(()=>bad.check());assert.equal(bad.request,null);
});
test('focus restoration during cancellation cannot reenter the checker and leave a new request alive',()=>{
  const f=fixture();f.checker.check();f.advance(60000);
  f.checker.onCancel=()=>f.checker.check();f.checker.cancel();
  assert.equal(f.requests.length,1);assert.equal(f.checker.request,null);
});
