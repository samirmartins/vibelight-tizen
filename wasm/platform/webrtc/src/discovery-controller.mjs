import {ConnectionError,connectionFailure} from './connection-errors.mjs';
import {endpoint} from './gateway-address.mjs';
import {lanWebSocketUrl} from './native-websocket.mjs';

export function discoveryHosts(value){
  if(!value||!Array.isArray(value.hosts)||value.hosts.length>16)throw new ConnectionError('discovery-response');
  const seen=new Set(),hosts=[];
  for(const item of value.hosts){
    if(!item||typeof item.host!=='string'||
        typeof item.name!=='string'||!item.name.trim()||item.name.length>96||/[\u0000-\u001f\u007f]/.test(item.name))
      throw new ConnectionError('discovery-response');
    let target;try{target=endpoint(item.host,item.port);lanWebSocketUrl(target.host,target.port);}catch(_){throw new ConnectionError('discovery-response');}
    const key=target.host+':'+target.port;
    if(!seen.has(key)){seen.add(key);hosts.push({...target,name:item.name.trim(),deviceKind:item.deviceKind==='android'?'android':'pc',
      fingerprint:/^[0-9a-f]{64}$/.test(item.fingerprint)?item.fingerprint:null});}
  }
  return hosts;
}

// A short-lived menu adapter; never shares a game's signaling channel.
export class DiscoveryController {
  constructor(network,networkInfo,canSearch,{crypto=globalThis.crypto,onState=()=>{}}={}){
    Object.assign(this,{network,networkInfo,canSearch,crypto,onState});this.generation=0;this.active=false;
  }
  cancel(){++this.generation;this.active=false;this.network.close('Discovery cancelled');}
  async search(){
    if(!this.canSearch())return;
    this.cancel();const generation=this.generation;this.active=true;
    const current=()=>generation===this.generation&&this.canSearch();
    this.onState({state:'searching',hosts:[]});
    try{
      const bytes=new Uint8Array(16);
      try{this.crypto.getRandomValues(bytes);}catch(_){throw new ConnectionError('tv-randomness-unavailable');}
      const nonce=Array.from(bytes,byte=>byte.toString(16).padStart(2,'0')).join('');
      // The adapter validates real subnet information; never guess a mask.
      let info={ip:'',mask:''};try{info=await this.networkInfo();}catch(_){/* Manual pairing stays available. */}
      if(!current())return;
      const response=await this.network.request('discover',{nonce,ip:info.ip??'',mask:info.mask??'',ports:info.ports??[8000]},10000);
      if(!current())return;
      const hosts=discoveryHosts(response);this.onState({state:hosts.length?'found':response.complete===false?'partial':'empty',hosts});return hosts;
    }catch(error){if(current())this.onState({state:'failed',hosts:[],code:connectionFailure(error,'discovery-unavailable').code});}
    finally{if(generation===this.generation){this.active=false;this.network.close('Discovery finished');}}
  }
}
