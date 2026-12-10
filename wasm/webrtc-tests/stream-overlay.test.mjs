import test from 'node:test';
import assert from 'node:assert/strict';
import {StreamOverlay,normalizeOverlayConfig,padsNeutral,RELEASE_TIMEOUT_MS} from '../platform/webrtc/src/stream-overlay.mjs';

class Clock {
  constructor(){this.now=0;this.tasks=new Map();this.next=0;}
  setTimeout(fn,ms){const id=++this.next;this.tasks.set(id,{fn,at:this.now+ms});return id;}
  clearTimeout(id){this.tasks.delete(id);}
  advance(ms){this.now+=ms;for(const [id,task] of [...this.tasks])if(task.at<=this.now){this.tasks.delete(id);task.fn();}}
}
class Input { constructor(){this.suppressed=false;this.changes=[];} suppress(value){this.suppressed=!!value;this.changes.push(!!value);} }
class Volume {
  constructor(){this.level=50;this.muted=false;this.calls=[];}
  getVolume(){return this.level;} setVolume(value){this.level=value;this.calls.push(value);}
  getMute(){return this.muted;} setMute(value){this.muted=value;this.calls.push('mute:'+value);}
}
class Session {
  constructor(){this.disconnectResult=true;this.disconnects=0;this.ends=0;this.pending=false;this.ending=false;
    this.endResult=Promise.resolve();}
  isPending(){return this.pending;} isEndingHostGame(){return this.ending;}
  disconnect(){this.disconnects++;return this.disconnectResult;}
  endHostGame(){this.ends++;return this.endResult;}
}
const pad=(index=0,pressed=[],axes=[0,0,0,0])=>({connected:true,index,id:'Synthetic pad',
  buttons:Array.from({length:17},(_,i)=>({pressed:pressed.includes(i)})),axes});
function create(options={}){
  const clock=new Clock(),input=new Input(),volume=new Volume(),session=new Session();
  const storage=new Map();
  const overlay=new StreamOverlay({clock,now:()=>clock.now,input,volume,session,storage:
    {getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value)},...options});
  return {clock,input,volume,session,overlay,storage};
}

test('volume step configuration is bounded and persisted',()=>{
  assert.deepEqual(normalizeOverlayConfig(null),{volumeStep:5});
  assert.deepEqual(normalizeOverlayConfig('{"volumeStep":0}'),{volumeStep:1});
  assert.deepEqual(normalizeOverlayConfig('{"volumeStep":99}'),{volumeStep:20});
  assert.deepEqual(normalizeOverlayConfig('{"volumeStep":"8.4"}'),{volumeStep:8});
  const {overlay,storage}=create();
  overlay.configure({volumeStep:10});
  assert.equal(overlay.config().volumeStep,10);
  assert.match(storage.get('vibelight.stream-overlay.v1'),/"volumeStep":10/);
});

test('opening masks input and closing waits for a neutral pad before releasing it',()=>{
  const {overlay,input}=create();
  assert.equal(overlay.open(),true);
  assert.equal(input.suppressed,true);
  assert.equal(overlay.isOpen(),true);
  assert.equal(overlay.close(),true);
  assert.equal(overlay.isOpen(),false);
  assert.equal(overlay.isClosing(),true);
  assert.equal(input.suppressed,true,'mask must stay while the closing gesture is held');
  assert.equal(overlay.tick(0,false),false);
  assert.equal(input.suppressed,true);
  assert.equal(overlay.tick(0,true),true);
  assert.equal(input.suppressed,false);
  assert.equal(overlay.isClosing(),false);
});

test('the release timeout ends the mask even when a pad never returns to neutral',()=>{
  const {overlay,input,clock}=create();
  overlay.open();overlay.close();
  clock.advance(RELEASE_TIMEOUT_MS-1);assert.equal(input.suppressed,true);
  clock.advance(1);assert.equal(input.suppressed,false);
  assert.equal(overlay.isClosing(),false);
});

test('a forced close or termination releases the mask immediately',()=>{
  const first=create();first.overlay.open();assert.equal(first.overlay.close(true),true);
  assert.equal(first.input.suppressed,false);
  const second=create();second.overlay.open();second.overlay.hide();
  assert.equal(second.input.suppressed,true,'hide keeps the mask during teardown');
  second.overlay.terminate();assert.equal(second.input.suppressed,false);
});

test('the menu cannot open outside gameplay, while hidden, during startup or while a stop is pending',()=>{
  assert.equal(create({isInGame:()=>false}).overlay.open(),false);
  assert.equal(create({isHidden:()=>true}).overlay.open(),false);
  assert.equal(create({isStartup:()=>true}).overlay.open(),false);
  const {overlay,session}=create();
  session.pending=true;assert.equal(overlay.open(),false);
  session.ending=true;assert.equal(overlay.open(),true);
  overlay.terminate();
});

