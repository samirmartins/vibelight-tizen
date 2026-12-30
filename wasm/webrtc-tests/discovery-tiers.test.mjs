import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {NativeGatewayDiscovery} from '../platform/webrtc/src/lan-discovery.mjs';
import {DiscoveryController} from '../platform/webrtc/src/discovery-controller.mjs';
import {ConnectionError} from '../platform/webrtc/src/connection-errors.mjs';

const flush=()=>new Promise(resolve=>setImmediate(resolve));
class Clock {
  constructor(){this.now=0;this.next=0;this.tasks=new Map();}
  setTimeout(fn,ms){const id=++this.next;this.tasks.set(id,{fn,at:this.now+ms});return id;}
  clearTimeout(id){this.tasks.delete(id);}
  async advance(ms){
    const end=this.now+ms;
    for(;;){
      const next=[...this.tasks].filter(([,t])=>t.at<=end).sort(([,a],[,b])=>a.at-b.at)[0];
      if(!next)break;
      this.now=next[1].at;this.tasks.delete(next[0]);next[1].fn();await flush();
    }
    this.now=end;await flush();
  }
}
function fixture(mask='255.255.255.0'){
  const clock=new Clock(),attempts=[],active=new Set(),found=[];
  const delays={'192.168.50.3':25,'192.168.50.4':950};
  const factory=()=>{
    let timer,reply;
    const network={
      request(_type,{host,port},timeout){
        attempts.push({host,port,timeout,at:clock.now});active.add(network);
        const duration=delays[host]??Infinity;
        return new Promise((resolve,reject)=>{
          reply=reject;timer=clock.setTimeout(()=>{
            if(duration<=timeout)resolve({fingerprint:(host.endsWith('.3')?'a':'b').repeat(64),name:host});
            else reject(new ConnectionError('gateway-timeout'));
          },Math.min(duration,timeout));
        });
      },
      close(){clock.clearTimeout(timer);active.delete(network);reply?.(new ConnectionError('network-cancelled'));}
    };return network;
  };
  const scanner=new NativeGatewayDiscovery(factory,clock);
  const payload={ip:'192.168.50.2',mask,nonce:'a'.repeat(32),ports:[8000],known:[{host:'192.168.50.4',port:8000}]};
  return {clock,scanner,active,attempts,found,payload};
}
test('fast hits publish immediately; timed-out known gateways receive a second bounded probe',async()=>{
  const f=fixture();let finished=false;
  const search=f.scanner.request('discover',f.payload,16000,x=>f.found.push({host:x.host,at:f.clock.now})).then(x=>{finished=true;return x;});
  await f.clock.advance(25);assert.deepEqual(f.found,[{host:'192.168.50.3',at:25}]);
  await f.clock.advance(7975);
  assert.ok(f.attempts.some(a=>a.host==='192.168.50.4'&&a.timeout>400),'second stage retries a missed known endpoint');
  await f.clock.advance(8000);
  assert.equal(finished,true);assert.equal(f.active.size,0);assert.equal(f.clock.tasks.size,0);
  assert.deepEqual((await search).hosts.map(h=>h.host),['192.168.50.3','192.168.50.4']);
  assert.equal(f.found[1].host,'192.168.50.4');assert.ok(f.found[1].at<=16000);
});
test('cancel during a slow stage prevents stale results; an immediate retry starts cleanly',async()=>{
  const f=fixture('255.255.255.248');
  const pending=f.scanner.request('discover',f.payload,16000,x=>f.found.push(x));
  const denied=assert.rejects(pending,x=>x.code==='network-cancelled');
  await f.clock.advance(500);
  assert.ok(f.attempts.some(a=>a.timeout>400));
  f.scanner.close();await denied;assert.equal(f.active.size,0);
  const retry=f.scanner.request('discover',f.payload,16000,x=>f.found.push(x));
  await f.clock.advance(16000);assert.equal((await retry).hosts.length,2);
  assert.equal(f.clock.tasks.size,0);
});
test('controller publishes cumulative validated hits and ignores cancelled callbacks',async()=>{
  let cb,complete;
  const network={request(_type,_payload,_budget,onFound){cb=onFound;return new Promise(r=>{complete=r;});},close(){}};
  const states=[],controller=new DiscoveryController(network,async()=>({ip:'192.168.50.2',mask:'255.255.255.0'}),()=>true,{crypto:webcrypto,onState:s=>states.push(s)});
  const pending=controller.search();await flush();
  const found={host:'192.168.50.3',port:8000,name:'PC',fingerprint:'a'.repeat(64)};
  assert.equal(typeof cb,'function');
  cb(found);cb(found);assert.equal(states.at(-1).hosts.length,1);assert.equal(states.at(-1).state,'searching');
  controller.cancel();const count=states.length;cb({...found,host:'192.168.50.4'});complete({hosts:[found]});await pending;
  assert.equal(states.length,count);
});

test('an incomplete slow sweep rotates on an explicit repeated search',async()=>{
  const f=fixture();
  const first=f.scanner.request('discover',f.payload,16000);
  await f.clock.advance(16000);assert.equal((await first).complete,false);
  const slowFirst=f.attempts.filter(a=>a.timeout>400).map(a=>a.host);
  const before=f.attempts.length;
  const second=f.scanner.request('discover',f.payload,16000);
  await f.clock.advance(16000);await second;
  const slowSecond=f.attempts.slice(before).filter(a=>a.timeout>400).map(a=>a.host);
  assert.ok(slowSecond.some(host=>!slowFirst.includes(host)),'retrying reaches additional slow targets rather than repeating the first batch');
});

test('network info failure is an incomplete search, not proof that the network has no hosts',async()=>{
  const states=[];
  const controller=new DiscoveryController({request(){assert.fail('must not guess the subnet');},close(){}},
    async()=>{throw Error('network API unavailable');},()=>true,{crypto:webcrypto,onState:s=>states.push(s)});
  assert.equal(await controller.search(),undefined);
  assert.equal(states.at(-1).state,'failed');
  assert.equal(states.at(-1).complete,false);
});

test('a slow PC at the end of a /24 is found without a WebSocket storm',async()=>{
  const clock=new Clock(),http=[],sockets=[],gateway='192.168.50.254';
  clock.AbortController=AbortController;
  clock.fetch=(url,options)=>new Promise((resolve,reject)=>{
    const host=new URL(url).hostname;
    http.push(host);
    if(host===gateway)clock.setTimeout(()=>resolve({type:'opaque'}),650);
    options.signal.addEventListener('abort',()=>reject(new Error('closed')));
  });
  const scanner=new NativeGatewayDiscovery(()=>({
    request(type,target,timeout){
      sockets.push(target.host);
      if(target.host!==gateway||timeout<1800)return Promise.reject(new ConnectionError('gateway-timeout'));
      return new Promise(resolve=>clock.setTimeout(()=>resolve({fingerprint:'a'.repeat(64),deviceKind:'pc'}),1800));
    },close(){}
  }),clock);
  const payload={ip:'192.168.50.1',mask:'255.255.255.0',nonce:'a'.repeat(32)};
  const search=scanner.request('discover',payload);
  await clock.advance(16000);
  assert.equal((await search).hosts[0]?.host,gateway);
  assert.equal(new Set(http).size,253);
  assert.deepEqual(sockets,[gateway]);
  const again=scanner.request('discover',payload);
  const cancelled=assert.rejects(again,e=>e.code==='network-cancelled');
  scanner.close();await cancelled;await flush();
  assert.equal(clock.tasks.size,0);
});
