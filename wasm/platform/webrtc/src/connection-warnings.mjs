// Canonical connection-warning banner state from the 4.0.4 messages.js flow.
// The banner is deliberately excluded from MenuI18n in the canonical page, so
// the text stays as-is. This service owns no timer, DOM, log or request: the
// view renders state() and the opt-in diagnostics sampler is not involved.
export const CONNECTION_WARNING_TEXT='Video stream unstable. Check connection or settings.';

export class ConnectionWarnings {
  constructor({disabled=false}={}){this.disabled=disabled===true;this.visible=false;}
  state(){return {visible:this.visible,text:this.visible?CONNECTION_WARNING_TEXT:''};}
  update(state){
    if(state!=='poor'&&state!=='okay')return false;
    const visible=!this.disabled&&state==='poor';
    if(visible===this.visible)return false;
    this.visible=visible;
    return true;
  }
  setDisabled(value){
    const disabled=value===true;
    if(disabled===this.disabled)return false;
    this.disabled=disabled;
    // Disabling hides the banner and never leaves a pending poor state behind.
    if(disabled)this.visible=false;
    return true;
  }
  reset(){if(!this.visible)return false;this.visible=false;return true;}
}
