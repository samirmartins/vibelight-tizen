// What the TV does with the host's connection-status messages during a stream (the SessionController, product code).
import test from 'node:test';
import assert from 'node:assert/strict';
import {defaults} from '../platform/webrtc/src/preferences.mjs';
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
