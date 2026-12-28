import test from 'node:test';
import assert from 'node:assert/strict';
import {ControllerMapping,mappingDefaults,assignMapping,validMapping,controllerState,physicalShortcut} from '../platform/webrtc/src/controller-mapping.mjs';
import {GameplayInput} from '../platform/webrtc/src/gameplay-input.mjs';
import {RumbleExecutor,haptics} from '../platform/webrtc/src/rumble.mjs';
import {PointerKeyboard,virtualKey} from '../platform/webrtc/src/pointer-keyboard.mjs';
import {StreamOverlay} from '../platform/webrtc/src/stream-overlay.mjs';

class Clock {
  constructor(){this.now=0;this.tasks=new Map();this.frames=new Map();this.next=0;}
  setTimeout(fn){const id=++this.next;this.tasks.set(id,fn);return id;}
  clearTimeout(id){this.tasks.delete(id);}
  requestAnimationFrame(fn){const id=++this.next;this.frames.set(id,fn);return id;}
  cancelAnimationFrame(id){this.frames.delete(id);}
  flush(){const tasks=[...this.tasks.values()];this.tasks.clear();tasks.forEach(fn=>fn());}
  frame(ms=17){this.now+=ms;const tasks=[...this.frames.values()];this.frames.clear();tasks.forEach(fn=>fn(this.now));}
}
class Channel {
  constructor(label){this.label=label;this.ordered=label==='control';this.maxRetransmits=this.ordered?null:0;
    this.maxPacketLifeTime=null;this.readyState='open';this.bufferedAmount=0;this.sent=[];}
  send(text){this.sent.push(JSON.parse(text));}close(){this.closed=true;this.readyState='closed';}
  emit(message){this.onmessage?.({data:JSON.stringify({v:2,...message})});}
}
const pad=(index=0)=>({index,connected:true,id:'Synthetic DualSense',mapping:'standard',
  buttons:Array.from({length:18},()=>({pressed:false,value:0})),axes:[0,0,0,0]});
test('recovered input waits for neutral sticks/triggers/buttons and never replays held game input',()=>{
  const gamepad=pad();gamepad.axes[0]=.8;gamepad.buttons[0]={pressed:true,value:1};
  const f=setup({rumble:false,mouseByStart:false},[gamepad]);
  f.input.stop();f.input.prepare({rumble:false,mouseByStart:false});
  const control=new Channel('control');f.input.channel(control);f.input.channel(new Channel('gamepad'));
  f.input.waitForNeutral();f.input.start();f.clock.frame();
  assert.equal(control.sent.length,0);
  gamepad.axes[0]=0;gamepad.buttons[0]={pressed:false,value:0};f.clock.frame();
  assert.equal(control.sent[0].type,'gamepad-connected');
  assert.equal(control.sent.some(m=>m.type==='gamepad-buttons'&&m.buttons!==0),false);
  f.input.stop();assert.equal(f.clock.frames.size,0);
});
function setup(settings={rumble:false,mouseByStart:false},pads=[pad()],makeOverlay=false){
  const clock=new Clock(),store={getItem:()=>null,setItem(){}},mapping=new ControllerMapping(store),
    overlay=makeOverlay?new StreamOverlay({clock,now:()=>clock.now}):null,
    input=new GameplayInput(mapping,{getGamepads:()=>pads},clock,()=>clock.now,null,overlay),failures=[];
  if(overlay)overlay.input=input;
  input.onFailure=reason=>failures.push(reason);input.prepare(settings);
  const control=new Channel('control'),analog=new Channel('gamepad');input.channel(control);input.channel(analog);input.start();clock.frame();
  const ack=physical=>{const state=input.pads.get(physical.index);control.emit({type:'controller-status',controllerId:state.id,controllerSlot:physical.index%16,reliableButtons:true});return state;};
  return {clock,mapping,input,control,analog,pads,failures,overlay,ack};
}
function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}
const flush=()=>new Promise(resolve=>setImmediate(resolve));

