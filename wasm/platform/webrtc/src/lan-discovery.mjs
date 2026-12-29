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

// An HTTP error response also proves a listener exists (old hosts reject
// non-upgrade requests). Only the subsequent WebSocket hello identifies it.
// Keep failed connections to unused addresses out of Chromium's WS throttler.
function reachable(clock,scan,target,timeout){
  const controller=new clock.AbortController();
  const handle={close:()=>controller.abort()};
  scan.active.set(handle,target);
  const timer=clock.setTimeout(handle.close,timeout);
  return clock.fetch('http://'+target.host+':'+target.port+'/vibelight-discovery',{
    method:'GET',mode:'no-cors',credentials:'omit',cache:'no-store',redirect:'error',
    signal:controller.signal
  }).catch(()=>{
    throw new ConnectionError(controller.signal.aborted?'gateway-timeout':'gateway-unreachable');
  }).finally(()=>{clock.clearTimeout(timer);scan.active.delete(handle);});
}

export class NativeGatewayDiscovery {
  constructor(networkFactory=()=>new NativeWebSocketNetwork(),clock=globalThis){
    this.networkFactory=networkFactory;this.clock=clock;this.current=null;this.scope='';this.offset=0;this.slowOffset=0;
  }
  request(type,payload={},timeout=16000,onFound=()=>{},onPhase=()=>{}){
    let targets,ports;
    try{
      if(type!=='discover'||!isHex(payload.nonce,32)||!Number.isInteger(timeout)||timeout<1||timeout>16000)
        throw new ConnectionError('invalid-network-request');
      targets=lanDiscoveryTargets(payload.ip,payload.mask);
      ports=payload.ports??[payload.port??8000];
      if(!Array.isArray(ports)||!ports.length||ports.length>17||ports.some(port=>!Number.isInteger(port)||port<1||port>65535))
        throw new ConnectionError('invalid-network-request');
      ports=[...new Set(ports)];
    }catch(error){return Promise.reject(error);}
    this.close();
    const scope=payload.ip+'/'+payload.mask+'/'+ports.join(',');
    if(this.scope!==scope){this.scope=scope;this.offset=0;this.slowOffset=0;}
    const endpoints=[];
    for(const port of ports)for(const host of targets)endpoints.push({host,port});
    targets=endpoints;
    const offset=targets.length?this.offset%targets.length:0;
    targets=targets.slice(offset).concat(targets.slice(0,offset));
    const filter=typeof this.clock.fetch==='function'&&typeof this.clock.AbortController==='function';
    const fastBudget=Math.min(timeout,filter?14000:8000),slowBudget=Math.min(timeout-fastBudget,8000);
    const key=target=>target.host+':'+target.port;
    const known=new Set(Array.isArray(payload.known)?payload.known.map(key):[]);
    // Rotate unknown addresses independently so remembered hosts never starve the rest.
    const preferred=targets.filter(target=>known.has(key(target)));
    targets=preferred.concat(targets.filter(target=>!known.has(key(target))));
    return new Promise((resolve,reject)=>{
      const scan={resolve,reject,active:new Map(),hosts:new Map(),phase:null,timer:null,fastNext:0};this.current=scan;
      const release=()=>{
        this.clock.clearTimeout(scan.timer);
        for(const network of scan.active.keys())network.close();scan.active.clear();
      };
      const finish=complete=>{
        if(this.current!==scan)return;this.current=null;release();
        this.offset=complete||!targets.length?0:(offset+scan.fastNext)%targets.length;
        resolve({hosts:[...scan.hosts.values()].sort((a,b)=>ipv4(a.host)-ipv4(b.host)||a.port-b.port),complete});
      };
      const phase=(queue,budget,probeMs,fast)=>{
        const pass={next:0,missed:[]};scan.phase=pass;
        const current=()=>this.current===scan&&scan.phase===pass;
        const end=complete=>{
          if(!current())return;
          if(fast)scan.fastNext=pass.next;
          else if(complete&&pass.next===queue.length)this.slowOffset=0;
          else this.slowOffset+=Math.max(1,queue.slice(0,pass.next).filter(target=>!known.has(key(target))).length);
          const remaining=queue.slice(pass.next);
          const pending=[...remaining,...pass.missed,...scan.active.values()];
          scan.phase=null;release();
          if(fast&&slowBudget&&pending.length&&scan.hosts.size<16){
            const unique=new Map(pending.map(target=>[key(target),target]));
            const retry=[...unique.values()].filter(target=>!scan.hosts.has(key(target)));
            const priority=retry.filter(target=>known.has(key(target)));
            const ordinary=retry.filter(target=>!known.has(key(target)));
            const start=ordinary.length?this.slowOffset%ordinary.length:0;
            const ordered=priority.concat(ordinary.slice(start),ordinary.slice(0,start));
            if(ordered.length){onPhase('fallback');phase(ordered,slowBudget,1600,false);return;}
          }
          finish(complete&&remaining.length===0&&scan.hosts.size<16);
        };
        scan.timer=this.clock.setTimeout(()=>end(false),budget);
        const worker=async()=>{
          while(current()&&pass.next<queue.length&&scan.hosts.size<16){
            const target=queue[pass.next++],{host,port}=target;let network;
            try{
              if(filter&&!known.has(key(target))){
                await reachable(this.clock,scan,target,probeMs);
                if(!current())return;
              }
              network=this.networkFactory();scan.active.set(network,target);
              const hello=await network.request('probe',target,filter?6000:Math.min(budget,probeMs));
              if(current()&&scan.hosts.size<16&&isHex(hello?.fingerprint,64)&&!scan.hosts.has(key(target))){
                const entry={host,port,name:hello.name||'PC '+host,deviceKind:hello.deviceKind==='android'?'android':'pc',fingerprint:hello.fingerprint};
                scan.hosts.set(key(target),entry);onFound(entry);
              }
            }catch(error){
              // A closed port is definitive for this pass. Only slow responses need a longer retry.
              if(current()&&fast&&error?.code==='gateway-timeout')pass.missed.push(target);
            }finally{network?.close();scan.active.delete(network);}
          }
        };
        Promise.all(Array.from({length:Math.min(16,queue.length)},()=>worker())).then(()=>end(true)).catch(()=>end(false));
      };
      phase(targets,fastBudget,filter?750:400,true);
    });
  }
  close(){
    const scan=this.current;this.current=null;if(!scan)return;
    this.clock.clearTimeout(scan.timer);for(const network of scan.active.keys())network.close();scan.active.clear();
    scan.reject(new ConnectionError('network-cancelled'));
  }
}
