import {streamRequest} from './preferences.mjs';
import {isHex} from './trust-store.mjs';
import {collectArtwork} from './artwork-transfer.mjs';
// Host cancellation includes up to twenty HTTPS polls; a socket send is not an
// acknowledgement. A timeout means unknown outcome, never permission to retry.
export const HOST_STOP_TIMEOUT_MS=150000;
// The PC check gives up on a gateway that has not opened its socket after 3 s; one that opened keeps the whole time (WASM 4.0.8).
export const PC_CHECK_REACH_MS=3000;
export class GatewayClient {
  constructor(network,clock=globalThis) {
    this.network=network; this.clock=clock; this.generation=0; this.ready=false;
    this.listeners=new Set(); this.pending=new Map(); this.connection=null;
    this.capabilities=null;this.gatewayStatus=null;this.nextArtwork=0;
    network.onEvent=event=>this.receive(event);
  }
  subscribe(listener) { this.listeners.add(listener); return ()=>this.listeners.delete(listener); }
  publish(message) { for (const listener of this.listeners) listener(message); }
  async connect(trust,{reachMs}={}) {
    this.close();
    if (!trust || !/^[0-9a-f]{64}$/.test(trust.fingerprint) ||
        !/^[0-9a-f]{64}$/.test(trust.token) || typeof trust.host!=='string' ||
        (trust.deviceId!==undefined&&!isHex(trust.deviceId,32)))
      throw new Error('A trusted gateway is required');
    const generation=this.generation;
    let resolve,reject;
    const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});
    promise.catch(()=>{});
    const timer=this.clock.setTimeout(()=>{
      if (generation===this.generation) this.close('Gateway authentication timed out');
    },12000);
    const connection={generation,resolve,reject,timer,token:trust.token,deviceId:trust.deviceId,transportReady:false,
      challenged:false,authenticating:false,initial:new Map()};
    this.connection=connection;
    try {
      await this.network.request('connect',{host:trust.host,port:trust.port??8000,fingerprint:trust.fingerprint,...(reachMs===undefined?{}:{reachMs})});
      if (generation!==this.generation) throw new Error('Connection cancelled');
      connection.transportReady=true;this.authenticate(connection);
      return await promise;
    } catch (error) { if (generation===this.generation) this.close(error.message); throw error; }
  }
  authenticate(connection) {
    if(this.connection!==connection||!connection.transportReady||!connection.challenged||connection.authenticating)return;
    connection.authenticating=true;
    const token=connection.token;connection.token=null;
    this.network.request('send',{text:JSON.stringify({version:1,type:'authenticate',token,
      ...(connection.deviceId===undefined?{}:{deviceId:connection.deviceId})})})
      .catch(()=>{if(this.connection===connection)this.close('Gateway authentication failed');});
  }
  receive(event) {
    if (event.type==='closed' || event.type==='error') { this.close('Gateway connection closed');return; }
    if (event.type!=='message')return;
    if(typeof event.text!=='string'||event.text.length>1048576){this.close('Invalid signaling message');return;}
    let message;
    try { message=JSON.parse(event.text); } catch (_) { this.close('Invalid gateway response');return; }
    if (!message || typeof message!=='object' || Array.isArray(message) ||
        message.version!==1 || typeof message.type!=='string') { this.close('Unsupported gateway protocol');return; }
    const connection=this.connection;
    if (!this.ready) {
      if (!connection) return;
      if (message.type==='authentication-required' && !connection.authenticating) {
        connection.challenged=true;this.authenticate(connection);
        return;
      }
      if (!connection.authenticating || !['gateway-status','capabilities','session-status'].includes(message.type)) return;
      connection.initial.set(message.type,message);
      if (connection.initial.size!==3) return;
      this.ready=true; this.clock.clearTimeout(connection.timer); this.connection=null;
      this.capabilities=connection.initial.get('capabilities');
      this.gatewayStatus=connection.initial.get('gateway-status');
      for (const initial of connection.initial.values()) this.publish(initial);
      connection.resolve(connection.initial.get('gateway-status'));
      return;
    }
    if(message.type==='gateway-status')this.gatewayStatus=message;
    if(message.type==='host-session-status'&&['stopped','failed','error'].includes(message.state)){
      this.finishHostStop(message.state==='stopped'?null:new Error(message.message||message.detail||'Could not close the game on the PC.'),message);
    }else if(message.type==='error'&&message.requestType==='stop-host-session'){
      this.finishHostStop(new Error(message.message||'Could not close the game on the PC.'));
    }
    const key=message.type==='app-artwork'?'art:'+message.appId:message.type;
    const operation=this.pending.get(key);
    if(operation?.requestId!==undefined&&message.type==='app-artwork'){
      try{
        const complete=collectArtwork(operation,message);if(!complete)return;
        this.pending.delete(key);this.clock.clearTimeout(operation.timer);operation.resolve(complete);
      }catch(_){this.pending.delete(key);this.clock.clearTimeout(operation.timer);operation.reject(new Error('Invalid artwork transfer'));}
      return;
    }
    if (operation) { this.pending.delete(key);this.clock.clearTimeout(operation.timer);operation.resolve(message); }
    if (message.type==='error') {
      for (const [key,waiting] of this.pending) {
        if (waiting.requestType!==message.requestType) continue;
        this.pending.delete(key);this.clock.clearTimeout(waiting.timer);
        waiting.reject(new Error(message.message||'Gateway request failed'));
      }
    }
    this.publish(message);
  }
  send(message) {
    if (!this.ready) return Promise.reject(new Error('Gateway is not authenticated'));
    return this.network.request('send',{text:JSON.stringify(message)});
  }
  query(message,key) {
    if (!this.ready) return Promise.reject(new Error('Gateway is not authenticated'));
    if (this.pending.has(key)) return this.pending.get(key).promise;
    let resolve,reject;
    const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});
    const operation={resolve,reject,promise,requestType:message.type};
    if(message.requestId!==undefined)Object.assign(operation,{requestId:message.requestId,offset:0,parts:[]});
    operation.timer=this.clock.setTimeout(()=>{
      if (this.pending.get(key)!==operation) return;
      this.pending.delete(key);reject(new Error('Gateway request timed out'));
    },10000);
    this.pending.set(key,operation);
    this.send(message).catch(error=>{
      if (this.pending.get(key)!==operation) return;
      this.pending.delete(key);this.clock.clearTimeout(operation.timer);reject(error);
    });
    return promise;
  }
  listApps() { return this.query({version:1,type:'get-apps'},'apps'); }
  artwork(appId,sourceId) {
    const message={version:1,type:'get-app-artwork',appId};
    if(sourceId!==undefined)message.sourceId=sourceId;
    if(this.capabilities?.artworkTransfer==='chunks-v1'){
      if(this.nextArtwork>=0xffffffff)return Promise.reject(new Error('Reconnect to continue loading artwork'));
      message.requestId=++this.nextArtwork;
    }
    return this.query(message,'art:'+appId);
  }
  cancelArtwork(){
    for(const [key,operation] of this.pending){
      if(operation.requestType!=='get-app-artwork')continue;
      this.pending.delete(key);this.clock.clearTimeout(operation.timer);operation.reject(new Error('Artwork cancelled'));
    }
  }
  start(appId,settings) { return this.send(streamRequest(appId,settings)); }
  switchSession(appId,settings) {
    const request=streamRequest(appId,settings);
    request.type='switch-session';
    return this.send(request);
  }
  disconnectStream() { return this.send({version:1,type:'stop-session'}); }
  finishHostStop(error=null,message=null,{uncertain=false}={}){
    const operation=this.hostStop;if(!operation)return;
    this.clock.clearTimeout(operation.timer);operation.timer=null;
    if(!uncertain)this.hostStop=null;
    operation.uncertain=uncertain;
    if(error)operation.reject(error);else operation.resolve(message);
  }
  endHostGame() {
    if(!this.ready)return Promise.reject(new Error('Gateway is not authenticated'));
    if(this.hostStop)return this.hostStop.uncertain
      ?Promise.reject(new Error('The host did not confirm the stop. Wait for confirmation or reconnect before retrying.'))
      :this.hostStop.promise;
    let resolve,reject;
    const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});
    const operation={promise,resolve,reject,uncertain:false};this.hostStop=operation;
    operation.timer=this.clock.setTimeout(()=>{
      if(this.hostStop===operation)this.finishHostStop(new Error('The host did not confirm the stop.'),null,{uncertain:true});
    },HOST_STOP_TIMEOUT_MS);
    try{Promise.resolve(this.send({version:1,type:'stop-host-session'})).catch(error=>{
      if(this.hostStop===operation)this.finishHostStop(error);
    });}catch(error){this.finishHostStop(error);}
    return promise;
  }
  close(reason='Gateway closed') {
    ++this.generation;this.ready=false;this.capabilities=null;
    this.finishHostStop(new Error(reason));
    const connection=this.connection;this.connection=null;
    if (connection) { this.clock.clearTimeout(connection.timer);connection.token=null;connection.reject(new Error(reason)); }
    for (const operation of this.pending.values()) {this.clock.clearTimeout(operation.timer);operation.reject(new Error(reason));}
    this.pending.clear();this.network.close(reason);this.publish({type:'connection-closed',message:reason});
  }
}