test('mapping is a persistent isolated permutation and preserves trigger analog range',()=>{
  let saved=null,key=null,editable=true;
  const mapping=new ControllerMapping({getItem:()=>saved,setItem:(name,value)=>{key=name;saved=value;}},()=>editable);
  const value=mappingDefaults();assert.ok(assignMapping(value,0,2));assert.ok(assignMapping(value,6,7));
  assert.equal(assignMapping(value,6,0),false);assert.equal(assignMapping(value,16,1),false);assert.ok(validMapping(value));
  mapping.save(value);assert.ok(key.startsWith('vibelight.webrtc.'));assert.deepEqual(mapping.load(),value);
  const physical=pad();physical.buttons[0].pressed=true;physical.buttons[6].value=.37;physical.axes=[.13,-.27,.73,-.91];
  const output=controllerState(physical,mapping.session().xbox);assert.equal(output.buttons,4);assert.equal(output.rightTrigger,.37);
  assert.deepEqual([output.leftStickX,output.leftStickY,output.rightStickX,output.rightStickY],physical.axes);
  const session=mapping.session();value.profiles.xbox.map[0]=1;assert.equal(session.xbox[0],2);editable=false;assert.throws(()=>mapping.save(mappingDefaults()));
});
test('corrupt mapping fails to original controls and shortcuts stay physical',()=>{
  const value=mappingDefaults();value.profiles.xbox.map[16]=0;assert.equal(validMapping(value),false);
  assert.deepEqual(new ControllerMapping({getItem:()=>'{broken'}).load(),mappingDefaults());
  assert.equal(physicalShortcut((1<<8)|(1<<9)|(1<<4)|(1<<5)|(1<<6)),'disconnect');
  assert.equal(physicalShortcut((1<<8)|(1<<2)|(1<<4)|(1<<5)),'diagnostics');
  assert.equal(physicalShortcut((1<<8)|(1<<9)|(1<<4)|(1<<5)|1),null);
});
test('button edges wait for acknowledgment and are mirrored on the low-latency channel',()=>{
  const f=setup();assert.equal(f.control.sent[0].type,'gamepad-connected');assert.equal(f.analog.sent.length,0);
  const p=f.pads[0];p.buttons[0].pressed=true;f.clock.frame();p.buttons[0].pressed=false;f.clock.frame();
  const state=f.ack(p);const edges=f.control.sent.filter(m=>m.type==='gamepad-buttons');
  const mirrored=f.analog.sent.filter(m=>m.type==='gamepad-buttons');
  assert.deepEqual(edges.map(m=>m.buttons),[0,1,0]);assert.deepEqual(edges.map(m=>m.seq),[1,2,3]);
  assert.deepEqual(mirrored,edges,'the unordered copy must preserve the reliable sequence');
  f.clock.frame();assert.equal(f.analog.sent.at(-1).controllerId,state.id);
  assert.equal(f.analog.sent.at(-1).type,'gamepad-state');f.input.stop();
});
test('a congested reliable channel does not block a fresh button edge',()=>{
  const f=setup();f.ack(f.pads[0]);f.control.bufferedAmount=65537;
  f.pads[0].buttons[0].pressed=true;f.clock.frame();
  assert.ok(f.analog.sent.some(m=>m.type==='gamepad-buttons'&&m.buttons===1));
  f.control.bufferedAmount=0;f.input.stop();
});
test('held launch controls are suppressed until release',()=>{
  const p=pad();p.buttons[0].pressed=true;const f=setup(undefined,[p]);f.ack(p);f.clock.frame();
  assert.equal(f.control.sent.find(m=>m.type==='gamepad-buttons').buttons,0);
  p.buttons[0].pressed=false;f.clock.frame();p.buttons[0].pressed=true;f.clock.frame();
  assert.equal(f.control.sent.filter(m=>m.type==='gamepad-buttons').at(-1).buttons,1);f.input.stop();
});
test('analog snapshots are sequenced, preserve axes and heartbeat repairs a lost final sample',()=>{
  const f=setup();f.ack(f.pads[0]);f.clock.frame();const snapshots=()=>f.analog.sent.filter(m=>m.type==='gamepad-state'),initial=snapshots().length;
  f.pads[0].axes[1]=-.53;f.clock.frame();assert.equal(snapshots().at(-1).leftStickY,-.53);
  f.pads[0].axes[1]=0;f.clock.frame();f.clock.frame(51);
  assert.equal(snapshots().at(-1).leftStickY,0);assert.equal(snapshots().length,initial+3);
  assert.deepEqual(snapshots().map(m=>m.seq),[1,2,3,4]);f.input.stop();
});
test('input suppression sends neutral analog state on the low-latency channel',()=>{
  const f=setup();f.ack(f.pads[0]);f.input.suppress(true);
  const neutral=f.analog.sent.filter(m=>m.type==='gamepad-state').at(-1);
  assert.ok(neutral);assert.equal(neutral.buttons,0);assert.equal(neutral.leftStickX,0);
  assert.equal(neutral.leftStickY,0);f.input.stop();
});
test('same-slot controller replacement gets a new identity and old messages cannot rumble it',()=>{
  const f=setup({rumble:true,mouseByStart:false});const first=f.ack(f.pads[0]);f.clock.frame();
  const effects=[];f.pads[0]=pad();f.pads[0].id='Synthetic Xbox';f.pads[0].vibrationActuator={playEffect:(...args)=>effects.push(args),reset(){}};
  f.clock.frame();const next=f.ack(f.pads[0]);
  assert.notEqual(first.id,next.id);assert.equal(f.control.sent.filter(m=>m.type==='gamepad-disconnected').length,1);
  f.control.emit({type:'rumble',controllerId:first.id,strongMagnitude:1,weakMagnitude:1,leftTrigger:0,rightTrigger:0});f.clock.flush();
  assert.equal(effects.length,0);assert.equal(f.input.rumble.pads.size,1);
  f.input.stop();assert.equal(f.clock.frames.size,0);assert.equal(f.clock.tasks.size,0);
});
test('sparse browser slots support sixteen independent controllers',()=>{
  const pads=Array.from({length:16},(_,i)=>pad(i*2));const f=setup(undefined,pads);
  for(const p of pads)f.ack(p);f.clock.frame();const states=f.analog.sent.filter(m=>m.type==='gamepad-state');
  assert.equal(states.length,16);
  assert.equal(new Set(states.map(m=>m.controllerId)).size,16);f.input.stop();
});
test('missing acknowledgment, invalid channel and congestion fail bounded instead of losing edges',()=>{
  const f=setup();f.clock.frame(3001);assert.match(f.failures[0],/accept/);assert.equal(f.input.running,false);
  const g=setup();g.ack(g.pads[0]);g.control.bufferedAmount=65537;g.analog.bufferedAmount=65537;g.pads[0].buttons[1].pressed=true;g.clock.frame();
  assert.match(g.failures[0],/ready/);assert.equal(g.input.running,false);
  const h=setup();const invalid=new Channel('control');h.input.channel(invalid);assert.equal(invalid.closed,true);assert.match(h.failures[0],/Invalid/);h.input.stop();
});
test('congested analog has a bounded wait while reliable release still goes through',()=>{
  const f=setup();f.ack(f.pads[0]);f.analog.bufferedAmount=17000;
  f.pads[0].buttons[0].pressed=true;f.clock.frame();f.pads[0].buttons[0].pressed=false;f.clock.frame();
  assert.deepEqual(f.control.sent.filter(m=>m.type==='gamepad-buttons').slice(-2).map(m=>m.buttons),[1,0]);
  f.clock.frame(501);assert.match(f.failures[0],/congested/);
});
test('stop disconnects/neutralizes once and stale callbacks cannot affect a prepared session',()=>{
  const f=setup();f.ack(f.pads[0]);const stale=f.control.onmessage,closed=f.control.onclose;
  f.input.stop();f.input.stop();assert.equal(f.control.sent.filter(m=>m.type==='gamepad-disconnected').length,1);
  f.input.prepare({rumble:false,mouseByStart:false});stale({data:'not json'});closed();assert.deepEqual(f.failures,[]);
  assert.equal(f.input.rumble,null);assert.equal(f.clock.tasks.size,0);assert.equal(f.clock.frames.size,0);
});
test('rumble OFF never inspects actuators, creates an executor or schedules haptic work',()=>{
  const p=pad();Object.defineProperty(p,'vibrationActuator',{get(){throw Error('Actuator inspected while OFF');}});
  const f=setup(undefined,[p]);f.ack(p);f.clock.frame();assert.equal(f.input.rumble,null);assert.equal(f.clock.tasks.size,0);
  assert.equal(f.control.sent[0].dualRumble,false);assert.equal(haptics(p,false),null);f.input.stop();
});
test('rumble bursts coalesce after frame and changing starts are limited to ten per second',()=>{
  const clock=new Clock(),calls=[],executor=new RumbleExecutor(clock,()=>clock.now),actuator={playEffect:(type,value)=>{calls.push({type,...value});}};
  executor.add(1,{actuator,dual:true,trigger:false});
  for(let i=1;i<=50;++i)executor.update(1,{strongMagnitude:i/50,weakMagnitude:.2,leftTrigger:0,rightTrigger:0});
  assert.equal(calls.length,0);assert.equal(clock.tasks.size,1);clock.flush();assert.equal(calls.length,1);assert.equal(calls[0].strongMagnitude,1);
  for(let i=0;i<60;++i){clock.now+=16;executor.update(1,{strongMagnitude:(i%3)/3+.1,weakMagnitude:.2,leftTrigger:0,rightTrigger:0});clock.flush();}
  assert.ok(calls.length<=10);assert.ok(calls.every(call=>call.duration===500));executor.stop();assert.equal(clock.tasks.size,0);
});
test('stop bypasses haptic cooldown, without letting alternating pulses bypass the start rate limit',()=>{
  const clock=new Clock(),calls=[],executor=new RumbleExecutor(clock,()=>clock.now),actuator={playEffect:()=>calls.push(clock.now),reset:()=>calls.push('stop')};
  executor.add(1,{actuator,dual:true,trigger:false});const effect={strongMagnitude:1,weakMagnitude:0,leftTrigger:0,rightTrigger:0};
  executor.update(1,effect);clock.flush();clock.now=1;executor.update(1,{...effect,strongMagnitude:0});clock.flush();
  assert.deepEqual(calls,[0,'stop']);clock.now=2;executor.update(1,effect);clock.flush();assert.equal(calls.length,2);
  clock.now=100;executor.tick();clock.flush();assert.equal(calls.length,3);executor.stop();
});
test('held rumble renews; two unresolved effects recover after watchdog and ignore late failures',async()=>{
  const clock=new Clock(),pending=[],executor=new RumbleExecutor(clock,()=>clock.now),actuator={playEffect:()=>{const d=deferred();pending.push(d);return d.promise;},reset(){}};
  executor.add(1,{actuator,dual:true,trigger:false});executor.update(1,{strongMagnitude:1,weakMagnitude:0,leftTrigger:0,rightTrigger:0});clock.flush();
  clock.now=400;executor.tick();clock.flush();assert.equal(pending.length,2);
  clock.now=800;executor.tick();clock.flush();assert.equal(pending.length,3);
  pending[0].reject(Object.assign(Error(),{name:'NotSupportedError'}));await flush();assert.equal(executor.pads.get(1).unsupported,false);
  executor.stop();pending[2].reject(Error('late'));await flush();assert.equal(executor.pads.size,0);
});
test('unsupported actuators stop retries, transient rejection backs off and stop cancels tasks',async()=>{
  const clock=new Clock(),executor=new RumbleExecutor(clock,()=>clock.now);let calls=0;
  executor.add(1,{actuator:{playEffect(){calls++;throw Object.assign(Error(),{name:'NotSupportedError'});}},dual:true,trigger:false});
  executor.update(1,{strongMagnitude:1,weakMagnitude:0,leftTrigger:0,rightTrigger:0});clock.flush();clock.now=1000;executor.tick();clock.flush();assert.equal(calls,1);
  executor.add(2,{actuator:{playEffect(){calls++;return Promise.reject(Error('temporary'));}},dual:true,trigger:false});
  executor.update(2,{strongMagnitude:1,weakMagnitude:0,leftTrigger:0,rightTrigger:0});clock.flush();await flush();
  clock.now=1200;executor.tick();clock.flush();assert.equal(calls,2);clock.now=1400;executor.tick();executor.stop();assert.equal(clock.tasks.size,0);
});
test('trigger-rumble is advertised only when the actuator explicitly supports it',()=>{
  assert.equal(haptics({vibrationActuator:{playEffect(){}}},true).trigger,false);
  assert.equal(haptics({vibrationActuator:{playEffect(){},effects:['trigger-rumble']}},true).trigger,true);
  assert.equal(haptics({vibrationActuator:{playEffect(){},effects:[]}},true),null);
});
test('keyboard codes are bounded and gameplay-only listeners release held keys and pointer on stop',()=>{
  const document=new EventTarget(),surface=new EventTarget(),sent=[],keyboard=new PointerKeyboard(document,surface,m=>sent.push(m),assert.fail);
  surface.clientWidth=100;surface.clientHeight=100;surface.videoWidth=200;surface.videoHeight=200;
  const emit=(target,type,properties)=>{const e=new Event(type,{cancelable:true});Object.assign(e,properties);target.dispatchEvent(e);return e;};
  assert.equal(virtualKey('KeyW'),87);assert.equal(virtualKey('F24'),135);assert.equal(virtualKey('Unknown'),null);
  emit(document,'keydown',{code:'KeyW'});assert.equal(sent.length,0);keyboard.start();document.pointerLockElement=surface;
  emit(document,'keydown',{code:'KeyW',key:'w',repeat:false});emit(surface,'mousedown',{buttons:1,movementX:2,movementY:-3});
  assert.equal(sent[0].key,87);assert.deepEqual(sent[1],{type:'pointer',x:2,y:-3,buttons:1});
  keyboard.stop();assert.ok(sent.some(m=>m.type==='keyboard'&&m.pressed===false));assert.equal(sent.at(-1).buttons,0);
  const count=sent.length;emit(document,'keydown',{code:'KeyW'});assert.equal(sent.length,count);
});
test('TV Return sends one Escape to the host and the Return aliases never reach it as their own key (WASM 4.0.7 initSpecialKeys)',()=>{
  const document=new EventTarget(),surface=new EventTarget(),sent=[],keyboard=new PointerKeyboard(document,surface,m=>sent.push(m),assert.fail);
  keyboard.start();
  for(const properties of [{key:'Escape',code:'Escape',keyCode:10009},{key:'GoBack',code:'BrowserBack'},
      {key:'BrowserBack',code:'BrowserBack'},{key:'XF86Back',keyCode:10009,code:'Enter'}]){
    sent.length=0;
    for(const type of ['keydown','keyup']){const event=new Event(type,{cancelable:true});Object.assign(event,properties);document.dispatchEvent(event);}
    assert.deepEqual(sent.map(message=>[message.type,message.key,message.pressed]),[['keyboard',27,true],['keyboard',27,false]],JSON.stringify(properties));
    sent.length=0;
    const repeat=new Event('keydown',{cancelable:true});Object.assign(repeat,properties,{repeat:true});document.dispatchEvent(repeat);
    assert.equal(sent.length,0,'a held Return does not repeat Escape');
  }
  keyboard.stop();
});
test('Guide opens the stream menu, masks host input and closing waits for every gesture to be released',()=>{
  const {clock,input,control,analog,pads,overlay,ack,failures}=setup({rumble:false,mouseByStart:false},[pad()],true);
  ack(pads[0]);control.sent.length=0;analog.sent.length=0;
  assert.equal(overlay.isOpen(),false);
  pads[0].buttons[16].pressed=true;
  clock.frame();
  assert.equal(overlay.isOpen(),true);
  assert.equal(input.suppressed,true);
  assert.deepEqual(failures,[]);
  assert.ok(!control.sent.some(message=>message.type==='gamepad-buttons'&&(message.buttons&(1<<16))),
    'the guide press that opened the menu must not reach the host');
  assert.equal(analog.sent.filter(message=>message.type==='gamepad-buttons'&&(message.buttons&(1<<16))).length,0);
  control.sent.length=0;analog.sent.length=0;
  pads[0].buttons[16].pressed=false;
  clock.frame();
  pads[0].axes=[0.7,-0.4,0,0];
  pads[0].buttons[0].pressed=true;
  clock.frame();
  assert.equal(overlay.isClosing(),true,'accept on Resume closes the menu');
  assert.equal(input.suppressed,true);
  assert.equal(analog.sent.length,0,'input stays masked while the closing button is held');
  assert.equal(control.sent.length,0);
  pads[0].buttons[16].pressed=false;pads[0].buttons[0].pressed=false;pads[0].axes=[0,0,0,0];
  clock.frame();
  assert.equal(input.suppressed,false);
  assert.equal(overlay.isClosing(),false);
  clock.frame();
  const last=analog.sent.at(-1);
  assert.equal(last.type,'gamepad-state');
  assert.equal(last.buttons,0);
  assert.equal(last.leftStickX,0);
  assert.deepEqual(failures,[]);
});


