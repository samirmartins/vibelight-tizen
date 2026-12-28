// Event driven, gameplay only. No polling, keyboard capture or pointer lock in menus.
import {isBackKey} from './tv-platform.mjs';
const fixed={Backspace:8,Tab:9,Enter:13,Escape:27,ShiftLeft:16,ShiftRight:16,ControlLeft:17,ControlRight:17,
  AltLeft:18,AltRight:18,Pause:19,CapsLock:20,Space:32,PageUp:33,PageDown:34,End:35,Home:36,
  ArrowLeft:37,ArrowUp:38,ArrowRight:39,ArrowDown:40,Insert:45,Delete:46,MetaLeft:91,MetaRight:92,
  NumpadMultiply:106,NumpadAdd:107,NumpadSubtract:109,NumpadDecimal:110,NumpadDivide:111,
  NumLock:144,ScrollLock:145,Semicolon:186,Equal:187,Comma:188,Minus:189,Period:190,Slash:191,
  Backquote:192,BracketLeft:219,Backslash:220,BracketRight:221,Quote:222};
export function virtualKey(code){if(/^Key[A-Z]$/.test(code))return code.charCodeAt(3);
  if(/^Digit[0-9]$/.test(code))return code.charCodeAt(5);
  if(/^Numpad[0-9]$/.test(code))return 96+Number(code[6]);
  if(/^F([1-9]|1[0-9]|2[0-4])$/.test(code))return 111+Number(code.slice(1));return fixed[code]??null;}
