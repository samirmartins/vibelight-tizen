import {objectFromEntries} from './compatibility.mjs';
// Permutation and analog-trigger constraints adapted from VibeLight default.
const key='vibelight.webrtc.controller-mapping.v1';
export const buttonNames=Object.freeze(['Cross / A','Circle / B','Square / X','Triangle / Y',
  'L1 / LB','R1 / RB','L2 / LT','R2 / RT','Create / Back','Options / Start',
  'L3 / LS click','R3 / RS click','D-pad up','D-pad down','D-pad left','D-pad right','PS / Guide']);
export const families=Object.freeze(['xbox','playstation','nintendo']);
const identity=()=>Array.from({length:17},(_,i)=>i);
export const mappingDefaults=()=>({version:2,profiles:objectFromEntries(families.map(family=>[family,{map:identity()}]))});
const trigger=index=>index===6||index===7;
function validMap(map){return Array.isArray(map)&&map.length===17&&map[16]===16&&new Set(map).size===17&&
  map.every((target,source)=>Number.isInteger(target)&&target>=0&&target<17&&trigger(source)===trigger(target));}
export function validMapping(value){return value?.version===2&&families.every(family=>validMap(value.profiles?.[family]?.map));}
export function assignMapping(value,source,target,family='xbox'){
  if(!validMapping(value)||!families.includes(family)||!Number.isInteger(source)||!Number.isInteger(target)||source<0||source>15||target<0||target>15||trigger(source)!==trigger(target))return false;
  const map=value.profiles[family].map,other=map.indexOf(target),previous=map[source];map[source]=target;map[other]=previous;return true;
}
// Same structured vendor precedence and family names as the canonical 4.0.4 source.
export function controllerFamily(pad){
  const id=String(pad?.id??'').toLowerCase();
  const vendor=id.match(/\bvendor\s*:\s*(?:0x)?([0-9a-f]{4})\b/)||id.match(/^([0-9a-f]{4})[-:]([0-9a-f]{4})(?:[-:\s]|$)/)||id.match(/\bvid_([0-9a-f]{4})(?:&|\b)/);
  if(vendor){if(vendor[1]==='054c')return 'playstation';if(vendor[1]==='045e')return 'xbox';if(vendor[1]==='057e')return 'nintendo';}
  if(/playstation|dualsense|dualshock|sony/.test(id))return 'playstation';
  if(/xbox|xinput|x-box|microsoft|360/.test(id))return 'xbox';
  if(/nintendo|switch|joy-con|pro controller/.test(id))return 'nintendo';return null;
}
export class ControllerMapping {
  constructor(storage,canEdit=()=>true){this.storage=storage;this.canEdit=canEdit;}
  load(){try{
    const value=JSON.parse(this.storage.getItem('vibelight.webrtc.controller-mapping.v2'));
    if(validMapping(value))return value;
    const old=JSON.parse(this.storage.getItem(key));
    if(old?.version===1&&typeof old.enabled==='boolean'&&validMap(old.map)){
      const value=mappingDefaults();if(old.enabled)for(const family of families)value.profiles[family].map=[...old.map];return value;
    }
  }catch(_){}return mappingDefaults();}
  save(value){if(!this.canEdit()||!validMapping(value))throw new Error('Mapping may only be saved in menus');
    this.storage.setItem('vibelight.webrtc.controller-mapping.v2',JSON.stringify(value));}
  reset(value,family){if(!validMapping(value)||!families.includes(family))return false;value.profiles[family].map=identity();return true;}
  session(){const value=this.load();
    if(families.every(family=>value.profiles[family].map.every((target,source)=>target===source)))return null;
    return Object.freeze(objectFromEntries(families.map(family=>[family,Object.freeze([...value.profiles[family].map])])));
  }
}
const indices=[0,1,2,3,4,5,8,9,10,11,12,13,14,15,16];
export function mappingSources(map){const sources=Array.from({length:17},(_,i)=>i);
  if(map)map.forEach((target,source)=>{sources[target]=source;});return sources;}
const clamp=(value,min,max)=>Number.isFinite(value)?Math.max(min,Math.min(max,value)):0;
export function physicalButtons(pad){let mask=0;for(let i=0;i<Math.min(pad.buttons.length,19);++i)
  if(pad.buttons[i]?.pressed)mask|=1<<i;return mask;}
export function physicalShortcut(mask){
  // Triggers do not participate; shortcuts remain physical under remapping.
  const digital=mask&0x1ff3f;
  return digital===((1<<8)|(1<<9)|(1<<4)|(1<<5))?'disconnect':
    digital===((1<<8)|(1<<4)|(1<<5)|(1<<2))?'diagnostics':null;
}
export function controllerState(pad,map=null,suppressed=0,sources=map?mappingSources(map):null){
  let buttons=0;const raw=physicalButtons(pad)&~suppressed;
  for(let bit=0;bit<indices.length;++bit){const destination=indices[bit],source=sources?sources[destination]:destination;
    if(raw&(1<<source))buttons|=1<<bit;}
  const value=target=>{const source=sources?sources[target]:target;
    return suppressed&(1<<source)?0:clamp(pad.buttons[source]?.value??Number(!!pad.buttons[source]?.pressed),0,1);};
  return {buttons,startHeld:!!(raw&(1<<9)),leftTrigger:value(6),rightTrigger:value(7),
    leftStickX:clamp(pad.axes[0],-1,1),leftStickY:clamp(pad.axes[1],-1,1),
    rightStickX:clamp(pad.axes[2],-1,1),rightStickY:clamp(pad.axes[3],-1,1)};
}
