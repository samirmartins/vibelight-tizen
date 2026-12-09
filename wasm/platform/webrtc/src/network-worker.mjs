// The app uses this optional worker only for discovery and finite Wake operations.
// Legacy TLS operations remain available to the isolated helper regression tests.
import {ConnectionError} from './connection-errors.mjs';
export class NetworkWorker {
  constructor(createWorker,clock=globalThis) {
    this.createWorker=createWorker; this.clock=clock; this.worker=null;
    this.pending=new Map(); this.next=1; this.generation=0; this.onEvent=()=>{};this.retiring=new Map();
  }
  ensure() {
    if (this.worker) return;
    if (this.retiring.size>=2) throw new Error('Previous network workers are still closing');
    const worker=this.createWorker(), generation=++this.generation;
    this.worker=worker;
    worker.onmessage=event=>{
      if (generation!==this.generation || this.worker!==worker) return;
      const value=event.data;
      if (!value || typeof value!=='object') return;
      if (value.id!==undefined) {
        const operation=this.pending.get(value.id);
        if (!operation) return;
        this.pending.delete(value.id); this.clock.clearTimeout(operation.timer);
        if (value.error) operation.reject(new ConnectionError(value.error));
        else operation.resolve(value.result);
      } else this.onEvent(value);
    };
    worker.onerror=()=>{
      if (generation===this.generation && this.worker===worker) this.fail(new ConnectionError('worker-unavailable'));
    };
  }
  request(type,payload={},timeout=10000) {
    if (!['connect','send','close','wake','probe','discover'].includes(type))
      return Promise.reject(new Error('Unsupported network operation'));
    if (this.pending.size>=64) return Promise.reject(new Error('Network queue is full'));
    try { this.ensure(); } catch (_) { return Promise.reject(new ConnectionError('worker-unavailable')); }
    const id=this.next++;
    return new Promise((resolve,reject)=>{
      const timer=this.clock.setTimeout(()=>{
        this.pending.delete(id); reject(new ConnectionError('gateway-timeout'));
        if (type==='connect' || type==='probe') this.fail(new ConnectionError('gateway-timeout'));
      },timeout);
      this.pending.set(id,{resolve,reject,timer});
      try { this.worker.postMessage({id,type,payload}); }
      catch (_) { this.fail(new ConnectionError('worker-unavailable')); }
    });
  }
  fail(reason) {
    this.close(reason);
    this.onEvent({type:'closed',...(reason instanceof ConnectionError?{code:reason.code}:{})});
  }
  close(reason='Network closed') {
    ++this.generation;
    const worker=this.worker; this.worker=null;
    if (worker) {
      const finish=()=>{
        const timer=this.retiring.get(worker);if(timer===undefined)return;
        this.clock.clearTimeout(timer);this.retiring.delete(worker);worker.terminate();
      };
      this.retiring.set(worker,this.clock.setTimeout(finish,2000));
      worker.onmessage=event=>{if(event.data?.type==='shutdown-complete')finish();};
      worker.onerror=finish;
      try{worker.postMessage({type:'shutdown'});}catch(_){finish();}
    }
    for (const operation of this.pending.values()) {
      this.clock.clearTimeout(operation.timer); operation.reject(reason instanceof Error?reason:new Error(reason));
    }
    this.pending.clear();
  }
}
export function tizenNetwork(workerUrl,WorkerClass=globalThis.Worker){
  return new NetworkWorker(()=>new WorkerClass(workerUrl));
}