test('keyboard and physical gamepad diagnosis shortcuts activate the integrated overlay once per gesture',()=>{
  const f=setup({rumble:false,mouseByStart:false},[pad()],true),document=new EventTarget(),surface=new EventTarget();
  let toggles=0;f.overlay.diagnostics={toggle(){toggles++;}};f.ack(f.pads[0]);f.input.attach(document,surface);f.clock.frame();
  assert.equal(toggles,0);
  const emit=(type,properties)=>{const e=new Event(type,{cancelable:true});Object.assign(e,properties);document.dispatchEvent(e);};
  emit('keydown',{code:'KeyS',ctrlKey:true,altKey:true,shiftKey:true});
  emit('keydown',{code:'KeyS',ctrlKey:true,altKey:true,shiftKey:true,repeat:true});
  emit('keyup',{code:'KeyS',ctrlKey:true,altKey:true,shiftKey:true});assert.equal(toggles,1);
  for(const index of [8,2,4,5])f.pads[0].buttons[index].pressed=true;
  f.clock.frame();f.clock.frame();assert.equal(toggles,2);
  for(const b of f.pads[0].buttons)b.pressed=false;f.clock.frame();
  for(const index of [8,2,4,5])f.pads[0].buttons[index].pressed=true;f.clock.frame();assert.equal(toggles,3);
  f.input.stop();assert.equal(f.clock.frames.size,0);assert.equal(f.clock.tasks.size,0);
});