export class PointerKeyboard {
  constructor(document,surface,send,onFailure,onShortcut=()=>{}){
    Object.assign(this,{document,surface,send,onFailure,onShortcut});
    this.running=false;this.keys=new Map();this.shortcutKeys=new Set();this.held=0;this.suppressed=0;this.listeners=[];this.epoch=0;
  }
  locked(){return this.document.pointerLockElement===this.surface;}
  transmit(message){try{this.send(message);}catch(error){this.onFailure(error.message);}}
  release(){
    for(const key of new Set(this.keys.values()))try{this.send({type:'keyboard',key,pressed:false,modifiers:0});}catch(_){}
    if(this.held)try{this.send({type:'pointer',x:0,y:0,buttons:0});}catch(_){}
    this.keys.clear();this.shortcutKeys.clear();this.held=0;this.suppressed=0;this.position=null;this.composing=false;this.wheelX=0;this.wheelY=0;
  }
  unlock(){this.release();if(this.locked())this.document.exitPointerLock?.();}
  start(){if(this.running)return;this.running=true;const epoch=++this.epoch;
    const listen=(target,type,fn,options)=>{if(!target?.addEventListener)return;target.addEventListener(type,fn,options);this.listeners.push(()=>target.removeEventListener(type,fn,options));};
    const key=event=>{
      if(!this.running||this.composing||event.isComposing||event.keyCode===229)return;
      if(isBackKey(event)&&(event.key!=='Escape'||event.keyCode===10009)){
        // The TV's Return key sends one Escape to the host per press, as the release does while streaming.
        if(event.type==='keydown'&&!event.repeat){
          event.preventDefault?.();
          this.transmit({type:'keyboard',key:27,pressed:true,modifiers:0});
          this.transmit({type:'keyboard',key:27,pressed:false,modifiers:0});
        }
        return;
      }
      const value=virtualKey(event.code)??(Number.isInteger(event.keyCode)&&event.keyCode>0&&event.keyCode<=255?event.keyCode:null);
      if(!value)return;event.preventDefault();const pressed=event.type==='keydown';
      const identity=event.code||String(value),wasHeld=this.keys.has(identity);
      if(this.shortcutKeys.has(identity)){if(!pressed)this.shortcutKeys.delete(identity);return;}
      if(event.repeat&&(!pressed||!wasHeld)||!pressed&&!wasHeld)return;
      if(pressed&&event.ctrlKey&&event.altKey&&event.shiftKey){
        if(!wasHeld&&(event.code==='KeyQ'||event.code==='KeyS')){this.shortcutKeys.add(identity);this.onShortcut(event.code==='KeyQ'?'disconnect':'diagnostics');return;}
        this.waitModifiers=true;
      }
      if(pressed)this.keys.set(identity,value);else this.keys.delete(identity);
      if(!pressed&&[...this.keys.values()].includes(value))return;
      this.transmit({type:'keyboard',key:value,pressed,modifiers:Number(!!event.shiftKey)|(Number(!!event.ctrlKey)<<1)|(Number(!!event.altKey)<<2)|(Number(!!event.metaKey)<<3),
        ...(event.repeat?{repeat:true}:{})});
      if(this.waitModifiers&&!event.ctrlKey&&!event.altKey&&!event.shiftKey){this.waitModifiers=false;this.unlock();}
    };
    listen(this.document,'keydown',key);listen(this.document,'keyup',key);
    listen(this.document,'compositionstart',()=>{if(this.running){this.release();this.composing=true;}});
    listen(this.document,'compositionend',event=>{
      if(!this.running||!this.composing)return;this.composing=false;
      const text=event.data;if(typeof text==='string'&&text.length&&!text.includes('\0')&&new TextEncoder().encode(text).length<=4096)this.transmit({type:'text',text});
    });
    listen(this.document,'pointerlockchange',()=>{if(!this.locked())this.release();});
    listen(this.document,'pointerlockerror',()=>{this.pendingCapture=false;this.pointerFallback=true;this.release();});
    listen(this.document,'visibilitychange',()=>{if(this.document.hidden)this.unlock();});
    listen(this.document.defaultView,'blur',()=>this.unlock());
    const pointer=event=>{
      if(!this.running)return;
      if(typeof this.surface.requestPointerLock!=='function')this.pointerFallback=true;
      if(!this.locked()&&!this.pointerFallback){
        if(event.type!=='mousedown'||this.pendingCapture)return;event.preventDefault();this.suppressed=event.buttons&31;this.pendingCapture=true;
        try{
          const result=this.surface.requestPointerLock();
          Promise.resolve(result).catch(()=>{if(this.running&&epoch===this.epoch){this.pointerFallback=true;this.release();}})
            .finally(()=>{if(epoch===this.epoch)this.pendingCapture=false;});
        }catch(error){this.pendingCapture=false;this.pointerFallback=true;this.release();}return;
      }
      event.preventDefault();const raw=event.buttons&31;this.suppressed&=raw;const buttons=raw&~this.suppressed;
      if(this.pointerFallback&&!this.locked()&&event.type==='mouseup'&&!this.held)return;
      const previous=this.position;
      const position=Number.isFinite(event.clientX)&&Number.isFinite(event.clientY)?{x:event.clientX,y:event.clientY}:null;
      const relative=(axis,other)=>Number.isFinite(event[axis])?event[axis]:previous&&position?position[other]-previous[other]:0;
      this.position=position;
      const x=Math.max(-32767,Math.min(32767,Math.round(relative('movementX','x')))),y=Math.max(-32767,Math.min(32767,Math.round(relative('movementY','y'))));
      if(x||y||buttons!==this.held)this.transmit({type:'pointer',x,y,buttons});this.held=buttons;
    };
    listen(this.surface,'mousemove',pointer);listen(this.surface,'mousedown',pointer);listen(this.document,'mouseup',pointer);
    listen(this.surface,'mouseleave',()=>{if(!this.locked()&&this.pointerFallback)this.release();});
    listen(this.surface,'contextmenu',event=>{if(this.locked()||this.pointerFallback)event.preventDefault();});
    listen(this.surface,'wheel',event=>{
      if((!this.locked()&&!this.pointerFallback)||!Number.isFinite(event.deltaX)||!Number.isFinite(event.deltaY))return;event.preventDefault();
      const round=value=>Math.sign(value)*Math.round(Math.abs(value));
      this.wheelX=(this.wheelX||0)+round(event.deltaX*1000);this.wheelY=(this.wheelY||0)-round(event.deltaY*1000);
      const x=Math.max(-32767,Math.min(32767,round(this.wheelX*5/1000))),y=Math.max(-32767,Math.min(32767,round(this.wheelY*5/1000)));
      this.wheelX-=x*200;this.wheelY-=y*200;if(x||y)this.transmit({type:'wheel-hires',x,y});
    },{passive:false});
  }
  stop(){if(!this.running)return;this.running=false;++this.epoch;
    for(const remove of this.listeners.splice(0))remove();this.unlock();this.pendingCapture=false;this.waitModifiers=false;
  }
}
