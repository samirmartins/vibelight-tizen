import {endpoint,isHex} from './trust-store.mjs';
import {ConnectionError} from './connection-errors.mjs';
import {privateIpv4,localIpv6} from './gateway-address.mjs';

// Native browser WebSocket, as in the pinned upstream TV client. Only signaling;
// LAN signaling is plaintext, not certificate-pinned TLS or media transport.
// Local IPv4/IPv6 literals are enforced. LAN hostnames are resolved by the TV browser
// and cannot be checked against the private ranges here; only enter a name that
// resolves on the trusted LAN. Scoped IPv6 URLs are unsupported by browser URLs.
// What a greeting says about the host. Both are shown to the owner, so an unusable value is dropped, never repaired.
const hostKind=value=>value==='android'?'android':'pc';
const hostName=value=>typeof value==='string'&&value.length>0&&new TextEncoder().encode(value).length<=96&&!/[\u0000-\u001f\u007f]/.test(value)?value:null;
export function lanWebSocketUrl(host,port=8000) {
  try{({host,port}=endpoint(host,port));}catch(_){throw new ConnectionError('invalid-gateway');}
  if(/^\d+(\.\d+)*$/.test(host)){
    if(!privateIpv4(host))throw new ConnectionError('gateway-lan-address');
  }else if(host.includes(':')){
    if(!localIpv6(host))throw new ConnectionError('gateway-lan-address');
    host='['+host+']';
  }
  return `ws://${host}:${port}/`;
}

export class NativeWebSocketNetwork {
  constructor(WebSocketClass=globalThis.WebSocket,clock=globalThis) {
    this.WebSocketClass=WebSocketClass;this.clock=clock;this.current=null;this.onEvent=()=>{};
  }
  request(type,payload={},timeout=10000) {
    if(type==='probe'||type==='connect')return this.open(type,payload,timeout);
    if(type==='close'){this.close();return Promise.resolve({});}
    if(type!=='send')return Promise.reject(new ConnectionError('invalid-network-request'));
    const current=this.current;
    if(!current?.ready||current.socket.readyState!==1)
      return Promise.reject(new ConnectionError('gateway-websocket'));
    if(typeof payload.text!=='string'||payload.text.length>1048576||current.socket.bufferedAmount>1048576)
      return Promise.reject(new ConnectionError('invalid-network-request'));
    try{current.socket.send(payload.text);return Promise.resolve({});}
    catch(_){this.fail(current,'gateway-websocket');return Promise.reject(new ConnectionError('gateway-websocket'));}
  }
  open(type,payload,timeout) {
    let url;
    try{
      url=lanWebSocketUrl(payload.host,payload.port??8000);
      if(type==='connect'&&!isHex(payload.fingerprint,64))throw new ConnectionError('certificate-mismatch');
      if(!Number.isInteger(timeout)||timeout<1||timeout>12000)throw new ConnectionError('invalid-network-request');
      // reachMs (connect only): the time to open the socket; once it opened, the whole time still applies (WASM 4.0.8).
      if(payload.reachMs!==undefined&&(type!=='connect'||!Number.isInteger(payload.reachMs)||payload.reachMs<1||payload.reachMs>=timeout))
        throw new ConnectionError('invalid-network-request');
    }catch(error){return Promise.reject(error);}
    this.close();
    return new Promise((resolve,reject)=>{
      let socket;
      try{socket=new this.WebSocketClass(url);}catch(_){reject(new ConnectionError('gateway-websocket'));return;}
      const current={socket,resolve,reject,ready:false,settled:false,timer:null};this.current=current;
      current.timer=this.clock.setTimeout(()=>this.fail(current,'gateway-timeout'),timeout);
      if(payload.reachMs!==undefined)current.reachTimer=this.clock.setTimeout(()=>this.fail(current,'gateway-timeout'),payload.reachMs);
      socket.onopen=()=>{this.clock.clearTimeout(current.reachTimer);}; // Readiness requires the gateway protocol hello, not just TCP.
      socket.onmessage=event=>{
        if(this.current!==current)return;
        if(typeof event.data!=='string'||event.data.length>1048576){this.fail(current,'gateway-websocket');return;}
        if(!current.ready){
          let hello;
          try{if(event.data.length>1024)throw Error();hello=JSON.parse(event.data);}catch(_){this.fail(current,'gateway-websocket');return;}
          if(!hello||Array.isArray(hello)||hello.version!==1||hello.type!=='authentication-required'||
              hello.transport!=='lan-ws'||!isHex(hello.fingerprint,64)){
            this.fail(current,'gateway-websocket');return;
          }
          // This detects an identity change, but an advertised fingerprint over ws://
          // is not authenticated against an attacker on the local network.
          if(type==='connect'&&hello.fingerprint!==payload.fingerprint){this.fail(current,'certificate-mismatch');return;}
          current.ready=true;current.settled=true;this.clock.clearTimeout(current.timer);
          resolve({fingerprint:hello.fingerprint,deviceKind:hostKind(hello.deviceKind),name:hostName(hello.name)});
          if(type==='probe'){this.close();return;}
        }
        this.onEvent({type:'message',text:event.data});
      };
      socket.onerror=()=>this.fail(current,'gateway-unreachable');
      socket.onclose=()=>this.fail(current,'gateway-websocket');
    });
  }
  fail(current,code) {
    if(this.current!==current)return;
    const notify=current.ready;
    this.close(new ConnectionError(code));
    if(notify)this.onEvent({type:'closed',code});
  }
  close(reason=new ConnectionError('network-cancelled')) {
    const current=this.current;this.current=null;if(!current)return;
    this.clock.clearTimeout(current.timer);this.clock.clearTimeout(current.reachTimer);
    current.socket.onopen=current.socket.onmessage=current.socket.onerror=current.socket.onclose=null;
    try{current.socket.close(1000);}catch(_){/* The browser owns socket teardown. */}
    if(!current.settled)current.reject(reason instanceof Error?reason:new ConnectionError('network-cancelled'));
  }
}
