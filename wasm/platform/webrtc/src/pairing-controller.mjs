import {endpoint,isHex} from './trust-store.mjs';
import {ConnectionError,connectionFailure} from './connection-errors.mjs';

// Use a dedicated network adapter: onboarding must not replace a game's signaling listener.
export class PairingController {
  constructor(network,store,canPair,{clock=globalThis,crypto=globalThis.crypto,onState=()=>{}}={}) {
    if(typeof canPair!=='function')throw new Error('A menu/session gate is required');
    this.network=network;this.store=store;this.canPair=canPair;this.clock=clock;this.crypto=crypto;
    this.onState=onState;this.generation=0;this.operation=null;this.candidate=null;
    network.onEvent=event=>this.receive(event);
  }
  notify(state,detail={}){try{this.onState({state,...detail});}catch(_){/* UI observers cannot authorize or cancel requests. */}}
  cancel(reason=new ConnectionError('pairing-cancelled')) {
    ++this.generation;this.candidate=null;
    const operation=this.operation;this.operation=null;
    if(operation){this.clock.clearTimeout(operation.timer);operation.reject(reason);}
    this.network.close(reason.message);
  }
  async probe(host,port=8000,greeting=null) {
    if(!this.canPair())throw new Error('Pairing is available only outside gameplay');
    this.cancel();let target;
    try{target=endpoint(host,port);}catch(_){this.notify('failed',{code:'invalid-gateway'});throw new ConnectionError('invalid-gateway');}
    const generation=this.generation;
    this.notify('probing');
    try {
      // Reuse only a fresh discovery/add-host greeting for the same endpoint.
      // confirm() still opens a new socket and validates its fingerprint.
      const response=greeting&&greeting.address===target.host&&greeting.port===target.port
        ?greeting:await this.network.request('probe',target);
      if(generation!==this.generation||!this.canPair())throw new ConnectionError('pairing-cancelled');
      if(!isHex(response.fingerprint,64))throw new ConnectionError('pairing-response');
      this.candidate={...target,fingerprint:response.fingerprint};
      // What the greeting says about the host is for the comparison screen only; the credential record keeps just the identity.
      const details={deviceKind:response.deviceKind==='android'?'android':'pc',name:typeof response.name==='string'?response.name:null};
      this.notify('compare-certificate',{fingerprint:response.fingerprint,...details});
      return {...this.candidate,...details}; // Untrusted; never persisted by a probe.
    } catch(error){const failure=connectionFailure(error);if(generation===this.generation){this.cancel(failure);this.notify('failed',{code:failure.code});}throw failure;}
  }
  async confirm() {
    if(!this.candidate||!this.canPair())throw new Error('Compare and confirm the certificate outside gameplay first');
    const generation=this.generation,candidate=this.candidate;this.candidate=null;
    const bytes=new Uint8Array(16);
    try{this.crypto.getRandomValues(bytes);}catch(_){
      this.notify('failed',{code:'tv-randomness-unavailable'});throw new ConnectionError('tv-randomness-unavailable');
    }
    const nonce=Array.from(bytes,byte=>byte.toString(16).padStart(2,'0')).join('');
    let resolve,reject;
    const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});promise.catch(()=>{});
    const operation={generation,candidate,nonce,resolve,reject,transportReady:false,challenged:false,sent:false,requestId:null};
    this.operation=operation;
    operation.timer=this.clock.setTimeout(()=>this.fail(operation,new ConnectionError('gateway-timeout')),12000);
    this.notify('connecting');
    try {
      await this.network.request('connect',candidate);
      if(this.operation!==operation)throw new ConnectionError('pairing-cancelled');
      operation.transportReady=true;this.begin(operation);
      return await promise;
    } catch(error){const failure=connectionFailure(error);if(this.operation===operation)this.fail(operation,failure);throw failure;}
  }
  fail(operation,error){if(this.operation===operation){const failure=connectionFailure(error);this.cancel(failure);this.notify('failed',{code:failure.code});}}
  begin(operation) {
    if(this.operation!==operation||!operation.transportReady||!operation.challenged||operation.sent)return;
    if(!this.canPair()){this.fail(operation,new ConnectionError('pairing-cancelled'));return;}
    operation.sent=true;
    this.network.request('send',{text:JSON.stringify({version:1,type:'pair-tv',nonce:operation.nonce})})
      .catch(error=>this.fail(operation,error));
  }
  receive(event) {
    const operation=this.operation;if(!operation)return;
    if(!this.canPair()){this.fail(operation,new ConnectionError('pairing-cancelled'));return;}
    if(event.type==='closed'||event.type==='error'){this.fail(operation,new ConnectionError(event.code??'pairing-closed'));return;}
    if(event.type!=='message')return;
    try {
      if(typeof event.text!=='string'||event.text.length>1024)throw new Error('Invalid pairing response');
      const value=JSON.parse(event.text);
      if(!value||Array.isArray(value)||value.version!==1)throw new Error('Invalid pairing response');
      if(value.type==='authentication-required'&&!operation.sent){operation.challenged=true;this.begin(operation);return;}
      if(value.type==='pairing-error'&&operation.sent&&value.nonce===operation.nonce&&
          (!operation.requestId||value.requestId===operation.requestId)&&
          ['pairing-unavailable','pairing-denied','pairing-closed','pairing-pc-storage','pairing-pc-dialog'].includes(value.code))
        throw new ConnectionError(value.code);
      if(!operation.sent||!isHex(value.requestId,32)||value.nonce!==operation.nonce)
        throw new Error('Unmatched pairing response');
      if(value.type==='pairing-pending') {
        if(operation.requestId||value.code!==value.requestId.slice(0,4)+'-'+value.requestId.slice(4,8)||
            !Number.isInteger(value.expiresInMs)||value.expiresInMs<1||value.expiresInMs>900000)
          throw new Error('Invalid pairing request');
        operation.requestId=value.requestId;this.clock.clearTimeout(operation.timer);
        operation.timer=this.clock.setTimeout(()=>this.fail(operation,new ConnectionError('pairing-approval-timeout')),value.expiresInMs+2000);
        this.notify('authorize-on-pc',{fingerprint:operation.candidate.fingerprint,code:value.code});return;
      }
      if(value.type!=='pairing-approved'||value.requestId!==operation.requestId||
          !isHex(value.deviceId,32)||!isHex(value.token,64))throw new Error('Invalid pairing approval');
      let trusted;
      try{trusted=this.store.save({...operation.candidate,deviceId:value.deviceId,token:value.token});}
      catch(_){throw new ConnectionError('pairing-tv-storage');}
      this.clock.clearTimeout(operation.timer);
      // Receipt is housekeeping only: a lost ACK must not invalidate a saved credential.
      const receipt=this.network.request('send',{text:JSON.stringify({version:1,type:'pairing-received',requestId:value.requestId})});
      this.operation=null;++this.generation; // Late events cannot persist or expose another credential.
      const completedGeneration=this.generation;
      receipt.catch(()=>{}).finally(()=>{if(this.generation===completedGeneration)this.network.close('Pairing completed');});
      this.notify('paired');operation.resolve(trusted);
    } catch(error){this.fail(operation,connectionFailure(error,'pairing-response'));}
  }
}
