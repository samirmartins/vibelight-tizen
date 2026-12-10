// The stream menu of WASM 4.0.7: Shortcuts and Type text between Statistics and Disconnect.
import test from 'node:test';
import assert from 'node:assert/strict';
import {StreamOverlay} from '../platform/webrtc/src/stream-overlay.mjs';

class Clock{constructor(){this.now=0;this.tasks=new Map();this.next=0;}
  setTimeout(fn,ms){const id=++this.next;this.tasks.set(id,{fn,at:this.now+ms});return id;}
  clearTimeout(id){this.tasks.delete(id);}
  advance(ms){this.now+=ms;for(const [id,task] of [...this.tasks])if(task.at<=this.now){this.tasks.delete(id);task.fn();}}}
const ids=['esc','alt-tab','win','win-d','alt-enter','enter','alt-f4','ctrl-shift-esc','win-g'];
function create({shortcuts=true,text=true}={}){
  const clock=new Clock(),log={sent:[],cancels:0,texts:[],fieldRequests:0},results={shortcut:true,text:{ok:true}};
  const input={suppress(){}};
  const session={isPending:()=>false,isEndingHostGame:()=>false,disconnect:()=>true,endHostGame:()=>Promise.resolve()};
  const overlay=new StreamOverlay({clock,now:()=>clock.now,input,session,storage:null,
    shortcuts:shortcuts?{list:()=>ids.map(id=>({id,label:id})),send:id=>{log.sent.push(id);return results.shortcut;},cancel:()=>{log.cancels++;return true;}}:null,
    text:text?{send:value=>{log.texts.push(value);return results.text;},MAX_CHARACTERS:256}:null,
    onTextField:()=>{log.fieldRequests++;}});
  overlay.open();
  return {overlay,clock,log,results};
}
const openAction=(overlay,id)=>{overlay.select(overlay.actionIds().indexOf(id));overlay.accept();};

test('the actions are the release list, and only the available services add entries',()=>{
  assert.deepEqual(create().overlay.actionIds(),['resume','volume','stats','shortcuts','text','disconnect','end']);
  assert.deepEqual(create({shortcuts:false,text:false}).overlay.actionIds(),['resume','volume','stats','disconnect','end']);
  assert.deepEqual(create({text:false}).overlay.actionIds(),['resume','volume','stats','shortcuts','disconnect','end']);
});

test('confirming, ending and failing keep their focus on the right entry whatever the list length',()=>{
  const {overlay}=create(),end=overlay.actionIds().indexOf('end'),disconnect=overlay.actionIds().indexOf('disconnect');
  assert.deepEqual([end,disconnect],[6,5]);
  openAction(overlay,'end');
  assert.equal(overlay.isConfirming(),true);assert.equal(overlay.focusIndex(),1,'confirmation defaults to No');
  overlay.back();assert.equal(overlay.focusIndex(),end,'Back from the confirmation returns to End game on PC');
  openAction(overlay,'end');overlay.selectConfirm(0);overlay.accept();
  assert.equal(overlay.focusIndex(),disconnect,'while ending the focus is on Disconnect');
});

test('Shortcuts opens a grid, steps by rows keeping the column, and Back remembers the column',()=>{
  const {overlay}=create();
  openAction(overlay,'shortcuts');
  assert.equal(overlay.isShortcuts(),true);
  assert.deepEqual(overlay.shortcutIds(),ids);
  assert.equal(overlay.focusIndex(),0);
  for(const [direction,expected] of [['down',2],['down',4],['down',6],['down',8],['down',9],['down',0],['up',9],['up',8],['up',6],['up',4],['up',2],['up',0]]){
    overlay.navigate(direction);assert.equal(overlay.focusIndex(),expected,'column 0 '+direction);
  }
  overlay.navigate('right');assert.equal(overlay.focusIndex(),1);
  for(const [direction,expected] of [['down',3],['down',5],['down',7],['down',9],['up',7],['up',5],['up',3],['up',1],['up',9],['down',1]]){
    overlay.navigate(direction);assert.equal(overlay.focusIndex(),expected,'column 1 '+direction);
  }
  overlay.navigate('left');overlay.navigate('left');
  assert.equal(overlay.focusIndex(),9,'Left and Right move one entry through the list');
  overlay.select(9);overlay.navigate('right');assert.equal(overlay.focusIndex(),0,'Right from Back wraps to the first shortcut');
});

