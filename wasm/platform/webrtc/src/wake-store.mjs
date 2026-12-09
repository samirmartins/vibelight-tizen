// Per-gateway WoL MAC storage. The MAC belongs to the physical adapter, not to
// the gateway credential record, so it lives beside them instead of widening it.
import {validWakeMac} from './wake-service.mjs';
import {isHex} from './trust-store.mjs';
const key='vibelight.webrtc.wake.v1';
// The MAC the PC last reported while it was online (WASM 4.0.7 keeps host.macAddress the same way). A MAC the
// user saved always wins; this one only fills the gap so wake and play works after one online visit.
const reportedKey='vibelight.webrtc.wake-reported.v1';
function readEntries(storage,name){
  try{
    const raw=storage?.getItem(name);
    if(raw?.length>8192)throw new Error('Oversized wake store');
    const parsed=JSON.parse(raw);
    if(parsed?.version===1&&Array.isArray(parsed.entries))
      return parsed.entries.filter(entry=>isHex(entry?.fingerprint,64)&&validWakeMac(entry?.mac)).slice(0,16);
  }catch(_){/* Corrupt or missing: start empty. */}
  return [];
}
export class WakeStore {
  constructor(storage){
    this.storage=storage;
    this.entries=readEntries(storage,key);
    this.reported=readEntries(storage,reportedKey);
  }
  read(){return this.entries.map(entry=>({...entry}));}
  mac(fingerprint){return this.entries.find(entry=>entry.fingerprint===fingerprint)?.mac??null;}
  save(fingerprint,mac){
    if(!isHex(fingerprint,64)||!validWakeMac(mac))throw new Error('Invalid wake address');
    this.entries=[{fingerprint,mac},...this.entries.filter(entry=>entry.fingerprint!==fingerprint)].slice(0,16);
    this.persist();return mac;
  }
  reportedMac(fingerprint){return this.reported.find(entry=>entry.fingerprint===fingerprint)?.mac??null;}
  rememberReported(fingerprint,mac){
    const value=String(mac??'').toLowerCase();
    if(!isHex(fingerprint,64)||!validWakeMac(value))return false;
    if(this.reportedMac(fingerprint)===value)return true;
    this.reported=[{fingerprint,mac:value},...this.reported.filter(entry=>entry.fingerprint!==fingerprint)].slice(0,16);
    this.persistReported();return true;
  }
  // The MAC used to wake this PC: the one the user saved, otherwise the one it reported.
  wakeMac(fingerprint){return this.mac(fingerprint)??this.reportedMac(fingerprint);}
  forget(fingerprint){
    if(!isHex(fingerprint,64))return false;
    const next=this.entries.filter(entry=>entry.fingerprint!==fingerprint);
    const reported=this.reported.filter(entry=>entry.fingerprint!==fingerprint);
    if(next.length===this.entries.length&&reported.length===this.reported.length)return false;
    if(next.length!==this.entries.length){this.entries=next;this.persist();}
    if(reported.length!==this.reported.length){this.reported=reported;this.persistReported();}
    return true;
  }
  clear(){this.entries=[];this.reported=[];this.persist();this.persistReported();return true;}
  persist(){
    try{this.storage.setItem(key,JSON.stringify({version:1,entries:this.entries}));return true;}
    catch(_){return false;}
  }
  persistReported(){
    try{this.storage.setItem(reportedKey,JSON.stringify({version:1,entries:this.reported}));return true;}
    catch(_){return false;}
  }
}
