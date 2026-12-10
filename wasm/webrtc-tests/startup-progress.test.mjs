import test from 'node:test';
import assert from 'node:assert/strict';
import {SessionController} from '../platform/webrtc/src/session-controller.mjs';
import {defaults} from '../platform/webrtc/src/preferences.mjs';

class Clock {
  constructor(){this.tasks=new Map();this.next=1;}
  setTimeout(fn){const id=this.next++;this.tasks.set(id,fn);return id;}
  clearTimeout(id){this.tasks.delete(id);}
}
class Gateway {
  constructor(){this.ready=true;}
  subscribe(){return()=>{};}
  start(){return Promise.resolve();}
  disconnectStream(){return Promise.resolve();}
}
const media={prepare(){},close(){},onFailure:null};
const input={prepare(){},start(){},stop(){},onFailure:null,onDisconnect:null};
const refresh={start(){},stop(){},rateX100(){return undefined;}};

test('switching uses the gateway switch-session path instead of start-session',async()=>{
  const gateway=new Gateway();const starts=[],switches=[];
  gateway.start=appId=>{starts.push(appId);return Promise.resolve();};
  gateway.switchSession=appId=>{switches.push(appId);return Promise.resolve();};
  const controller=new SessionController(gateway,media,input,()=>{},new Clock(),refresh);
  const stages=[];controller.onProgress=stage=>stages.push(stage);
  await controller.start('8',defaults,{switching:true});
  assert.deepEqual(switches,['8']);
  assert.deepEqual(starts,[]);
  assert.deepEqual(stages,['starting']);
  controller.dispose();
});

test('session progress reports host and WebRTC startup stages without changing the state machine',async()=>{
  const controller=new SessionController(new Gateway(),media,input,()=>{},new Clock(),refresh);
  const stages=[];
  controller.onProgress=stage=>stages.push(stage);
  await controller.start('7',defaults);
  assert.deepEqual(stages,['starting']);
  assert.equal(controller.state,'starting');
  await controller.handle({type:'session-status',state:'starting-webrtc'},controller.generation);
  assert.deepEqual(stages,['starting','starting-webrtc']);
  assert.equal(controller.state,'starting','progress does not invent a new lifecycle state');
  await controller.handle({type:'session-status',state:'streaming'},controller.generation);
  assert.deepEqual(stages,['starting','starting-webrtc','streaming']);
  controller.dispose();
});