test('the busy end-game menu remains usable after channels close, without forwarding host input or timing out',()=>{
  const f=setup({rumble:false,mouseByStart:false},[pad()],true);f.ack(f.pads[0]);let disconnects=0;
  f.overlay.session={endHostGame:()=>new Promise(()=>{}),disconnect:()=>{disconnects++;f.input.stop();return true;}};
  f.overlay.open();f.overlay.endGame();f.control.close();f.analog.close();
  f.clock.frame(11000);assert.deepEqual(f.failures,[]);assert.equal(f.overlay.isBusy(),true);
  f.pads[0].buttons[1].pressed=true;f.clock.frame();assert.equal(disconnects,1);
  assert.equal(f.input.running,false);assert.equal(f.input.suppressed,false);assert.equal(f.clock.frames.size,0);
});

test('an explicit user action (menu shortcut or typed text) is sent while the menu masks gameplay input',()=>{
  const f=setup();
  f.input.suppress(true);
  const control=f.input.channels.get('control');
  const before=control.sent.length;
  f.input.send({type:'keyboard',key:27,pressed:true,modifiers:0});
  assert.equal(control.sent.length,before,'ordinary sends stay masked while the menu is open');
  f.input.sendUser({type:'keyboard',key:27,pressed:true,modifiers:0});
  f.input.sendUser({type:'text',text:'olá'});
  const sent=control.sent.slice(before);
  assert.deepEqual(sent,[{v:2,type:'keyboard',key:27,pressed:true,modifiers:0},{v:2,type:'text',text:'olá'}]);
  f.input.channels.get('control').readyState='closing';
  assert.throws(()=>f.input.sendUser({type:'text',text:'x'}),/not ready/,'a closed channel is reported to the caller');
});

