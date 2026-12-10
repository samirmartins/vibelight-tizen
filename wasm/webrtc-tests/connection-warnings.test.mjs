import test from 'node:test';
import assert from 'node:assert/strict';
import {ConnectionWarnings,CONNECTION_WARNING_TEXT} from '../platform/webrtc/src/connection-warnings.mjs';
import {Preferences,defaults,streamRequest} from '../platform/webrtc/src/preferences.mjs';
import {SessionController} from '../platform/webrtc/src/session-controller.mjs';

class Clock {
  constructor(){this.tasks=new Map();this.next=1;}
  setTimeout(fn){const id=this.next++;this.tasks.set(id,fn);return id;}
  clearTimeout(id){this.tasks.delete(id);}
  fire(){const pending=[...this.tasks.values()];this.tasks.clear();for(const task of pending)task();}
}
function session(){  let listener;
  const gateway={ready:true,start:async()=>{},disconnectStream:async()=>{gateway.stops++;},
    endHostGame:async()=>{},stops:0,close(){this.ready=false;},
    subscribe(fn){listener=fn;return()=>{};}};
  const input={prepare(){},start(){},stop(){}};
  const media={offer:async()=>{},candidate:async()=>{},close(){}};
  const clock=new Clock(),controller=new SessionController(gateway,media,input,()=>{},clock,null);
  return {controller,gateway,input,media,clock,emit:message=>listener(message)};
}

test('the banner starts hidden and shows the canonical warning only on poor',()=>{
  const warnings=new ConnectionWarnings();
  assert.deepEqual(warnings.state(),{visible:false,text:''});
  assert.equal(CONNECTION_WARNING_TEXT,'Video stream unstable. Check connection or settings.');
  assert.equal(warnings.update('poor'),true);
  assert.deepEqual(warnings.state(),{visible:true,text:CONNECTION_WARNING_TEXT});
  assert.equal(warnings.update('poor'),false,'a repeated poor state is idempotent');
  assert.equal(warnings.update('okay'),true);
  assert.deepEqual(warnings.state(),{visible:false,text:''});
  assert.equal(warnings.update('okay'),false);
});

test('disabling warnings hides the banner and suppresses later poor states',()=>{
  const warnings=new ConnectionWarnings();warnings.update('poor');
  assert.equal(warnings.setDisabled(true),true);
  assert.equal(warnings.state().visible,false);
  assert.equal(warnings.update('poor'),false);
  assert.equal(warnings.setDisabled(false),true);
  assert.equal(warnings.state().visible,false,'re-enabling does not resurrect a stale warning');
  assert.equal(warnings.update('poor'),true);
});

test('session reset hides the banner, and unknown states are ignored',()=>{
  const warnings=new ConnectionWarnings();
  assert.equal(warnings.update('unstable'),false);
  assert.equal(warnings.state().visible,false);
  warnings.update('poor');assert.equal(warnings.reset(),true);
  assert.deepEqual(warnings.state(),{visible:false,text:''});
  assert.equal(warnings.reset(),false);
});

test('the warning preference is local, defaults off and rejects non-booleans',()=>{
  assert.equal(defaults.disableWarnings,false);
  const read=value=>new Preferences({getItem:()=>JSON.stringify({version:1,value}),setItem:()=>{}}).load();
  assert.equal(read({...defaults,disableWarnings:true}).disableWarnings,true);
  assert.equal(read({...defaults,disableWarnings:'yes'}).disableWarnings,false);
  const request=streamRequest('7',defaults);
  assert.equal('disableWarnings' in request,false,'the preference is local to the TV');
  assert.equal('disableWarnings' in request.video,false);
});

test('legacy records gain every local default without losing stored choices',()=>{
  const legacy={width:1280,height:720,fps:60,codec:'hevc',bitrateKbps:20000,hdr:true,
    audioChannels:6,rumble:false,mouseByStart:true,diagnostics:false};
  const loaded=new Preferences({getItem:()=>JSON.stringify({version:1,value:legacy}),setItem:()=>{}}).load();
  assert.equal(loaded.codec,'hevc');assert.equal(loaded.hdr,true);assert.equal(loaded.rumble,false);
  assert.equal(loaded.mouseByStart,true);assert.equal(loaded.audioChannels,6);
  assert.equal(loaded.disableWarnings,false);assert.equal(loaded.ipAddressFieldMode,false);
  assert.equal(loaded.sortAppsDescending,false);assert.equal(loaded.fullRange,false);
  assert.equal(loaded.playHostAudio,false);assert.equal(loaded.optimizeGames,true);
});

test('a Moonlight poor/okay status reaches the warning consumer during a stream',async()=>{
  const {controller,emit}=session(),states=[];
  controller.onConnectionStatus=state=>states.push(state);
  await controller.start('0',defaults);
  emit({type:'connection-status',state:'poor'});
  emit({type:'connection-status',state:'unstable'});
  assert.deepEqual(states,['poor']);
  assert.equal(controller.connection,'poor');
  emit({type:'connection-status',state:'okay'});
  assert.deepEqual(states,['poor','okay']);
});

test('leaving the game clears the warning and ignores late status messages',async()=>{
  const {controller,emit}=session(),states=[];
  controller.onConnectionStatus=state=>states.push(state);
  await controller.start('0',defaults);
  emit({type:'connection-status',state:'poor'});
  controller.disconnect();
  emit({type:'connection-status',state:'poor'});
  assert.deepEqual(states,['poor'],'stopping/inactive sessions must not raise warnings');
  emit({type:'session-status',state:'idle'});
  assert.equal(controller.state,'idle');
  assert.equal(controller.connection,null);
  emit({type:'connection-status',state:'okay'});
  assert.deepEqual(states,['poor']);
});
