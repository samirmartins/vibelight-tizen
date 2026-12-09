// Menu-side controller identity, ported from WASM 4.0.7 platform/controller-identity.js (GPL-3.0).
// Detection is name/VID based and cached; the module never reads or logs a full controller id outside this
// file. No timer, frame loop or network work exists here. The streaming publisher's canonical rules in WASM
// (`_gpControllerType`) are the same vendor/name rules as `detect`, so `detect` serves both.
//
// Local differences: an ES module factory over an injected scope and document instead of a classic-script
// global, and no dependency on the native publisher; everything else, including the labels, the player list
// and the guide localization, is the release's.
const FAMILIES=['xbox','playstation','nintendo'];

export function detect(value){
  const id=String(value||'').toLowerCase();
  const vendor=id.match(/\bvendor\s*:\s*(?:0x)?([0-9a-f]{4})\b/)||
    id.match(/^([0-9a-f]{4})[-:]([0-9a-f]{4})(?:[-:\s]|$)/)||
    id.match(/\bvid_([0-9a-f]{4})(?:&|\b)/);
  if(vendor){
    if(vendor[1]==='054c')return 'playstation';
    if(vendor[1]==='045e')return 'xbox';
    if(vendor[1]==='057e')return 'nintendo';
  }
  if(/playstation|dualsense|dualshock|sony/.test(id))return 'playstation';
  if(/xbox|xinput|x-box|microsoft|360/.test(id))return 'xbox';
  if(/nintendo|switch|joy-con|pro controller/.test(id))return 'nintendo';
  return 'unknown';
}

export function labels(family){
  family=FAMILIES.indexOf(family)!==-1?family:'xbox';
  if(family==='playstation'){
    return {accept:'✕',back:'○',face2:'□',face3:'△',lb:'L1',rb:'R1',lt:'L2',rt:'R2',select:'Create',start:'Options',guide:'PS'};
  }
  if(family==='nintendo'){
    return {accept:'A',back:'B',face2:'X',face3:'Y',lb:'L',rb:'R',lt:'ZL',rt:'ZR',select:'-',start:'+',guide:'HOME'};
  }
  return {accept:'A',back:'B',face2:'X',face3:'Y',lb:'LB',rb:'RB',lt:'LT',rt:'RT',select:'View',start:'Menu',guide:'Guide'};
}

export function createControllerIdentity({document=globalThis.document,scope=globalThis}={}){
  const cache=Object.create(null);
  let guideIndex=null;

  function familyOf(gamepad){
    if(!gamepad)return 'unknown';
    const id=String(gamepad.id||'');
    if(cache[id]===undefined)cache[id]=detect(id);
    return cache[id];
  }
  function padsNow(){
    try{return scope.navigator?.getGamepads?scope.navigator.getGamepads():[];}
    catch(e){return [];}
  }
  function familyAt(index){
    const pads=padsNow();
    for(let i=0;i<pads.length;i++){
      if(pads[i]&&pads[i].connected&&pads[i].index===index)return familyOf(pads[i]);
    }
    return 'unknown';
  }
  function players(){
    const pads=padsNow(),list=[];
    for(let i=0;i<pads.length;i++){
      if(pads[i]&&pads[i].connected)list.push({index:pads[i].index,family:familyOf(pads[i])});
    }
    list.sort((a,b)=>a.index-b.index);
    return list.slice(0,4).map((pad,position)=>({player:position+1,index:pad.index,family:pad.family}));
  }
  function primaryFamily(){
    const list=players();
    return list.length?list[0].family:'unknown';
  }
  function translate(value){
    return scope.MenuI18n&&typeof scope.MenuI18n.text==='function'?scope.MenuI18n.text(value):value;
  }
  function familyName(family){
    if(family==='xbox')return 'Xbox';
    if(family==='playstation')return 'PlayStation';
    if(family==='nintendo')return 'Switch';
    return translate('Gamepad');
  }
  function acceptButton(){return 0;}
  function backButton(){return 1;}

  function refreshPlayers(){
    const node=document.getElementById('controllerPlayers');
    if(!node)return;
    const list=players();
    if(!list.length||scope.isInGame===true||document.hidden){
      node.hidden=true;
      node.textContent='';
      return;
    }
    const text=list.map(pad=>translate('Controller '+pad.player)+' · '+familyName(pad.family)).join(' | ');
    if(node.textContent!==text)node.textContent=text;
    node.hidden=false;
  }

  function setGuideIndex(index){guideIndex=typeof index==='number'?index:null;}

  function localizeGuide(index){
    if(typeof document.querySelectorAll!=='function')return;
    const selectedIndex=typeof index==='number'?index:guideIndex;
    const family=typeof selectedIndex==='number'?familyAt(selectedIndex):primaryFamily(),set=labels(family);
    guideIndex=null;
    const nodes=document.querySelectorAll('#navGuideDialogText [data-gamepad]');
    for(let i=0;i<nodes.length;i++){
      const key=nodes[i].getAttribute('data-gamepad');
      if(set[key]!==undefined)nodes[i].textContent=set[key];
    }
    const familyNode=document.getElementById('navGuideFamily');
    if(familyNode)familyNode.textContent=family==='unknown'?'':'('+familyName(family)+')';
    if(typeof document.getElementById==='function'&&typeof document.createElement==='function'){
      const list=document.getElementById('navGuideDialogText');
      let hint=document.getElementById('navGuideInGameHint');
      if(list&&!hint){
        hint=document.createElement('li');
        hint.id='navGuideInGameHint';
        hint.className='navGuideDialogControls';
        const key=document.createElement('span');
        key.id='navGuideInGameKey';
        key.className='navGuideGamepadText';
        key.setAttribute('data-gamepad','guide');
        const text=document.createElement('span');
        text.id='navGuideInGameText';
        hint.appendChild(key);
        hint.appendChild(text);
        list.appendChild(hint);
      }
      if(hint){
        const hintKey=document.getElementById('navGuideInGameKey');
        const hintText=document.getElementById('navGuideInGameText');
        if(hintKey)hintKey.textContent=set.guide;
        if(hintText)hintText.textContent=' '+translate('— In a game, open the stream menu.');
      }
    }
  }

  const onVisible=()=>{if(!document.hidden)refreshPlayers();};
  let started=false;
  function start(){
    if(started)return;
    started=true;
    scope.addEventListener?.('gamepadconnected',refreshPlayers);
    scope.addEventListener?.('gamepaddisconnected',refreshPlayers);
    document.addEventListener('visibilitychange',onVisible);
    refreshPlayers();
  }
  function stop(){
    if(!started)return;
    started=false;
    scope.removeEventListener?.('gamepadconnected',refreshPlayers);
    scope.removeEventListener?.('gamepaddisconnected',refreshPlayers);
    document.removeEventListener('visibilitychange',onVisible);
  }

  return {detect,familyOf,familyAt,players,primaryFamily,familyName,labels,acceptButton,backButton,
    refreshPlayers,localizeGuide,setGuideIndex,start,stop};
}