test('picking a shortcut sends it and returns to the game; a refusal reports it; Back leaves the grid',()=>{
  const {overlay,log,results}=create();
  openAction(overlay,'shortcuts');overlay.select(3);overlay.accept();
  assert.deepEqual(log.sent,['win-d']);assert.equal(overlay.isShortcuts(),false);assert.equal(overlay.isOpen(),false,'the menu closes so the shortcut is seen at once');
  const second=create();second.results.shortcut=false;
  openAction(second.overlay,'shortcuts');second.overlay.accept();
  assert.equal(second.overlay.isShortcuts(),false);assert.equal(second.overlay.isOpen(),true);
  assert.equal(second.overlay.error(),'Could not send the shortcut.');
  assert.equal(second.overlay.actionIds()[second.overlay.focusIndex()],'shortcuts','focus returns to the Shortcuts entry');
  const third=create();openAction(third.overlay,'shortcuts');third.overlay.select(9);third.overlay.accept();
  assert.equal(third.overlay.isShortcuts(),false,'the Back button leaves the grid');
  const fourth=create();openAction(fourth.overlay,'shortcuts');fourth.overlay.back();
  assert.equal(fourth.overlay.isShortcuts(),false);assert.equal(fourth.overlay.isOpen(),true,'Back goes one level up');
});

test('hiding or ending the stream releases held shortcut keys, a plain close lets the 40 ms hold finish',()=>{
  for(const leave of ['hide','terminate','force']){
    const {overlay,log}=create();
    openAction(overlay,'shortcuts');
    if(leave==='hide')overlay.hide();else if(leave==='terminate')overlay.terminate();else overlay.close(true);
    assert.ok(log.cancels>=1,leave+' cancels held keys');
    assert.equal(overlay.isShortcuts(),false,leave+' leaves the submenu');
  }
  const {overlay,log}=create();
  openAction(overlay,'shortcuts');overlay.select(3);overlay.accept();
  assert.equal(log.cancels,0,'a shortcut sent from the menu keeps its keys held until the service releases them');
});

test('Type text has a field, Send and Back; up and down switch rows and return to the button left',()=>{
  const {overlay,log}=create();
  openAction(overlay,'text');
  assert.equal(overlay.isText(),true);assert.equal(overlay.focusIndex(),0);
  overlay.accept();assert.equal(log.fieldRequests,1,'OK on the field asks the page to open the TV keyboard');
  overlay.navigate('down');assert.equal(overlay.focusIndex(),1,'down goes to Send first');
  overlay.navigate('right');assert.equal(overlay.focusIndex(),2);
  overlay.navigate('up');assert.equal(overlay.focusIndex(),0);
  overlay.navigate('down');assert.equal(overlay.focusIndex(),2,'down returns to the button left');
  overlay.navigate('right');assert.equal(overlay.focusIndex(),0,'Right wraps through the three controls');
});

test('Send reports empty, too long and failed text, and a good text returns to the game',()=>{
  const cases=[[{ok:false,reason:'empty'},'Type some text first.'],[{ok:false,reason:'too-long'},'The text is too long.'],[{ok:false,reason:'failed'},'Could not send the text.'],[{ok:false,reason:'no-stream'},'Could not send the text.']];
  for(const [result,message] of cases){
    const {overlay,results}=create();results.text=result;
    openAction(overlay,'text');overlay.setText('hello');overlay.select(1);overlay.accept();
    assert.equal(overlay.error(),message);assert.equal(overlay.isText(),true,'the field stays open after a failure');
  }
  const {overlay,log}=create();
  openAction(overlay,'text');overlay.setText('olá 😀');overlay.select(1);overlay.accept();
  assert.deepEqual(log.texts,['olá 😀']);assert.equal(overlay.isOpen(),false,'a sent text closes the menu');
  const back=create();openAction(back.overlay,'text');back.overlay.setText('typed');back.overlay.select(2);back.overlay.accept();
  assert.equal(back.overlay.isText(),false);assert.equal(back.overlay.textValue(),'','leaving forgets the text');
  assert.equal(back.overlay.actionIds()[back.overlay.focusIndex()],'text','focus returns to the Type text entry');
  const out=create();openAction(out.overlay,'text');out.overlay.setText('x');out.overlay.back();
  assert.equal(out.overlay.isText(),false);assert.equal(out.overlay.textValue(),'');
});

test('no submenu opens while the game is being ended',()=>{
  const {overlay}=create();
  overlay.endGame();
  assert.equal(overlay.isBusy(),true);
  openAction(overlay,'shortcuts');assert.equal(overlay.isShortcuts(),false);
  openAction(overlay,'text');assert.equal(overlay.isText(),false);
});
