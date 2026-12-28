import {controllerState,mappingSources,physicalButtons,physicalShortcut,controllerFamily} from './controller-mapping.mjs';
import {RumbleExecutor,haptics} from './rumble.mjs';
import {ControllerTuning} from './controller-tuning.mjs';
import {PointerKeyboard} from './pointer-keyboard.mjs';
import {padsNeutral} from './stream-overlay.mjs';

const digitalKeys=['buttons','startHeld'];
const analogKeys=['leftTrigger','rightTrigger','leftStickX','leftStickY','rightStickX','rightStickY'];
export class GameplayInput {
  constructor(mapping,navigator=globalThis.navigator,frame=globalThis,now=()=>performance.now(),tuning=null,overlay=null){
    Object.assign(this,{mapping,navigator,frame,now,overlay});this.channels=new Map();this.pads=new Map();
    this.tuning=tuning??new ControllerTuning(mapping.storage,mapping.canEdit);
    this.running=false;this.raf=null;this.epoch=0;this.nextId=0;this.suppressed=false;
    this.onFailure=()=>{};this.onDisconnect=()=>{};this.onStatus=()=>{};
  }
  attach(document,surface){this.pointer=new PointerKeyboard(document,surface,message=>this.send(message),reason=>this.onFailure(reason),shortcut=>{if(shortcut==='disconnect')this.onDisconnect();else this.overlay?.toggleStatistics();});}
  prepare(settings){this.stop();this.settings={...settings};this.map=this.mapping.session();this.tuningProfiles=this.tuning.session();
    // OFF does not construct the executor, inspect actuators, or schedule haptic work.
    this.rumble=settings.rumble?new RumbleExecutor(this.frame,this.now):null;
  }
  channel(channel){
    const reliable=channel.label==='control';
    if(!['control','gamepad'].includes(channel.label)||this.channels.has(channel.label)||
       reliable&&(!channel.ordered||channel.maxRetransmits!==null||channel.maxPacketLifeTime!==null)||
       !reliable&&(channel.ordered||channel.maxRetransmits!==0)){
      channel.close();this.onFailure('Invalid input channel');return;
    }
    const epoch=this.epoch;this.channels.set(channel.label,channel);
    channel.onmessage=event=>{if(epoch===this.epoch&&reliable)this.message(event.data);};
    channel.onclose=channel.onerror=()=>{if(epoch===this.epoch)(this.onTransportFailure??this.onFailure)('Controller connection closed');};
    channel.onopen=()=>{if(epoch===this.epoch&&this.running)this.schedule();};
  }
  send(message){if(this.suppressed)return;const channel=this.channels.get('control');
    if(channel?.readyState!=='open'||channel.bufferedAmount>65536)throw new Error('Controller channel is not ready');
    channel.send(JSON.stringify({v:2,...message}));}
  // An action the user asked for in the stream menu (a shortcut, typed text): it is sent even while the menu
  // masks gameplay input, and a channel that is not ready is reported to the caller.
  sendUser(message){const channel=this.channels.get('control');
    if(channel?.readyState!=='open'||channel.bufferedAmount>65536)throw new Error('Controller channel is not ready');
    channel.send(JSON.stringify({v:2,...message}));}
  sendButtons(message){
    if(this.suppressed)return;
    const text=JSON.stringify({v:2,...message});
    // Send the low-latency copy first, then the reliable fallback. Both carry
    // the same sequence; the gateway drops the duplicate.
    let sent=false;
    for(const label of ['gamepad','control']){
      const channel=this.channels.get(label);
      if(channel?.readyState!=='open'||channel.bufferedAmount>65536)continue;
      try{channel.send(text);sent=true;}catch(_){/* Try the other path. */}
    }
    if(!sent)throw new Error('Controller channel is not ready');
  }
  sendState(message){
    if(this.suppressed)return;
    const channel=this.channels.get('gamepad');
    if(channel?.readyState!=='open'||channel.bufferedAmount>65536)throw new Error('Controller channel is not ready');
    channel.send(JSON.stringify({v:2,...message}));
  }
  releaseHeld(){
    try{this.pointer?.release?.();}catch(_){/* Teardown releases the rest. */}
    for(const state of this.pads.values()){
      if(!state.ready)continue;
      try{
        this.sendButtons({type:'gamepad-buttons',controllerId:state.id,seq:++state.buttonSeq,buttons:0,startHeld:false});
        this.sendState({type:'gamepad-state',controllerId:state.id,seq:++state.seq,timestampMs:this.now(),buttons:0,startHeld:false,
          leftTrigger:0,rightTrigger:0,leftStickX:0,leftStickY:0,rightStickX:0,rightStickY:0});
      }catch(_){/* The gateway also neutralises a closed transport. */}
      state.last=null;
    }
  }
  suppress(on){
    const next=!!on;if(this.suppressed===next)return;
    if(next){this.releaseHeld();this.pointer?.stop();this.suppressed=true;}
    else{this.suppressed=false;this.waitForNeutral();for(const state of this.pads.values())state.last=null;}
  }
  start(){if(this.running)return;this.running=true;this.started=this.now();this.schedule();}
  waitForNeutral(){this.awaitNeutral=true;}
  schedule(){if(this.raf===null&&this.running)this.raf=this.frame.requestAnimationFrame(()=>{this.raf=null;this.poll();});}
  message(text){
    if(typeof text!=='string'||text.length>8192){this.onFailure('Invalid controller response');return;}
    let message;try{message=JSON.parse(text);}catch(_){this.onFailure('Invalid controller response');return;}
    if(message?.v!==2||!Number.isInteger(message.controllerId))return;
    const pad=[...this.pads.values()].find(p=>p.id===message.controllerId);if(!pad)return;
    if(message.type==='controller-status'){
      if(message.reliableButtons!==true||!Number.isInteger(message.controllerSlot)||message.controllerSlot<0||message.controllerSlot>=16){
        this.onFailure('Controller protocol is not supported');return;}
      if(pad.ready)return;pad.ready=true;
      try{for(const event of pad.edges)this.sendButtons(event);pad.edges.length=0;}catch(error){this.onFailure(error.message);}
    }else if(message.type==='rumble')this.rumble?.update(pad.id,message);
    else if(message.type==='mouse-mode'&&typeof message.active==='boolean')this.onStatus(message.active?'Mouse emulation is activated':'Mouse emulation is deactivated');
  }
  add(pad,now){
    if(this.pads.size>=16)throw new Error('Too many controllers');
    const device=haptics(pad,this.settings.rumble),id=++this.nextId;
    if(id>0xffffffff)throw new Error('Reconnect to continue using controllers');
    const family=controllerFamily(pad),map=Array.isArray(this.map)?this.map:this.map?.[family??'xbox']??null;
    const state={id,identity:pad.id,map,sources:map?mappingSources(map):null,ready:false,announced:now,seq:0,buttonSeq:0,edges:[],last:null,lastSent:-Infinity,
      suppressed:physicalButtons(pad),shortcut:null};
    this.pads.set(pad.index,state);this.rumble?.add(id,device);
    this.send({type:'gamepad-connected',controllerId:id,id:String(pad.id).slice(0,512),mapping:String(pad.mapping??'').slice(0,128),
      ...(this.tuningProfiles?.[family]?{tuning:this.tuningProfiles[family]}:{}),
      buttons:Math.min(pad.buttons.length,64),axes:Math.min(pad.axes.length,16),dualRumble:!!device?.dual,
      triggerRumble:!!device?.trigger,reliableButtons:true,mouseByStart:this.settings.mouseByStart});return state;
  }
  remove(index){const state=this.pads.get(index);if(!state)return;this.pads.delete(index);this.rumble?.remove(state.id);
    this.send({type:'gamepad-disconnected',controllerId:state.id});}
  poll(){
    if(!this.running)return;
    try{
      const now=this.now(),control=this.channels.get('control'),analog=this.channels.get('gamepad');
      const present=new Set(),pads=[];
      for(const pad of this.navigator.getGamepads?.()??[])if(pad?.connected){pads.push(pad);present.add(pad.index);}
      if(this.overlay?.isOpen()){
        this.overlay.handlePads(pads,now);
        this.rumble?.tick();this.schedule();return;
      }
      if(this.overlay?.isClosing()){
        this.overlay.tick(now,padsNeutral(pads));
        this.rumble?.tick();this.schedule();return;
      }
      if(this.suppressed){this.rumble?.tick();this.schedule();return;}
      if(control?.readyState!=='open'||analog?.readyState!=='open'){
        if(now-this.started>10000)throw new Error('Controller connection timed out');this.schedule();return;
      }
      if(this.awaitNeutral){if(!padsNeutral(pads)){this.schedule();return;}this.awaitNeutral=false;}
      this.pointer?.start();
      for(const pad of pads){
        let state=this.pads.get(pad.index);
        if(state&&state.identity!==pad.id){this.remove(pad.index);state=null;}
        if(!state)state=this.add(pad,now);
        if(!state.ready&&now-state.announced>3000)throw new Error('PC did not accept the controller');
        const raw=physicalButtons(pad);state.suppressed&=raw;
        const guide=!!(raw&(1<<16));
        if(guide&&!state.guide&&this.overlay?.open()){
          state.guide=true;
          this.overlay.handlePads(pads,now);
          break;
        }
        state.guide=guide;
        const shortcut=physicalShortcut(raw&~state.suppressed);
        if(shortcut&&shortcut!==state.shortcut){state.shortcut=shortcut;
          if(shortcut==='disconnect'){this.onDisconnect();if(!this.running)return;}
          else this.overlay?.toggleStatistics();
        }else if(!shortcut)state.shortcut=null;
        const value=controllerState(pad,shortcut?null:state.map,state.suppressed,shortcut?null:state.sources);
        if(!state.last||digitalKeys.some(key=>value[key]!==state.last[key])){
          const event={type:'gamepad-buttons',controllerId:state.id,seq:++state.buttonSeq,buttons:value.buttons,startHeld:value.startHeld};
          if(state.ready)this.sendButtons(event);else{if(state.edges.length>=128)throw new Error('Controller initialization queue is full');state.edges.push(event);}
        }
        if(state.ready&&(now-state.lastSent>=50||!state.last||analogKeys.some(key=>value[key]!==state.last[key]))){
          // Only analog snapshots are replaceable. A heartbeat repairs the final sample after packet loss.
          if(analog.bufferedAmount<=16384){analog.send(JSON.stringify({v:2,type:'gamepad-state',controllerId:state.id,
            seq:++state.seq,timestampMs:now,...value}));state.lastSent=now;state.blocked=null;}
          else{state.blocked??=now;if(now-state.blocked>=500)throw new Error('Controller connection is congested');}
        }
        state.last=value;
      }
      for(const index of this.pads.keys())if(!present.has(index))this.remove(index);
      this.rumble?.tick();
    }catch(error){this.onFailure(error.message);this.stop();return;}
    this.schedule();
  }
  stop(){
    this.awaitNeutral=false;
    this.running=false;++this.epoch;this.frame.cancelAnimationFrame(this.raf);this.raf=null;
    this.overlay?.terminate?.();
    this.suppressed=false;
    this.pointer?.stop();
    for(const index of this.pads.keys())try{this.remove(index);}catch(_){/* Closing the channel also neutralizes the gateway. */}
    this.pads.clear();this.rumble?.stop();this.rumble=null;
    for(const channel of this.channels.values()){channel.onopen=channel.onmessage=channel.onclose=channel.onerror=null;channel.close();}
    this.channels.clear();
  }
}
