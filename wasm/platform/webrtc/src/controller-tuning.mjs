import {objectFromEntries} from './compatibility.mjs';
import {families} from './controller-mapping.mjs';

export const tuningProfileDefaults=()=>({enabled:false,deadzone:0,curve:1,invertLeft:0,invertRight:0,swapSticks:false,triggerThreshold:0});
export const tuningDefaults=()=>({version:2,profiles:objectFromEntries(families.map(f=>[f,tuningProfileDefaults()]))});
function validProfile(p){return p&&typeof p.enabled==='boolean'&&typeof p.swapSticks==='boolean'&&
  Number.isFinite(p.deadzone)&&p.deadzone>=0&&p.deadzone<=.5&&Number.isFinite(p.curve)&&p.curve>=.5&&p.curve<=2&&
  Number.isFinite(p.triggerThreshold)&&p.triggerThreshold>=0&&p.triggerThreshold<=.5&&
  [p.invertLeft,p.invertRight].every(v=>Number.isInteger(v)&&v>=0&&v<=3);}
export const validTuning=value=>value?.version===2&&families.every(f=>validProfile(value.profiles?.[f]));
export class ControllerTuning {
  constructor(storage,canEdit=()=>true){this.storage=storage;this.canEdit=canEdit;}
  load(){try{
    const value=JSON.parse(this.storage.getItem('vibelight.webrtc.controller-tuning.v2'));
    if(validTuning(value))return value;
    const old=JSON.parse(this.storage.getItem('vibelight.webrtc.controller-tuning.v1'));
    if(old?.version===1&&validProfile(old))return {version:2,profiles:objectFromEntries(families.map(f=>[f,{...old}]))};
  }catch(_){}return tuningDefaults();}
  save(value){if(!this.canEdit()||!validTuning(value))throw new Error('Tuning may only be saved in menus');
    this.storage.setItem('vibelight.webrtc.controller-tuning.v2',JSON.stringify(value));}
  reset(value,family){if(!validTuning(value)||!families.includes(family))return false;value.profiles[family]=tuningProfileDefaults();return true;}
  session(){const value=this.load();if(families.every(f=>!value.profiles[f].enabled))return null;
    return Object.freeze(objectFromEntries(families.map(f=>{const p=value.profiles[f];return [f,p.enabled?Object.freeze({
      enabled:true,deadzoneX1000:Math.round(p.deadzone*1000),curveX100:Math.round(p.curve*100),
      invertLeft:p.invertLeft,invertRight:p.invertRight,swapSticks:p.swapSticks,
      triggerThresholdX1000:Math.round(p.triggerThreshold*1000)}):null];})));}
}
