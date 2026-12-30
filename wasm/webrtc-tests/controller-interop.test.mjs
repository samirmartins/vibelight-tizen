// The TV's real controller code (GameplayInput) against the fixture's control channel (ControllerLink in
// build-tools/webrtc-fixture, reached through the harness). The TV ends a stream when the host never opens its control channels
// ("Controller connection timed out", ten seconds) or never answers a connected controller ("PC did not accept the
// controller", three seconds). The gateway cannot pass buttons on to the games, but it has to answer and stay quiet.
import test from 'node:test';
import assert from 'node:assert/strict';
import {ControllerMapping} from '../platform/webrtc/src/controller-mapping.mjs';
import {GameplayInput} from '../platform/webrtc/src/gameplay-input.mjs';
import {harnessAvailable,startHarness} from './helpers/harness.mjs';

const skip=!harnessAvailable&&'needs the build-tools/webrtc-fixture harness';

class Clock {
  constructor(){this.now=0;this.frames=new Map();this.next=0;}
  setTimeout(){return ++this.next;}clearTimeout(){}
  requestAnimationFrame(fn){const id=++this.next;this.frames.set(id,fn);return id;}
  cancelAnimationFrame(id){this.frames.delete(id);}
  frame(ms=17){this.now+=ms;const tasks=[...this.frames.values()];this.frames.clear();tasks.forEach(fn=>fn(this.now));}
}
// A channel as the browser hands it to the TV, with the control one carried to the fixture: what the TV sends
// goes to the harness, and what the host answers comes back to the TV's onmessage.
class Channel {
  constructor(label,host=null){
    this.label=label;this.ordered=label==='control';this.maxRetransmits=this.ordered?null:0;this.maxPacketLifeTime=null;
    this.readyState='open';this.bufferedAmount=0;this.sent=[];this.host=host;this.pending=[];this.seen=0;
  }
  send(text){this.sent.push(JSON.parse(text));if(this.host)this.pending.push(this.host.send('control '+text));}
  close(){this.readyState='closed';}
  async deliver(){
    await Promise.all(this.pending.splice(0));
    const replies=this.host.events.filter(line=>line.startsWith('CONTROL ')).slice(this.seen);
    this.seen+=replies.length;replies.forEach(line=>this.onmessage?.({data:line.slice(8)}));
  }
}
const pad=index=>({index,connected:true,id:'Synthetic DualSense '+index,mapping:'standard',
  buttons:Array.from({length:18},()=>({pressed:false,value:0})),axes:[0,0,0,0]});

function session(host,pads){
  const clock=new Clock(),failures=[];
  const input=new GameplayInput(new ControllerMapping({getItem:()=>null,setItem(){}}),{getGamepads:()=>pads},clock,()=>clock.now,null,null);
  input.onFailure=reason=>failures.push(reason);input.prepare({rumble:false,mouseByStart:false});
  const control=new Channel('control',host),analog=new Channel('gamepad');
  return {clock,input,failures,control,analog,
    open(){input.channel(control);input.channel(analog);input.start();},
    // One display frame, then whatever the host answered reaches the TV.
    async frame(ms){clock.frame(ms);await control.deliver();},
    async run(ms,step=100){for(let at=0;at<ms;at+=step)await this.frame(step);}};
}

test('a controller on the TV is answered by the gateway and the stream carries on past the three seconds the TV allows',{skip},async()=>{
  const host=await startHarness();
  try{
    const s=session(host,[pad(0)]);s.open();
    await s.run(5000);
    assert.deepEqual(s.failures,[],'the TV ended the stream');
    const state=s.input.pads.get(0);
    assert.ok(state,'the TV announced the controller');assert.equal(state.ready,true,'the gateway sent controller-status');
    assert.equal(s.control.sent[0].type,'gamepad-connected');
    s.input.stop();
  }finally{await host.stop();}
});

test('every controller gets its own slot, a freed one is used again, and pressing buttons draws no failure',{skip},async()=>{
  const host=await startHarness();
  try{
    const pads=[pad(0),pad(1)];const s=session(host,pads);s.open();
    await s.run(1000);
    assert.deepEqual(s.failures,[],'the TV ended the stream');
    assert.equal(s.input.pads.get(0).ready,true);assert.equal(s.input.pads.get(1).ready,true);
    const slots=host.events.filter(line=>line.startsWith('CONTROL ')).map(line=>JSON.parse(line.slice(8)).controllerSlot);
    assert.deepEqual(slots,[0,1]);
    pads[0].buttons[0]={pressed:true,value:1};pads[1].axes[0]=.8;
    await s.run(1000);
    assert.equal(s.control.sent.some(m=>m.type==='gamepad-buttons'),true,'the TV kept sending its input');
    assert.deepEqual(s.failures,[]);
    s.input.stop();
  }finally{await host.stop();}
});

test('with no controller the stream is not ended for as long as both channels are open',{skip},async()=>{
  const host=await startHarness();
  try{
    const s=session(host,[]);s.open();
    await s.run(15000,250);
    assert.deepEqual(s.failures,[]);
    s.input.stop();
  }finally{await host.stop();}
});

test('a host that opens no control channels ends the stream after ten seconds: why the gateway must create them',{skip},async()=>{
  const host=await startHarness();
  try{
    const s=session(host,[]);s.input.start();
    await s.run(9000,250);assert.deepEqual(s.failures,[]);
    await s.run(2000,250);
    assert.deepEqual(s.failures,['Controller connection timed out']);
  }finally{await host.stop();}
});
