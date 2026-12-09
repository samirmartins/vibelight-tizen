// Measures the cadence at which this browser presents animation frames, so the
// host can follow the TV panel instead of assuming the stream FPS equals it.
// Capability-based and model-agnostic: no Tizen model table or per-frame work
// during gameplay. Sampling runs in menus and stops after 240 frames or 8 s.
const COMMON_RATES=[23.976,24,25,29.97,30,50,59.94,60,100,119.88,120];
const MIN_SAMPLES=30,MAX_SAMPLES=240,DEADLINE_MS=8000,MIN_DELTA=7.5,MAX_DELTA=43,MIN_X100=2000,MAX_X100=24000;

export function snapRefreshRate(hz){
  let best=hz,bestDistance=0.45;
  for(const rate of COMMON_RATES){
    const distance=Math.abs(hz-rate);
    if(distance<bestDistance){best=rate;bestDistance=distance;}
  }
  return best;
}

export class DisplayRefresh {
  constructor({raf=globalThis.requestAnimationFrame?.bind(globalThis),cancel=globalThis.cancelAnimationFrame?.bind(globalThis),
    now=()=>Date.now()}={}){
    Object.assign(this,{raf,cancel,now});this.samples=[];this.handle=0;this.last=0;this.deadline=0;
    this.rawHz=0;this.deviationMs=0;this.x100=0;this.epoch=0;
  }
  start(){
    if(this.handle||typeof this.raf!=='function')return false;
    const epoch=++this.epoch;
    this.samples.length=0;this.last=0;this.deadline=this.now()+DEADLINE_MS;
    const sample=timestamp=>{
      if(epoch!==this.epoch)return;
      this.handle=0;
      if(this.last){
        const delta=timestamp-this.last;
        if(delta>=MIN_DELTA&&delta<=MAX_DELTA)this.samples.push(delta);
      }
      this.last=timestamp;
      if(this.samples.length>=MAX_SAMPLES||this.now()>=this.deadline){this.finish();return;}
      this.handle=this.raf(sample);
    };
    this.handle=this.raf(sample);return true;
  }
  stop(){++this.epoch;if(this.handle&&typeof this.cancel==='function')this.cancel(this.handle);this.handle=0;this.finish();}
  finish(){
    if(this.samples.length<MIN_SAMPLES)return false;
    const samples=[...this.samples].sort((a,b)=>a-b);
    const trim=Math.floor(samples.length*0.1);
    let sum=0,sumSq=0,count=0;
    for(let i=trim;i<samples.length-trim;i++){sum+=samples[i];sumSq+=samples[i]*samples[i];count++;}
    if(!count)return false;
    const mean=sum/count,variance=sumSq/count-mean*mean,deviation=Math.sqrt(Math.max(0,variance));
    // Mixed cadence (for example 60/30 Hz callbacks under menu load) is not a
    // panel measurement; keep the last reliable estimate instead.
    if(!Number.isFinite(mean)||!Number.isFinite(deviation)||mean<=0||deviation>mean*0.05)return false;
    const hz=snapRefreshRate(1000/mean),value=Math.round(hz*100);
    if(value<MIN_X100||value>MAX_X100)return false;
    this.rawHz=1000/mean;this.deviationMs=deviation;this.x100=value;return true;
  }
  rateX100(fps){
    if(this.x100===0&&this.samples.length>=MIN_SAMPLES)this.finish();
    if(this.x100>=MIN_X100&&this.x100<=MAX_X100)return this.x100;
    const fallback=Number.parseInt(fps,10);
    return Number.isFinite(fallback)&&fallback>0?fallback*100:6000;
  }
}
