// In-stream menu shared by the TV UI. Input stays masked until every gesture
// that closed it is released, so the closing button never becomes a host press.
const CONFIG_KEY='vibelight.stream-overlay.v1';
export const RELEASE_TIMEOUT_MS=1500;
const REPEAT_DELAY_MS=400,REPEAT_INTERVAL_MS=120,NEUTRAL_AXIS=0.25,TOGGLE_GUARD_MS=250;

export function normalizeOverlayConfig(raw){
  let parsed=null;
  try{parsed=raw?JSON.parse(raw):null;}catch(_){parsed=null;}
  if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))parsed={};
  const value=Number(parsed.volumeStep);
  return {volumeStep:Math.max(1,Math.min(20,Math.round(Number.isFinite(value)?value:5)))};
}

export function padsNeutral(pads){
  for(const pad of pads??[]){
    if(!pad?.connected)continue;
    for(const button of pad.buttons??[])if(button?.pressed)return false;
    for(const axis of pad.axes??[])if(Math.abs(Number.isFinite(axis)?axis:0)>NEUTRAL_AXIS)return false;
  }
  return true;
}


export class StreamOverlay {
  constructor({input=null,volume=null,session=null,diagnostics=null,storage=null,clock=globalThis,shortcuts=null,text=null,
    now=()=>Date.now(),isInGame=()=>true,isHidden=()=>false,isStartup=()=>false,onState=()=>{},onResume=()=>{},onTextField=()=>{}}={}){
    Object.assign(this,{input,volume,session,diagnostics,storage,clock,shortcuts,text,now,isInGame,isHidden,isStartup,onState,onResume,onTextField});
    this.openState=false;this.closing=false;this.confirm=false;this.busy=false;this.focus=0;this.message='';
    // Submenus of WASM 4.0.7: a grid of shortcuts and a typed text field. The text never outlives the submenu.
    this.shortcutsOpen=false;this.textOpen=false;this.textBuffer='';this.shortcutColumn=0;this.textButton=1;
    this.mask=false;this.timer=null;this.pads=new Map();this.lastToggle=-Infinity;
  }
  isOpen(){return this.openState;} isClosing(){return this.closing;} isBusy(){return this.busy;}
  isConfirming(){return this.confirm;} focusIndex(){return this.focus;} error(){return this.message;}
  isShortcuts(){return this.shortcutsOpen;} isText(){return this.textOpen;} textValue(){return this.textBuffer;}
  setText(value){this.textBuffer=String(value??'');}
  shortcutIds(){return this.shortcuts?this.shortcuts.list().map(item=>item.id):[];}
  config(){return normalizeOverlayConfig(this.storage?.getItem?.(CONFIG_KEY)??null);}
  configure(patch){
    const value=normalizeOverlayConfig(JSON.stringify({volumeStep:patch?.volumeStep??this.config().volumeStep}));
    try{this.storage?.setItem?.(CONFIG_KEY,JSON.stringify(value));}catch(_){/* Storage stays optional. */}
    return value;
  }
  statisticsAvailable(){return typeof this.diagnostics?.toggle==='function';}
  actionIds(){
    const ids=['resume','volume','stats'];
    if(this.shortcuts)ids.push('shortcuts');
    if(this.text)ids.push('text');
    ids.push('disconnect','end');
    return ids;
  }
  actions(){
    return this.actionIds().map(id=>({id,enabled:id==='disconnect'||!this.busy&&
      (id!=='stats'||this.statisticsAvailable())}));
  }
  // Leaves every submenu and forgets typed text: the field never keeps anything.
  resetModes(){this.confirm=false;this.shortcutsOpen=false;this.textOpen=false;this.textBuffer='';}
  listSize(){return this.shortcutsOpen?this.shortcutIds().length+1:this.textOpen?3:this.confirm?2:this.actionIds().length;}
  suppress(value){
    const next=!!value;if(this.mask===next)return;this.mask=next;
    this.input?.suppress?.(next);
  }
  open(){
    if(this.openState||this.closing)return false;
    if(!this.isInGame()||this.isHidden()||this.isStartup())return false;
    if(this.session?.isPending?.()&&!this.session?.isEndingHostGame?.())return false;
    this.openState=true;this.resetModes();this.busy=false;this.message='';this.focus=0;this.pads.clear();
    this.suppress(true);this.onState('open');return true;
  }
  close(force=false){
    if(force){
      if(!this.openState&&!this.closing)return true;
      return this.terminate();
    }
    if(this.busy)return false;
    if(!this.openState)return false;
    this.openState=false;this.resetModes();this.busy=false;this.message='';
    this.closing=true;this.onState('closing');
    this.clock.clearTimeout(this.timer);
    this.timer=this.clock.setTimeout(()=>this.tick(this.now(),true),RELEASE_TIMEOUT_MS);
    return true;
  }
  // Keeps the mask while the stream stops; native termination releases it.
  hide(){
    this.shortcuts?.cancel?.();
    if(!this.openState)return false;
    this.openState=false;this.resetModes();this.busy=false;this.onState('hidden');return true;
  }
  terminate(){
    this.shortcuts?.cancel?.();
    this.endRequest=null;
    this.openState=false;this.closing=false;this.resetModes();this.busy=false;this.message='';
    this.clock.clearTimeout(this.timer);this.timer=null;this.pads.clear();
    this.suppress(false);this.onState('closed');return true;
  }
  toggle(){
    const now=this.now();
    if(now-this.lastToggle<TOGGLE_GUARD_MS)return false;
    this.lastToggle=now;
    return this.openState?this.close():this.open();
  }
  tick(now,neutral){
    if(!this.closing||!neutral)return false;
    this.closing=false;this.clock.clearTimeout(this.timer);this.timer=null;
    this.suppress(false);this.onState('closed');
    if(this.isInGame()&&!this.isHidden()&&!this.isStartup())this.onResume();
    return true;
  }
  move(direction){
    if(this.confirm){this.selectConfirm(this.focus===0?1:0);return;}
    const step=direction==='up'||direction==='left'?-1:1;
    if(this.shortcutsOpen||this.textOpen){
      const size=this.listSize();this.focus=(this.focus+step+size)%size;this.onState('focus');return;
    }
    const enabled=this.actions().map((action,index)=>action.enabled?index:-1).filter(index=>index>=0);
    if(!enabled.length)return;
    const current=enabled.indexOf(this.focus);
    const position=current<0?0:(current+step+enabled.length)%enabled.length;
    this.focus=enabled[position];this.onState('focus');
  }
  select(index){
    if(!this.openState||this.confirm)return false;
    if(!Number.isInteger(index)||index<0||index>=this.listSize())return false;
    if(!this.shortcutsOpen&&!this.textOpen&&!this.actions()[index].enabled)return false;
    this.focus=index;this.onState('focus');return true;
  }
  // The shortcuts form a grid (two columns) with Back below it: up and down move one row and keep the
  // column; Back remembers the column it was reached from.
  stepShortcutRow(down){
    const count=this.shortcutIds().length,current=this.focus,columns=2;
    if(!count)return;
    if(current<count)this.shortcutColumn=current%columns;
    const rows=Math.ceil(count/columns);let target;
    if(current>=count){
      target=down?this.shortcutColumn:(rows-1)*columns+this.shortcutColumn;
      // A short last row has nothing in this column: the row above keeps the column (WASM 4.0.8).
      if(!down&&target>=count)target-=columns;
    }else{
      const row=Math.floor(current/columns);
      if(down)target=row+1<rows?current+columns:count;
      else target=row>0?current-columns:count;
    }
    this.focus=target;this.onState('focus');
  }
  // Typed text: the field on top, Send and Back below. Up and down switch between the field and the
  // button row and return to the button they left.
  stepTextRow(){
    if(this.focus===0)this.focus=this.textButton;
    else{this.textButton=this.focus;this.focus=0;}
    this.onState('focus');
  }
  navigate(direction){
    if(this.shortcutsOpen&&(direction==='up'||direction==='down')){this.stepShortcutRow(direction==='down');return;}
    if(this.textOpen&&(direction==='up'||direction==='down')){this.stepTextRow();return;}
    if(this.confirm||this.shortcutsOpen||this.textOpen){this.move(direction);return;}
    if(this.actions()[this.focus]?.id==='volume'&&(direction==='left'||direction==='right')){
      this.adjustVolume(direction==='right'?1:-1);return;
    }
    this.move(direction);
  }
  accept(){
    if(this.busy){this.disconnect();return;}
    if(this.textOpen){
      if(this.focus===0)this.onTextField();       // the page opens the TV keyboard on the field
      else if(this.focus===1)this.sendText();
      else this.closeText();
      return;
    }
    if(this.shortcutsOpen){
      const ids=this.shortcutIds();
      if(this.focus>=ids.length){this.closeShortcuts();return;}
      if(this.shortcuts.send(ids[this.focus]))this.close();    // back to the game so the shortcut is seen at once
      else{this.closeShortcuts();this.message='Could not send the shortcut.';this.onState('error');}
      return;
    }
    if(this.confirm){
      if(this.focus===0)this.endGame();else this.cancelConfirm();
      return;
    }
    const id=this.actions()[this.focus]?.id;
    if(id==='resume')this.close();
    else if(id==='volume')this.toggleMute();
    else if(id==='stats')this.toggleStatistics();
    else if(id==='shortcuts')this.openShortcuts();
    else if(id==='text')this.openText();
    else if(id==='disconnect')this.disconnect();
    else if(id==='end')this.askEnd();
  }
  back(){
    if(this.busy){this.disconnect();return;}
    if(this.confirm){this.cancelConfirm();return;}
    if(this.shortcutsOpen){this.closeShortcuts();return;}
    if(this.textOpen){this.closeText();return;}
    this.close();
  }
  openShortcuts(){
    if(this.busy||!this.shortcutIds().length)return false;
    this.shortcutsOpen=true;this.message='';this.focus=0;this.onState('shortcuts');return true;
  }
  closeShortcuts(){
    this.shortcutsOpen=false;this.focus=this.actionIds().indexOf('shortcuts');this.onState('focus');return true;
  }
  openText(){
    if(this.busy||!this.text)return false;
    this.textOpen=true;this.textButton=1;this.message='';this.textBuffer='';this.focus=0;this.onState('text');return true;
  }
  closeText(){
    this.textOpen=false;this.textBuffer='';this.focus=this.actionIds().indexOf('text');this.onState('focus');return true;
  }
  sendText(){
    const result=this.text.send(this.textBuffer);
    if(result?.ok){this.textBuffer='';this.close();return true;}
    this.message=result?.reason==='empty'?'Type some text first.':result?.reason==='too-long'?'The text is too long.':'Could not send the text.';
    this.onState('error');return false;
  }
  askEnd(){
    if(this.busy)return false;
    this.confirm=true;this.message='';this.focus=1;this.onState('confirm');return true;
  }
  selectConfirm(index){
    if(!this.confirm||this.busy||(index!==0&&index!==1))return false;
    this.focus=index;this.onState('focus');return true;
  }
  cancelConfirm(){
    this.confirm=false;this.focus=this.actionIds().indexOf('end');this.onState('focus');return true;
  }
  fail(message){
    if(!this.openState&&!this.open())return false;
    this.message=message;this.onState('error');return true;
  }
  disconnect(){
    let ok=false;
    try{ok=this.session?.disconnect?.()===true;}catch(_){ok=false;}
    if(!ok){this.fail('Could not stop the stream.');return false;}
    this.hide();return true;
  }
  endGame(){
    if(this.busy)return false;
    const token={};this.endRequest=token;
    this.busy=true;this.resetModes();this.focus=this.actionIds().indexOf('disconnect');this.onState('busy');
    let request;
    try{request=this.session?.endHostGame?.();}catch(error){request=Promise.reject(error);}
    if(!request||typeof request.then!=='function'){
      this.busy=false;this.focus=this.actionIds().indexOf('end');this.fail('Could not close the game on the PC.');return false;
    }
    request.then(()=>{if(this.endRequest===token&&this.busy)this.hide();},()=>{
      if(this.endRequest!==token||!this.busy)return;
      this.busy=false;this.focus=this.actionIds().indexOf('end');this.fail('Could not close the game on the PC.');
    });
    return true;
  }
  statistics(){return this.statisticsAvailable()?(this.diagnostics.isVisible?.()??false):false;}
  statisticsRecording(){return this.statisticsAvailable()&&this.diagnostics.isRecording?.()===true;}
  toggleStatistics(){
    if(!this.statisticsAvailable()){this.fail('Statistics are unavailable in this build.');return false;}
    this.diagnostics.toggle();this.onState('statistics');return true;
  }
  mute(){return this.volume?.getMute?.()===true;}
  level(){const value=Number(this.volume?.getVolume?.());return Number.isFinite(value)?Math.max(0,Math.min(100,Math.round(value))):null;}
  adjustVolume(delta){
    if(!this.volume||!delta)return false;
    try{
      if(this.mute()&&typeof this.volume.setMute==='function')this.volume.setMute(false);
      if(typeof this.volume.getVolume==='function'&&typeof this.volume.setVolume==='function'){
        const current=this.level();if(current===null)return false;
        this.volume.setVolume(Math.max(0,Math.min(100,current+delta*this.config().volumeStep)));
      }else if(delta>0&&typeof this.volume.setVolumeUp==='function')this.volume.setVolumeUp();
      else if(delta<0&&typeof this.volume.setVolumeDown==='function')this.volume.setVolumeDown();
      else return false;
      this.onState('volume');return true;
    }catch(_){return false;}
  }
  toggleMute(){
    if(typeof this.volume?.setMute!=='function')return false;
    try{this.volume.setMute(!this.mute());this.onState('mute');return true;}catch(_){return false;}
  }
  directionOf(pad){
    const pressed=index=>!!pad?.buttons?.[index]?.pressed;
    const axis=index=>{const value=Number(pad?.axes?.[index]);return Number.isFinite(value)?value:0;};
    if(pressed(12)||axis(1)<-0.6)return 'up';
    if(pressed(13)||axis(1)>0.6)return 'down';
    if(pressed(14)||axis(0)<-0.6)return 'left';
    if(pressed(15)||axis(0)>0.6)return 'right';
    return null;
  }
  handlePad(pad,now){
    if(!this.openState||!pad?.connected)return false;
    const buttons=Array.from({length:17},(_,index)=>!!pad.buttons?.[index]?.pressed);
    let state=this.pads.get(pad.index);
    if(!state||state.id!==String(pad.id??'')){
      this.pads.set(pad.index,{id:String(pad.id??''),buttons,direction:this.directionOf(pad),nextRepeatAt:Infinity});
      return false;
    }
    const previous=state.buttons;
    state.buttons=buttons;
    if(buttons[16]&&!previous[16]){this.close();return true;}
    if(buttons[1]&&!previous[1]){this.back();return true;}
    if(buttons[0]&&!previous[0]){this.accept();return true;}
    const direction=this.directionOf(pad);
    if(direction!==state.direction){
      state.direction=direction;
      if(direction){state.nextRepeatAt=now+REPEAT_DELAY_MS;this.navigate(direction);return true;}
    }else if(direction&&now>=state.nextRepeatAt){
      state.nextRepeatAt=now+REPEAT_INTERVAL_MS;this.navigate(direction);return true;
    }
    return false;
  }
  handlePads(pads,now){
    const present=new Set(pads.map(pad=>pad.index));
    for(const index of this.pads.keys())if(!present.has(index))this.pads.delete(index);
    for(const pad of pads)if(this.handlePad(pad,now))break;
  }
}
