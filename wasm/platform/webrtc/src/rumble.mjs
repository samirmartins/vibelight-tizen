// Default's coalescing, cooldown, watchdog and stale-promise policies; no WASM heap.
const zero=Object.freeze([0,0,0,0]);
export function haptics(pad,enabled){
  if(!enabled)return null;
  const actuator=pad.vibrationActuator??pad.hapticActuators?.[0];
  if(!actuator)return null;
  const effects=actuator.effects?Array.from(actuator.effects):null;
  const dual=typeof actuator.pulse==='function'||typeof actuator.playEffect==='function'&&
    (!effects||effects.includes('dual-rumble'));
  const trigger=typeof actuator.playEffect==='function'&&!!effects?.includes('trigger-rumble');
  return dual||trigger?{actuator,dual,trigger}:null;
}
export class RumbleExecutor {
  constructor(clock=globalThis,now=()=>performance.now()){this.clock=clock;this.now=now;this.pads=new Map();this.task=null;}
  add(id,device){if(!device)return;this.remove(id);this.pads.set(id,{...device,wanted:zero,last:zero,
    next:0,renewed:0,pending:0,since:0,generation:0,attempt:0,retry:false,unsupported:false});}
  update(id,message){const state=this.pads.get(id);if(!state)return;
    const values=[message.strongMagnitude,message.weakMagnitude,message.leftTrigger,message.rightTrigger];
    if(values.some(value=>!Number.isFinite(value)||value<0||value>1))return;
    state.wanted=state.trigger?values:[values[0],values[1],0,0];this.tick();}
  due(state,now){const stopped=state.wanted.every(v=>v===0),changed=state.wanted.some((v,i)=>v!==state.last[i]);
    if(stopped&&changed)return true;
    return now>=state.next&&(!state.unsupported||stopped)&&(state.retry||changed||!stopped&&now-state.renewed>=400);}
  tick(){if(this.task!==null)return;const now=this.now();for(const state of this.pads.values())if(this.due(state,now)){
    this.task=this.clock.setTimeout(()=>{this.task=null;this.pump();},0);return;}}
  invalidate(state){++state.generation;state.pending=0;state.since=0;}
  claim(state,result,failed){if(!result||typeof result.then!=='function')return;
    const generation=state.generation;if(!state.pending)state.since=this.now();++state.pending;
    const settle=()=>{if(generation!==state.generation)return false;if(state.pending)--state.pending;
      if(!state.pending)state.since=0;return true;};
    result.then(()=>{settle();},error=>{if(settle())failed?.(error);});}
  reset(state,failed){const a=state.actuator;
    if(typeof a.reset==='function')this.claim(state,a.reset(),failed);
    else if(typeof a.pulse==='function')this.claim(state,a.pulse(0,0),failed);
    else if(typeof a.playEffect==='function')this.claim(state,a.playEffect(state.trigger?'trigger-rumble':'dual-rumble',
      {duration:0,startDelay:0,strongMagnitude:0,weakMagnitude:0,leftTrigger:0,rightTrigger:0}),failed);}
  pump(){const now=this.now();for(const state of this.pads.values()){
    if(!this.due(state,now))continue;const stopped=state.wanted.every(v=>v===0);
    if(!stopped&&state.pending>=2){if(now-state.since<750){state.next=now+100;continue;}this.invalidate(state);}
    state.last=state.wanted;state.renewed=now;state.retry=false;if(!stopped)state.next=now+100;
    else this.invalidate(state); // Stop bypasses cooldown without erasing the last start deadline.
    const attempt=++state.attempt,generation=state.generation;
    const failed=error=>{if(attempt!==state.attempt||generation!==state.generation)return;
      state.unsupported=error?.name==='NotSupportedError';state.retry=!state.unsupported;
      state.next=Math.max(state.next,this.now()+400);};
    try{if(stopped)this.reset(state,failed);
      else if(typeof state.actuator.playEffect==='function'){
        const [strongMagnitude,weakMagnitude,leftTrigger,rightTrigger]=state.wanted;
        this.claim(state,state.actuator.playEffect(state.trigger?'trigger-rumble':'dual-rumble',
          {startDelay:0,duration:500,strongMagnitude,weakMagnitude,leftTrigger,rightTrigger}),failed);
      }else this.claim(state,state.actuator.pulse(Math.max(...state.wanted),500),failed);
    }catch(error){failed(error);}
  }}
  remove(id){const state=this.pads.get(id);if(!state)return;this.pads.delete(id);this.invalidate(state);++state.attempt;
    try{this.reset(state);}catch(_){}if(!this.pads.size){this.clock.clearTimeout(this.task);this.task=null;}}
  stop(){this.clock.clearTimeout(this.task);this.task=null;for(const id of this.pads.keys())this.remove(id);}
}