test('end game asks for confirmation with No focused and only closes the host game after Yes',async()=>{
  const {overlay,session,input}=create();
  overlay.open();
  overlay.accept();
  assert.equal(overlay.isConfirming(),false,'first accept activates Resume');
  assert.equal(overlay.isOpen(),false);
  input.suppressed=true; // reset mask bookkeeping for the next scenario
  overlay.terminate();
  overlay.open();
  overlay.move('up');
  assert.equal(overlay.focusIndex(),4);
  overlay.accept();
  assert.equal(overlay.isConfirming(),true);
  assert.equal(overlay.focusIndex(),1,'confirmation must default to No');
  overlay.accept();
  assert.equal(overlay.isConfirming(),false);
  assert.equal(session.ends,0,'No must not close the host game');
  overlay.accept();assert.equal(overlay.isConfirming(),true);
  overlay.move('up');
  assert.equal(overlay.focusIndex(),0);
  overlay.accept();
  assert.equal(session.ends,1);
  assert.equal(overlay.isBusy(),true);
  await session.endResult;
  assert.equal(overlay.isOpen(),false,'a successful end hides the menu');
  assert.equal(input.suppressed,true,'the mask stays until the session terminates');
});

test('a rejected end game keeps the session and reports the failure',async()=>{
  const {overlay,session}=create();
  let reject;session.endResult=new Promise((_,no)=>{reject=no;});
  overlay.open();overlay.move('up');
  overlay.accept();overlay.move('up');overlay.accept();
  assert.equal(overlay.isBusy(),true);
  reject(new Error('host refused'));
  await Promise.resolve();await Promise.resolve();
  assert.equal(overlay.isBusy(),false);
  assert.equal(overlay.isOpen(),true);
  assert.match(overlay.error(),/Could not close the game/);
  assert.equal(overlay.focusIndex(),4);
});

test('disconnect hides the menu but keeps the mask; a failed stop reports an error',()=>{
  const {overlay,session,input}=create();
  overlay.open();overlay.move('down');overlay.move('down');
  assert.equal(overlay.focusIndex(),3);
  overlay.accept();
  assert.equal(session.disconnects,1);
  assert.equal(overlay.isOpen(),false);
  assert.equal(input.suppressed,true);
  session.disconnectResult=false;
  overlay.terminate();overlay.open();overlay.move('down');overlay.move('down');
  overlay.accept();
  assert.equal(overlay.isOpen(),true);
  assert.match(overlay.error(),/Could not stop the stream/);
});

test('volume adjusts by the configured step, unmutes on change and toggles mute',()=>{
  const {overlay,volume}=create();
  overlay.open();
  overlay.move('down');
  assert.equal(overlay.actionIds()[overlay.focusIndex()],'volume');
  assert.equal(overlay.adjustVolume(1),true);
  assert.equal(volume.level,55);
  volume.level=98;overlay.adjustVolume(1);assert.equal(volume.level,100);
  overlay.adjustVolume(-1);assert.equal(volume.level,95);
  volume.muted=true;overlay.adjustVolume(1);assert.equal(volume.muted,false);
  assert.equal(overlay.toggleMute(),true);assert.equal(volume.muted,true);
  overlay.configure({volumeStep:20});
  overlay.adjustVolume(1);assert.equal(volume.level,100);
});

test('statistics stay unreachable and inert until a diagnostics source is integrated',()=>{
  const {overlay}=create();
  overlay.open();
  assert.equal(overlay.statisticsAvailable(),false);
  assert.equal(overlay.actions().find(action=>action.id==='stats').enabled,false);
  assert.equal(overlay.toggleStatistics(),false);
  assert.match(overlay.error(),/Statistics are unavailable/);
  let toggles=0;
  const withStats=create({diagnostics:{toggle(){toggles++;},isVisible(){return true;}}});
  withStats.overlay.open();
  assert.equal(withStats.overlay.actions().find(action=>action.id==='stats').enabled,true);
  assert.equal(withStats.overlay.toggleStatistics(),true);
  assert.equal(toggles,1);
});

test('guide closes the menu, a new press navigates and held directions stay inert',()=>{
  const {overlay,input}=create();
  overlay.open();
  const first=pad(0,[]);
  overlay.handlePad(first,0);
  overlay.handlePad(pad(0,[16]),10);
  assert.equal(overlay.isClosing(),true);
  assert.equal(input.suppressed,true);
  const second=create();second.overlay.open();
  second.overlay.handlePad(pad(0,[13]),0);
  assert.equal(second.overlay.focusIndex(),0,'a direction held before the menu opened must not navigate');
  second.overlay.handlePad(pad(0,[]),10);
  second.overlay.handlePad(pad(0,[13]),20);
  assert.equal(second.overlay.focusIndex(),1);
  second.overlay.handlePad(pad(0,[13]),420);
  assert.equal(second.overlay.focusIndex(),3,'holding down repeats after the delay');
  second.overlay.handlePad(pad(0,[13]),540);
  assert.equal(second.overlay.focusIndex(),4);
});

test('padsNeutral requires every button released and every axis near rest',()=>{
  assert.equal(padsNeutral([pad(0)]),true);
  assert.equal(padsNeutral([pad(0,[0])]),false);
  assert.equal(padsNeutral([pad(0,[],[0,0.9,0,0])]),false);
  assert.equal(padsNeutral([pad(0,[],[0,0.2,0,0])]),true);
  assert.equal(padsNeutral([{connected:false}]),true);
  assert.equal(padsNeutral([pad(0,[],[0,NaN,0,0])]),true);
});
