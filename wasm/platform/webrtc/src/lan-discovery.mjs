import {NativeWebSocketNetwork,lanWebSocketUrl} from './native-websocket.mjs';
import {ConnectionError} from './connection-errors.mjs';
import {isHex} from './trust-store.mjs';

function ipv4(value){
  if(typeof value!=='string')throw new ConnectionError('discovery-network-info');
  const parts=value.split('.');
  if(parts.length!==4||parts.some(v=>!/^(0|[1-9][0-9]{0,2})$/.test(v)||Number(v)>255))
    throw new ConnectionError('discovery-network-info');
  return parts.reduce((n,v)=>(n*256+Number(v))>>>0,0);
}
const address=number=>[24,16,8,0].map(shift=>(number>>>shift)&255).join('.');

// Adapted from the default's IPv4 subnet scanner, not its HTTP/Sunshine protocol.
// The canonical mdns-browser is also a subnet scan: the Tizen WRT cannot receive
// mDNS replies, so no literal mDNS browse exists on this platform.
// Prioritize the same local /24 as WASM, intersected with the actual subnet.
export function lanDiscoveryTargets(ip,mask){
  const own=ipv4(ip),bits=ipv4(mask),hostBits=(~bits)>>>0;
  try{lanWebSocketUrl(ip);}catch(_){throw new ConnectionError('discovery-network-info');}
  if(ip.startsWith('127.')||hostBits<3||(hostBits&(hostBits+1))!==0)
    throw new ConnectionError('discovery-network-info');
  const network=(own&bits)>>>0,last=(network|hostBits)>>>0,near=[],rest=[];
  const localBlock=(own&0xffffff00)>>>0;
  const start=hostBits>1023?Math.max(network+1,localBlock+1):network+1;
  const end=hostBits>1023?Math.min(last,localBlock+255):last;
  for(let n=start;n<end;n++)if(n!==own){
    const host=address(n);
    try{
      lanWebSocketUrl(host);
      (((n&0xffffff00)>>>0)===localBlock?near:rest).push(host);
    }catch(_){/* No public/reserved probes. */}
  }
  return near.concat(rest);
}

export class NativeGatewayDiscovery {
  constructor(networkFactory=()=>new NativeWebSocketNetwork(),clock=globalThis){
    this.networkFactory=networkFactory;this.clock=clock;this.current=null;this.scope='';this.offset=0;
  }
  request(type,payload={},timeout=10000,onFound=()=>{}){
    let targets,ports;
    try{
      if(type!=='discover'||!isHex(payload.nonce,32)||!Number.isInteger(timeout)||timeout<1||timeout>12000)
        throw new ConnectionError('invalid-network-request');
      targets=lanDiscoveryTargets(payload.ip,payload.mask);
      ports=payload.ports??[payload.port??8000];
      if(!Array.isArray(ports)||!ports.length||ports.length>17||ports.some(port=>!Number.isInteger(port)||port<1||port>65535))
        throw new ConnectionError('invalid-network-request');
      ports=[...new Set(ports)];
    }catch(error){return Promise.reject(error);}
    this.close();
    const scope=payload.ip+'/'+payload.mask+'/'+ports.join(',');
    if(this.scope!==scope){this.scope=scope;this.offset=0;}
    targets=ports.flatMap(port=>targets.map(host=>({host,port})));
    const offset=targets.length?this.offset%targets.length:0;
    targets=targets.slice(offset).concat(targets.slice(0,offset));
    return new Promise((resolve,reject)=>{
      const scan={resolve,reject,active:new Set(),hosts:new Map(),next:0,timer:null};this.current=scan;
      const finish=complete=>{
        if(this.current!==scan)return;this.current=null;this.clock.clearTimeout(scan.timer);
        this.offset=complete||!targets.length?0:(offset+scan.next)%targets.length;
        for(const network of scan.active)network.close();scan.active.clear();
        resolve({hosts:[...scan.hosts.values()].sort((a,b)=>ipv4(a.host)-ipv4(b.host)||a.port-b.port),complete});
      };
      scan.timer=this.clock.setTimeout(()=>finish(false),Math.min(timeout,8000));
      const worker=async()=>{
        while(this.current===scan&&scan.next<targets.length&&scan.hosts.size<16){
          const {host,port}=targets[scan.next++];let network;
          try{
            network=this.networkFactory();scan.active.add(network);
            const hello=await network.request('probe',{host,port},Math.min(timeout,400));
            if(this.current===scan&&scan.hosts.size<16&&isHex(hello?.fingerprint,64)){
              const entry={host,port,name:hello.name||'PC '+host,deviceKind:hello.deviceKind==='android'?'android':'pc',fingerprint:hello.fingerprint};
              scan.hosts.set(host+':'+port,entry);onFound(entry);
            }
          }catch(_){/* No response is not an offline-PC assertion; manual pairing stays available. */}
          finally{network?.close();scan.active.delete(network);}
        }
      };
      Promise.all(Array.from({length:Math.min(16,targets.length)},()=>worker()))
        .then(()=>finish(scan.next===targets.length)).catch(()=>finish(false));
    });
  }
  close(){
    const scan=this.current;this.current=null;if(!scan)return;
    this.clock.clearTimeout(scan.timer);for(const network of scan.active)network.close();scan.active.clear();
    scan.reject(new ConnectionError('network-cancelled'));
  }
}
