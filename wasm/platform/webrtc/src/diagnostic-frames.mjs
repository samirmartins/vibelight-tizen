// Opt-in observations only. Reuses the bounded-window approach of WASM 4.0.4;
// browser composition and received RTP timing are not physical display/capture.
export class DiagnosticWindow {
  constructor(step=0.25,lateAbove=Infinity){
    this.step=step;this.lateAbove=lateAbove;this.bins=new Float64Array(8192);this.clear();
  }
  clear(){this.bins.fill(0);this.n=0;this.sum=0;this.mean=0;this.m2=0;this.max=0;this.late=0;}
  add(value){
    if(!Number.isFinite(value)||value<0)return;
    this.n++;this.sum+=value;this.max=Math.max(this.max,value);
    const change=value-this.mean;this.mean+=change/this.n;this.m2+=change*(value-this.mean);
    if(value>this.lateAbove)this.late++;
    this.bins[Math.min(8191,Math.floor(value/this.step))]++;
  }
  take(){
    if(!this.n)return null;
    const rank=Math.ceil(this.n*0.95);let total=0,p95=null;
    for(let i=0;i<this.bins.length;i++){total+=this.bins[i];if(total>=rank){if(i<8191)p95=(i+1)*this.step;break;}}
    const result={n:this.n,sum:this.sum,max:this.max,p95,deviation:Math.sqrt(this.m2/this.n),late:this.late};
    this.clear();return result;
  }
}

export class WindowSummary {
  constructor(){this.n=0;this.sum=0;this.max=null;this.p95=null;this.first=null;this.last=null;this.deviation=0;this.late=0;this.overflow=0;}
  add(window){
    if(!window||!Number.isSafeInteger(window.n)||window.n<=0||
      !['sum','max','deviation','late'].every(key=>Number.isFinite(window[key])&&window[key]>=0))return;
    this.n+=window.n;this.sum+=window.sum;this.max=Math.max(this.max??0,window.max);
    this.deviation+=window.deviation*window.n;this.late+=window.late;
    if(Number.isFinite(window.p95)&&window.p95>=0){
      if(this.n===window.n)this.first=window.p95;
      this.last=window.p95;this.p95=Math.max(this.p95??0,window.p95);
    }else{this.overflow++;this.last=null;}
  }
  fields(unit){
    const field=(value,unit,coverage='observed windows')=>({value,unit,coverage});
    return {mean:field(this.n?this.sum/this.n:null,unit),worstWindowP95:field(this.overflow?null:this.p95,unit),
      firstWindowP95:field(this.first,unit),lastWindowP95:field(this.last,unit),max:field(this.max,unit),
      windowDeviation:field(this.n?this.deviation/this.n:null,unit),
      latePercent:field(this.n?100*this.late/this.n:null,'%'),intervals:field(this.n,'count'),
      overflowWindows:field(this.overflow,'count')};
  }
}

export class PresentationDiagnostics {
  constructor(video,fps=60){
    this.video=video;this.window=new DiagnosticWindow(0.25,1500/fps);this.summary=new WindowSummary();
    this.active=false;this.token=0;this.request=null;this.last=null;this.deliveryMs=0;this.deliveryCount=0;this.compositionMs=0;this.compositionCount=0;this.missed=0;this.gap=null;this.available=false;
    this.rtpWindow=new DiagnosticWindow(0.25,1500/fps);this.rtp=new WindowSummary();
  }
  start(){
    if(this.active)return;
    this.active=true;const token=++this.token;this.last=null;
    const callback=(_,metadata)=>{
      if(!this.active||token!==this.token)return;
      this.request=null;
      const time=metadata?.presentationTime,frames=metadata?.presentedFrames;
      if(Number.isFinite(time)&&Number.isSafeInteger(frames)&&frames>=0){
        const received=metadata.receiveTime,captured=metadata.captureTime;
        if(Number.isFinite(received)&&time>=received){
          this.compositionMs+=time-received;this.compositionCount++;
          if(Number.isFinite(captured)&&received>=captured){this.deliveryMs+=received-captured;this.deliveryCount++;}
        }
        if(this.last&&time>this.last.time&&frames>this.last.frames){
          const gap=time-this.last.time,delta=frames-this.last.frames;
          this.gap=Math.max(this.gap??0,gap);
          if(delta===1)this.window.add(gap);else this.missed+=delta-1;
          if(delta===1&&Number.isInteger(metadata.rtpTimestamp)&&Number.isInteger(this.last.rtp)){
            const ticks=(metadata.rtpTimestamp-this.last.rtp)>>>0;
            if(ticks>0&&ticks<2147483648)this.rtpWindow.add(ticks/90);
          }
        }
        this.last={time,frames,rtp:metadata.rtpTimestamp};
      }
      this.queue(callback);
    };
    this.queue(callback);
  }
  queue(callback){
    try{
      if(typeof this.video?.requestVideoFrameCallback!=='function'||typeof this.video?.cancelVideoFrameCallback!=='function')return;
      this.request=this.video.requestVideoFrameCallback(callback);this.available=true;
    }catch(_){this.available=false;}
  }
  flush(){this.summary.add(this.window.take());this.rtp.add(this.rtpWindow.take());}
  pause(){
    this.active=false;++this.token;
    if(this.request!==null)try{this.video.cancelVideoFrameCallback(this.request);}catch(_){}
    this.request=null;this.last=null;this.flush();
  }
  groups(){return {...this.summary.fields('ms'),
    deliveryMs:{value:this.deliveryCount?this.deliveryMs/this.deliveryCount:null,unit:'ms',coverage:'estimated remote capture to reception'},
    compositionMs:{value:this.compositionCount?this.compositionMs/this.compositionCount:null,unit:'ms',coverage:'reception to composition'},
    missedCallbacks:{value:this.available||this.summary.n?this.missed:null,unit:'count',coverage:'rVFC'},
    maxCallbackGap:{value:this.gap,unit:'ms',coverage:'rVFC'}};}
}