test('opening the stream menu releases and detaches keyboard capture until gameplay resumes',()=>{
  const f=setup(),document=new EventTarget(),surface=new EventTarget();f.ack(f.pads[0]);
  f.input.attach(document,surface);f.clock.frame();
  const emit=()=>{const event=new Event('keydown',{cancelable:true});Object.assign(event,{code:'KeyW'});document.dispatchEvent(event);return event;};
  assert.equal(emit().defaultPrevented,true);
  f.input.suppress(true);
  assert.equal(emit().defaultPrevented,false,'a typed menu character must not be swallowed');
  const released=f.control.sent.filter(m=>m.type==='keyboard'&&m.pressed===false);
  assert.equal(released.length,1);
  f.input.suppress(false);
  f.clock.frame();assert.equal(emit().defaultPrevented,true);
  f.input.stop();
  assert.equal(emit().defaultPrevented,false);
});

test('a TV without pointer lock still forwards relative mouse movement inside the video surface',()=>{
  const document=new EventTarget(),surface=new EventTarget(),sent=[],failures=[];
  const keyboard=new PointerKeyboard(document,surface,m=>sent.push(m),m=>failures.push(m));
  const emit=(target,type,properties)=>{const event=new Event(type,{cancelable:true});Object.assign(event,properties);target.dispatchEvent(event);};
  keyboard.start();
  emit(surface,'mousedown',{buttons:1,clientX:10,clientY:10});
  emit(surface,'mousemove',{buttons:1,clientX:24,clientY:7});
  emit(document,'mouseup',{buttons:0,clientX:24,clientY:7});
  assert.deepEqual(failures,[]);
  assert.deepEqual(sent,[{type:'pointer',x:0,y:0,buttons:1},{type:'pointer',x:14,y:-3,buttons:1},{type:'pointer',x:0,y:0,buttons:0}]);
  keyboard.stop();
});
