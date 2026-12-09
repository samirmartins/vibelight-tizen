// Invoked by the menu's existing pad updates; no polling or host input here.
export class MappingTestSession {
  constructor(onExit,clock=globalThis){this.onExit=onExit;this.clock=clock;this.timer=null;this.pad=null;this.active=true;}
  update(pad){if(!this.active)return;
    const identity=pad?.connected?`${pad.index}:${pad.id}`:null;
    const guide=!!pad?.connected&&!!pad.buttons?.[16]?.pressed;
    if(!guide||identity!==this.pad)this.cancel();
    this.pad=identity;
    if(guide&&this.timer===null)this.timer=this.clock.setTimeout(()=>{
      this.timer=null;if(!this.active)return;this.active=false;this.onExit();
    },3000);
  }
  cancel(){this.clock.clearTimeout(this.timer);this.timer=null;}
  stop(){this.active=false;this.cancel();this.pad=null;}
}