// This function also runs as a classic Blob worker. No module fetch/file://
// dependency, payload copies, main-thread frame messages or worker timers.
export function encodedDiagnosticsWorker(scope=globalThis,Window=DiagnosticWindow){
  let host=new Window(0.25),load=new Window(1),last=null,enabled=true,seen=0,attached=false;
  scope.addEventListener('message',event=>{
    if(event.data?.type==='disable'){enabled=false;return;}
    if(event.data?.type==='sample')scope.postMessage({type:'sample',id:event.data.id,host:host.take(),load:load.take(),seen,attached});
  });
  scope.onrtctransform=event=>{
    attached=true;
    const transformer=event.transformer;
    host.lateAbove=1500/(transformer.options?.fps||60);
    const passthrough=new (scope.TransformStream??TransformStream)({transform(frame,controller){
      if(enabled)seen++;
      let timestamp,size;
      if(enabled)try{timestamp=frame.timestamp;size=frame.data.byteLength;}catch(_){}
      controller.enqueue(frame);
      // A diagnostic failure must never throw into the media pipe.
      if(enabled)try{
        if(Number.isInteger(size)&&size>=0)load.add(size/1024);
        if(Number.isInteger(timestamp)&&timestamp>=0&&timestamp<=4294967295){
          if(last!==null){const ticks=(timestamp-last)>>>0;if(ticks>0&&ticks<2147483648)host.add(ticks/90);}
          last=timestamp;
        }else last=null;
      }catch(_){}
    }});
    transformer.readable.pipeThrough(passthrough).pipeTo(transformer.writable)
      .then(()=>scope.close?.())
      .catch(()=>{try{scope.postMessage({type:'failed'});}catch(_){}scope.close?.();});
  };
  scope.postMessage({type:'ready'});
}

export class EncodedDiagnostics {
  constructor({getPeer,scope=globalThis,fps=60}={}){
    Object.assign(this,{getPeer,scope,fps});this.host=new WindowSummary();this.load=new WindowSummary();
    this.worker=null;this.receiver=null;this.token=0;this.id=0;this.pending=null;this.age=0;
    this.status='unavailable';this.failed=false;this.empty=0;
  }
  start(){
    if(this.worker||!this.getPeer)return;
    const scope=this.scope;let receiver;
    try{
      if(typeof scope.RTCRtpScriptTransform!=='function'||typeof scope.Worker!=='function')return;
      receiver=this.getPeer()?.getReceivers?.().find(item=>item.track?.kind==='video'&&'transform' in item);
      if(!receiver||receiver.transform)return;
      const source=`const DiagnosticWindow=${DiagnosticWindow.toString()}; (${encodedDiagnosticsWorker.toString()})();`;
      const url=scope.URL.createObjectURL(new scope.Blob([source],{type:'text/javascript'}));
      try{this.worker=new scope.Worker(url);}finally{scope.URL.revokeObjectURL(url);}
      this.receiver=receiver;const token=++this.token,worker=this.worker;this.age=0;this.empty=0;this.status='starting';
      worker.onerror=event=>{event.preventDefault?.();if(token===this.token)this.fail();};
      worker.onmessage=event=>{
        if(token!==this.token||this.worker!==worker)return;
        const message=event.data;
        if(message?.type==='ready'&&this.status==='starting'){
          try{receiver.transform=new scope.RTCRtpScriptTransform(worker,{fps:this.fps});this.transform=receiver.transform;this.status='observing';this.age=0;}
          catch(_){this.fail();}
        }else if(message?.type==='failed')this.fail();
        else if(message?.type==='sample'&&message.id===this.pending){
          this.pending=null;this.age=0;this.host.add(message.host);this.load.add(message.load);
          this.empty=message.seen===0?this.empty+1:0;
        }
      };
    }catch(_){this.fail();}
  }
  sample(){
    if(!this.worker)return;
    if(++this.age>3){this.fail();return;}
    if(this.status!=='observing'||this.pending!==null)return;
    this.pending=++this.id;
    try{this.worker.postMessage({type:'sample',id:this.pending});}catch(_){this.fail();}
  }
  checkFlow(decoded){if(decoded&&this.empty>=3)this.fail();}
  fail(){this.failed=true;this.stop();this.status='unavailable';}
  stop(){
    ++this.token;
    // Restore browser passthrough before terminating its transform worker.
    if(this.receiver&&this.receiver.transform===this.transform)try{this.receiver.transform=null;}catch(_){
      // Keep passthrough alive on a nonconforming engine until its peer closes.
      try{this.worker.postMessage({type:'disable'});}catch(_){}
      return;
    }
    if(this.worker){this.worker.onmessage=this.worker.onerror=null;this.worker.terminate();}
    this.worker=null;this.receiver=null;this.transform=null;this.pending=null;
  }
  groups(){
    const load=this.load.fields('KiB');delete load.latePercent;
    load.frames=load.intervals;delete load.intervals;
    return {HostRtp:this.host.fields('ms'),EncodedFrames:load};
  }
}
