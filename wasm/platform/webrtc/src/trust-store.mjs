import {endpoint as gatewayEndpoint} from './gateway-address.mjs';
export const endpoint=gatewayEndpoint;
const key='vibelight.webrtc.trust.v1';
export const isHex=(value,length)=>typeof value==='string'&&new RegExp(`^[0-9a-f]{${length}}$`).test(value);
function record(value) {
  if(!value||typeof value!=='object'||Array.isArray(value)||
      Object.keys(value).sort().join(',')!=='deviceId,fingerprint,host,port,token'||
      !Number.isInteger(value.port)||
      !isHex(value.fingerprint,64)||!isHex(value.deviceId,32)||!isHex(value.token,64))
    throw new Error('Invalid private gateway trust');
  return {...endpoint(value.host,value.port),fingerprint:value.fingerprint,deviceId:value.deviceId,token:value.token};
}
export class TrustStore {
  constructor(storage){this.storage=storage;}
  read() {
    const raw=this.storage.getItem(key);
    if(raw===null)return [];
    if(typeof raw!=='string'||raw.length>49152)throw new Error('Invalid private gateway storage');
    const value=JSON.parse(raw);
    if(!value||Object.keys(value).length!==2||value.version!==1||!Array.isArray(value.gateways)||value.gateways.length>16)
      throw new Error('Invalid private gateway storage');
    const gateways=value.gateways.map(record);
    if(new Set(gateways.map(item=>item.fingerprint)).size!==gateways.length)throw new Error('Duplicate gateway trust');
    return gateways;
  }
  load(fingerprint) {
    if(!isHex(fingerprint,64))throw new Error('Invalid gateway fingerprint');
    return this.read().find(item=>item.fingerprint===fingerprint)??null;
  }
  save(value) {
    const trusted=record(value),next=this.read().filter(item=>item.fingerprint!==trusted.fingerprint);
    if(next.length>=16)throw new Error('Gateway trust storage is full');
    next.push(trusted);this.storage.setItem(key,JSON.stringify({version:1,gateways:next}));
    return trusted;
  }
  clear() {
    this.storage.setItem(key,JSON.stringify({version:1,gateways:[]}));
  }
  forget(fingerprint) {
    if(!isHex(fingerprint,64))throw new Error('Invalid gateway fingerprint');
    this.storage.setItem(key,JSON.stringify({version:1,gateways:this.read().filter(item=>item.fingerprint!==fingerprint)}));
  }
}
