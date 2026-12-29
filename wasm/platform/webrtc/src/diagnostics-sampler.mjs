// Opt-in WebRTC diagnostics sampler. Adapted from the approved prototype's
// client/src/diagnostics.mjs (26fbbbe): same getStats selection, allowlisted
// counters and interval math. OFF means no getStats, timer, video or quality read.
// RTT, jitter-buffer and decode values are engine observations, never
// input-to-photon latency. Composition/RTP windows have separate source labels.
import {PresentationDiagnostics,EncodedDiagnostics} from './diagnostic-frames.mjs';
import {DiagnosticTrend} from './diagnostic-trend.mjs';
const KINDS=['framesReceived','framesDecoded','bytesReceived','packetsReceived','packetsLost','freezeCount',
  'totalFreezesDuration','jitterBufferDelay','jitterBufferEmittedCount','totalDecodeTime',
  'totalSamplesReceived','concealedSamples','totalInterFrameDelay','totalSquaredInterFrameDelay','framesDropped',
  'nackCount','pliCount','insertedSamplesForDeceleration','removedSamplesForAcceleration',
  // Frame assembly, the audio buffer target and concealment events (Chromium 117 and later).
  'totalAssemblyTime','framesAssembledFromMultiplePackets','jitterBufferTargetDelay','jitterBufferMinimumDelay','concealmentEvents'];
// Chromium's callback getStats() (Tizen 5.5 / Chrome 69) reports instantaneous goog* delays when the
// standard jitter-buffer and decode counters are absent. A silent callback must not stall sampling.
const LEGACY_TIMEOUT_MS=500;
const LEGACY_FIELDS={video:{videoJitterBufferMs:'googJitterBufferMs',videoCurrentDelayMs:'googCurrentDelayMs',
  videoTargetDelayMs:'googTargetDelayMs',videoDecodeMs:'googDecodeMs',videoRenderDelayMs:'googRenderDelayMs',
  videoMinPlayoutDelayMs:'googMinPlayoutDelayMs'},
  audio:{audioJitterBufferMs:'googJitterBufferMs',audioCurrentDelayMs:'googCurrentDelayMs'}};
// Chrome 69 also exposes NetEq stretch rates (fractions of samples, reported here as percent) and cumulative
// recovery counters (reported as deltas from the first legacy observation of the session).
const LEGACY_RATES={audio:{audioExpandPercent:'googExpandRate',audioSpeechExpandPercent:'googSpeechExpandRate',
  audioAcceleratePercent:'googAccelerateRate',audioPreemptiveExpandPercent:'googPreemptiveExpandRate'}};
const LEGACY_COUNTERS={video:{videoNacksSent:'googNacksSent',videoPlisSent:'googPlisSent',videoPacketsLost:'packetsLost'},
  audio:{audioPacketsLost:'packetsLost'}};
const COUNTER_NAMES=new Set(Object.values(LEGACY_COUNTERS).flatMap(names=>Object.keys(names)));
const finite=value=>typeof value==='number'&&Number.isFinite(value);
const delta=(now,before,name)=>finite(now?.[name])&&finite(before?.[name])&&now[name]>=before[name]
  ?now[name]-before[name]:null;
const field=(value,unit,coverage)=>({value,unit,coverage});
const dimension=value=>Number.isInteger(value)&&value>0&&value<=16384;

// One short line about the TV browser's video path (0.1.2, F1–F3): decoder, codec, screen and page size, SRTP and DTLS
// ciphers. Unknown parts are left out; engine strings keep only plain characters.
const plain=value=>typeof value==='string'?value.replace(/[^A-Za-z0-9 _.\-\/()+:,]/g,'').trim().slice(0,120):'';
const size=(w,h)=>dimension(w)&&dimension(h)?`${w}×${h}`:'';
export function engineFactsText(e={}){
  const parts=[];
  if(plain(e.decoder))parts.push('decoder '+plain(e.decoder));
  if(typeof e.powerEfficient==='boolean')parts.push('power efficient '+(e.powerEfficient?'yes':'no'));
  if(plain(e.codec))parts.push('codec '+plain(e.codec));
  if(size(e.screenWidth,e.screenHeight))parts.push('screen '+size(e.screenWidth,e.screenHeight));
  if(size(e.pageWidth,e.pageHeight))parts.push('page '+size(e.pageWidth,e.pageHeight));
  if(finite(e.pixelRatio)&&e.pixelRatio>0&&e.pixelRatio<=16)parts.push('pixel ratio '+Math.round(e.pixelRatio*100)/100);
  if(plain(e.srtp))parts.push('SRTP '+plain(e.srtp));
  if(plain(e.dtls))parts.push('DTLS '+plain(e.dtls));
  return parts.length?parts.join(' · ').slice(0,512):null;
}

export class WebRtcDiagnosticsSampler {
  constructor({peer=null,getPeer=null,getStats=null,video=null,clock=globalThis,interval=1000,fps=60,frameDetails=false}={}){
    this.clock=clock;this.interval=interval;this.video=video;
    // The encoded-frame transform (send cadence, frame size) costs TV work per frame: only when asked for (0.1.2).
    this.frameDetails=frameDetails===true;
    this.getPeer=getPeer??(peer?()=>peer:null);this.fps=fps;
    this.getStats=getStats??(typeof peer?.getStats==='function'?()=>peer.getStats():null);
    this.active=false;this.epoch=0;this.timer=null;this.samples=0;this.failures=0;
    this.totals=null;this.present=null;this.previous=null;this.previousQuality=null;
    this.channels=null;this.lastTimestamp=null;
  }
  isActive(){return this.active;}
  start(){
    if(this.active)return false;
    this.active=true;this.suspended=false;++this.epoch;this.samples=0;this.failures=0;
    this.live={};this.lastTimestamp=null;this.previous=new Map();this.previousQuality=null;this.channels=new Map();
    this.present=new Set();
    this.totals={duration:0,decoded:0,rendered:0,dropped:0,freezes:0,freezeSeconds:0,bytes:0,
      received:0,receivedFrames:0,lost:0,videoDelay:0,videoTarget:0,videoTargetN:0,videoMinimum:0,videoMinimumN:0,videoEmitted:0,audioDelay:0,audioEmitted:0,decodeSeconds:0,
      audioSamples:0,concealed:0,audioLost:0,messages:0,rttSum:0,rttN:0,jitterSum:0,jitterN:0,
      interDelay:0,interDelaySq:0,interFrames:0,engineDropped:0,nack:0,pli:0,inserted:0,removed:0,
      assemblySeconds:0,assembled:0,audioTarget:0,audioTargetEmitted:0,concealEvents:0,
      width:null,height:null};
    this.legacy={failed:false,sum:{},count:{},counters:{}};
    this.rateSeconds={decoded:0,received:0,bytes:0,presented:0};
    this.resources={freeFirst:null,freeLast:null,cpuSum:0,cpuN:0,cpuMax:null,cpuPending:false};this.trend=new DiagnosticTrend();
    this.heap={first:null,last:null,max:null};this.timerDelayMax=null;this.rttMin=null;this.rttMax=null;
    this.presentation=new PresentationDiagnostics(this.video,this.fps);
    this.encoded=new EncodedDiagnostics({getPeer:this.getPeer,scope:this.clock,fps:this.fps});
    this.presentation.start();if(this.frameDetails)this.encoded.start();
    this.host={frames:0,sum:0,max:null};
    this.readScreen();
    this.readResources();
    this.schedule();
    return true;
  }
  schedule(){
    if(!this.active||this.suspended)return;
    this.due=this.clock.performance?.now?.()+this.interval;
    const epoch=this.epoch;
    this.timer=this.clock.setTimeout(()=>{if(epoch===this.epoch)return this.tick();},this.interval);
  }
  resetTransport(paused){
    if(!this.active)return false;
    ++this.epoch;this.suspended=paused;
    this.clock.clearTimeout(this.timer);this.timer=null;
    this.live={};this.previous=new Map();this.previousQuality=null;this.channels=new Map();this.lastTimestamp=null;
    this.presentation.pause();this.encoded.stop();
    if(!paused){this.presentation.start();if(this.frameDetails)this.encoded.start();this.schedule();}
    return true;
  }
  async tick(){
    this.timer=null;
    const epoch=this.epoch;
    if(!this.active||this.suspended)return;
    const delay=this.clock.performance?.now?.()-this.due;
    if(finite(delay))this.timerDelayMax=Math.max(this.timerDelayMax??0,delay,0);
    this.presentation.flush();this.encoded.sample();this.readHeap();
    let stats;
    try{
      if(!this.getStats)throw new Error('No WebRTC stats source');
      stats=await this.getStats();
    }catch(_){
      if(!this.active||epoch!==this.epoch)return;
      this.failures++;this.schedule();
      return;
    }
    if(!this.active||epoch!==this.epoch)return;
    const legacy=this.wantsLegacy(stats)?await this.readLegacy():null;
    if(!this.active||epoch!==this.epoch)return;
    this.consume(stats,legacy);
    this.samples++;
    if(this.samples%5===0)this.readResources();
    this.schedule();
    this.onSample?.();
  }
  reports(stats){
    try{
      if(stats instanceof Map)return [...stats.values()];
      if(Array.isArray(stats))return stats;
      if(typeof stats?.values==='function')return [...stats.values()];
    }catch(_){/* Malformed report: no sample is recorded. */}
    return [];
  }
  // Only engines whose standard stats lack both jitter-buffer and decode counters need the legacy API.
  wantsLegacy(stats){
    if(this.legacy.failed||typeof this.getPeer?.()?.getStats!=='function')return false;
    const video=this.reports(stats).find(row=>row?.type==='inbound-rtp'&&(row.kind??row.mediaType)==='video'&&!row.isRemote);
    return !!video&&!finite(video.jitterBufferDelay)&&!finite(video.totalDecodeTime);
  }
  readLegacy(){
    return new Promise(resolve=>{
      let settled=false,timer=null;
      const finish=value=>{
        if(settled)return;settled=true;
        if(timer!==null)this.clock.clearTimeout(timer);
        if(value===null)this.legacy.failed=true;
        resolve(value);
      };
      try{
        this.getPeer().getStats(response=>{try{finish(this.parseLegacy(response));}catch(_){finish(null);}},()=>finish(null));
      }catch(_){finish(null);return;}
      if(!settled)timer=this.clock.setTimeout(()=>finish(null),LEGACY_TIMEOUT_MS);
    });
  }
  parseLegacy(response){
    const out={};
    for(const row of response.result()){
      if(row.type!=='ssrc')continue;
      const kind=row.stat('mediaType'),fields=LEGACY_FIELDS[kind];
      if(!fields||row.stat('googJitterBufferMs')===undefined)continue;
      const sources={...fields,...LEGACY_RATES[kind],...LEGACY_COUNTERS[kind]};
      for(const [name,source] of Object.entries(sources)){
        const raw=row.stat(source),value=raw===undefined||raw===''?NaN:Number(raw);
        if(Number.isFinite(value)&&value>=0)out[name]=value;
      }
    }
    return out;
  }
  // TV-wide values from tizen.systeminfo, as the WASM report shows them: never the app's CPU, never invented.
  readResources(){
    const info=this.clock.tizen?.systeminfo;if(!info)return;
    const resources=this.resources,epoch=this.epoch;
    try{
      const free=info.getAvailableMemory?.();
      if(finite(free)&&free>0){const mb=free/1048576;resources.freeFirst??=mb;resources.freeLast=mb;}
    }catch(_){/* Capability unavailable: stays unavailable. */}
    try{
      if(!resources.cpuPending&&typeof info.getPropertyValue==='function'){
        resources.cpuPending=true;
        info.getPropertyValue('CPU',cpu=>{
          resources.cpuPending=false;
          if(!this.active||epoch!==this.epoch||!finite(cpu?.load))return;
          const load=cpu.load*100;resources.cpuSum+=load;resources.cpuN++;resources.cpuMax=Math.max(resources.cpuMax??0,load);
        },()=>{resources.cpuPending=false;});
      }
    }catch(_){resources.cpuPending=false;}
  }
  // A cumulative legacy counter contributes only its forward movement; a drop (peer replaced) rebases it.
  legacyCounter(name,value){
    const counter=this.legacy.counters[name]??(this.legacy.counters[name]={last:value,total:0});
    if(value>=counter.last)counter.total+=value-counter.last;
    counter.last=value;
  }
  consume(stats,legacy=null){
    const reports=this.reports(stats);
    const videoStats=reports.find(row=>row?.type==='inbound-rtp'&&(row.kind??row.mediaType)==='video'&&!row.isRemote);
    const audioStats=reports.find(row=>row?.type==='inbound-rtp'&&(row.kind??row.mediaType)==='audio'&&!row.isRemote);
    const transport=reports.find(row=>row?.type==='transport'&&row.selectedCandidatePairId);
    const pair=transport?reports.find(row=>row.id===transport.selectedCandidatePairId):
      reports.find(row=>row?.type==='candidate-pair'&&row.nominated&&row.state==='succeeded');
    this.observeEngine(videoStats,transport,reports);
    const beforeVideo=videoStats?this.previous.get(videoStats.id):null;
    const beforeAudio=audioStats?this.previous.get(audioStats.id):null;
    const quality=this.quality();
    const add=(name,value)=>{if(!finite(value))return;this.totals[name]+=value;this.present.add(name);};
    let elapsed=null;
    if(finite(videoStats?.timestamp)&&finite(this.lastTimestamp)&&videoStats.timestamp>this.lastTimestamp)
      elapsed=(videoStats.timestamp-this.lastTimestamp)/1000;
    if(finite(videoStats?.timestamp))this.lastTimestamp=videoStats.timestamp;
    if(elapsed!==null){this.totals.duration+=elapsed;this.present.add('duration');}
    const decoded=delta(videoStats,beforeVideo,'framesDecoded'),bytes=delta(videoStats,beforeVideo,'bytesReceived');
    this.encoded.checkFlow(decoded>0);
    if(elapsed!==null){
      add('decoded',decoded);add('bytes',bytes);
      if(decoded!==null)this.rateSeconds.decoded+=elapsed;
      if(bytes!==null)this.rateSeconds.bytes+=elapsed;
      const receivedFrames=delta(videoStats,beforeVideo,'framesReceived');
      add('receivedFrames',receivedFrames);
      if(receivedFrames!==null)this.rateSeconds.received+=elapsed;
    }
    const interDelay=delta(videoStats,beforeVideo,'totalInterFrameDelay');
    const interSquared=delta(videoStats,beforeVideo,'totalSquaredInterFrameDelay');
    if(elapsed!==null&&decoded>0&&interDelay!==null&&interSquared!==null){
      add('interDelay',interDelay);add('interDelaySq',interSquared);add('interFrames',decoded);
    }
    add('engineDropped',delta(videoStats,beforeVideo,'framesDropped'));
    // Mean time to assemble a frame from its packets, over the frames that needed more than one packet.
    const assembled=delta(videoStats,beforeVideo,'framesAssembledFromMultiplePackets');
    const assemblySeconds=delta(videoStats,beforeVideo,'totalAssemblyTime');
    if(finite(assembled)&&assembled>0&&finite(assemblySeconds)){add('assembled',assembled);add('assemblySeconds',assemblySeconds);}
    add('nack',delta(videoStats,beforeVideo,'nackCount'));
    add('pli',delta(videoStats,beforeVideo,'pliCount'));
    add('inserted',delta(audioStats,beforeAudio,'insertedSamplesForDeceleration'));
    add('removed',delta(audioStats,beforeAudio,'removedSamplesForAcceleration'));
    if(legacy)for(const [name,value] of Object.entries(legacy)){
      if(COUNTER_NAMES.has(name)){this.legacyCounter(name,value);continue;}
      this.legacy.sum[name]=(this.legacy.sum[name]??0)+value;this.legacy.count[name]=(this.legacy.count[name]??0)+1;
    }
    const received=delta(videoStats,beforeVideo,'packetsReceived');
    const lost=delta(videoStats,beforeVideo,'packetsLost');
    add('received',received);
    add('lost',lost);
    add('freezes',delta(videoStats,beforeVideo,'freezeCount'));
    add('freezeSeconds',delta(videoStats,beforeVideo,'totalFreezesDuration'));
    const decodeSeconds=delta(videoStats,beforeVideo,'totalDecodeTime');
    add('decodeSeconds',decodeSeconds);
    const videoEmitted=delta(videoStats,beforeVideo,'jitterBufferEmittedCount');
    const videoDelay=delta(videoStats,beforeVideo,'jitterBufferDelay');
    if(finite(videoEmitted)&&videoEmitted>0&&finite(videoDelay)){
      add('videoEmitted',videoEmitted);add('videoDelay',videoDelay);
    }
    if(videoEmitted>0){
      const target=delta(videoStats,beforeVideo,'jitterBufferTargetDelay');
      const minimum=delta(videoStats,beforeVideo,'jitterBufferMinimumDelay');
      if(target!==null){add('videoTarget',target);add('videoTargetN',videoEmitted);}
      if(minimum!==null){add('videoMinimum',minimum);add('videoMinimumN',videoEmitted);}
    }
    const audioSamples=delta(audioStats,beforeAudio,'totalSamplesReceived');
    const concealed=delta(audioStats,beforeAudio,'concealedSamples');
    add('audioSamples',audioSamples);
    add('concealed',concealed);
    add('audioLost',delta(audioStats,beforeAudio,'packetsLost'));
    add('concealEvents',delta(audioStats,beforeAudio,'concealmentEvents'));
    const audioEmitted=delta(audioStats,beforeAudio,'jitterBufferEmittedCount');
    const audioDelay=delta(audioStats,beforeAudio,'jitterBufferDelay');
    if(finite(audioEmitted)&&audioEmitted>0&&finite(audioDelay)){
      add('audioEmitted',audioEmitted);add('audioDelay',audioDelay);
    }
    const audioTarget=delta(audioStats,beforeAudio,'jitterBufferTargetDelay');
    if(finite(audioEmitted)&&audioEmitted>0&&finite(audioTarget)){add('audioTargetEmitted',audioEmitted);add('audioTarget',audioTarget);}
    if(elapsed!==null){
      if(finite(pair?.currentRoundTripTime)&&pair.currentRoundTripTime>=0){
        this.totals.rttSum+=pair.currentRoundTripTime;this.totals.rttN++;
        this.rttMin=Math.min(this.rttMin??Infinity,pair.currentRoundTripTime);
        this.rttMax=Math.max(this.rttMax??0,pair.currentRoundTripTime);
      }
      if(finite(audioStats?.jitter)){this.totals.jitterSum+=audioStats.jitter;this.totals.jitterN++;}
    }
    let presentedFps=null;
    if(quality&&this.previousQuality&&elapsed!==null){
      const rendered=delta(quality,this.previousQuality,'totalVideoFrames'),dropped=delta(quality,this.previousQuality,'droppedVideoFrames');
      if(rendered!==null&&dropped!==null&&rendered>=dropped){
        add('rendered',rendered);add('dropped',dropped);this.rateSeconds.presented+=elapsed;
        presentedFps=(rendered-dropped)/elapsed;
      }
    }
    const receivedFrames=delta(videoStats,beforeVideo,'framesReceived');
    const ratio=(num,den)=>num!==null&&den>0?num/den:null;
    this.live={
      receivedFps:ratio(receivedFrames,elapsed),
      decodedFps:ratio(decoded,elapsed),
      presentedFps,
      bitrateMbps:ratio(bytes===null?null:8*bytes/1e6,elapsed),
      rttMs:finite(pair?.currentRoundTripTime)&&pair.currentRoundTripTime>=0?1000*pair.currentRoundTripTime:null,
      lossPercent:received!==null&&lost!==null?ratio(100*lost,received+lost):null,
      decodeMs:ratio(decodeSeconds===null?null:1000*decodeSeconds,decoded),
      videoBufferMs:ratio(videoDelay===null?null:1000*videoDelay,videoEmitted),
      audioBufferMs:ratio(audioDelay===null?null:1000*audioDelay,audioEmitted),
      concealPercent:ratio(concealed===null?null:100*concealed,audioSamples),
    };
    if(elapsed!==null)this.trend.add(elapsed,{
      decodedFps:this.live.decodedFps,bitrateMbps:this.live.bitrateMbps,presentedFps,
    });
    this.previousQuality=quality;
    const width=this.readDimension('videoWidth')??(dimension(videoStats?.frameWidth)?videoStats.frameWidth:null);
    const height=this.readDimension('videoHeight')??(dimension(videoStats?.frameHeight)?videoStats.frameHeight:null);
    if(width!==null){this.totals.width=width;this.present.add('width');}
    if(height!==null){this.totals.height=height;this.present.add('height');}
    for(const row of reports)if(row?.type==='data-channel'&&finite(row.messagesSent)){
      const id=String(row.id??'');
      const before=this.channels.get(id);
      if(finite(before)&&row.messagesSent>=before)add('messages',row.messagesSent-before);
      this.channels.set(id,row.messagesSent);
    }
    this.previous.clear();
    for(const report of [videoStats,audioStats]){
      if(!report)continue;
      const copy={};
      for(const name of KINDS)if(finite(report[name]))copy[name]=report[name];
      this.previous.set(report.id,copy);
    }
  }
  readDimension(name){
    try{const value=this.video?.[name];return dimension(value)?value:null;}catch(_){return null;}
  }
  // The screen and the page as the web engine reports them (a UHD TV usually lays web apps out at 1920×1080).
  readScreen(){
    this.engine={};
    try{
      const c=this.clock;
      Object.assign(this.engine,{screenWidth:c.screen?.width,screenHeight:c.screen?.height,pageWidth:c.innerWidth,
        pageHeight:c.innerHeight,pixelRatio:c.devicePixelRatio});
    }catch(_){/* Optional. */}
  }
  observeEngine(videoStats,transport,reports){
    try{
      const e=this.engine??(this.engine={});
      if(typeof videoStats?.decoderImplementation==='string')e.decoder=videoStats.decoderImplementation;
      if(typeof videoStats?.powerEfficientDecoder==='boolean')e.powerEfficient=videoStats.powerEfficientDecoder;
      const codec=videoStats?.codecId?reports.find(row=>row?.id===videoStats.codecId):null;
      if(typeof codec?.mimeType==='string')e.codec=codec.mimeType.replace(/^video\//i,'');
      if(typeof transport?.srtpCipher==='string')e.srtp=transport.srtpCipher;
      if(typeof transport?.dtlsCipher==='string')e.dtls=transport.dtlsCipher;
    }catch(_){/* Optional. */}
  }
  engineFacts(){return engineFactsText(this.engine??{});}
  // The PC's encode time from the gateway's host-stats (0.1.2): a frame-weighted mean and the largest maximum.
  noteHost({frames,processingMeanMs,processingMaxMs}={}){
    if(!this.active||!this.host||!Number.isInteger(frames)||frames<=0||!finite(processingMeanMs)||!finite(processingMaxMs))return;
    this.host.frames+=frames;this.host.sum+=processingMeanMs*frames;
    this.host.max=Math.max(this.host.max??0,processingMaxMs);
  }
  readHeap(){
    try{
      const bytes=this.clock.performance?.memory?.usedJSHeapSize;
      if(!finite(bytes)||bytes<0)return;
      const mib=bytes/1048576;this.heap.first??=mib;this.heap.last=mib;this.heap.max=Math.max(this.heap.max??0,mib);
    }catch(_){/* Optional nonstandard source. Never query TV RAM/CPU instead. */}
  }
  quality(){
    try{
      const value=this.video?.getVideoPlaybackQuality?.();
      if(!value)return null;
      return {totalVideoFrames:value.totalVideoFrames,droppedVideoFrames:value.droppedVideoFrames};
    }catch(_){return null;}
  }
  groups(){
    const totals=this.totals,has=name=>this.present.has(name),seconds=totals?.duration??0;
    return {
      Video:{
        decodedFps:field(this.rateSeconds.decoded>0?totals.decoded/this.rateSeconds.decoded:null,'fps','valid counter intervals'),
        receivedFps:field(this.rateSeconds.received>0?totals.receivedFrames/this.rateSeconds.received:null,'fps','valid counter intervals'),
        presentedFps:field(this.rateSeconds.presented>0?(totals.rendered-totals.dropped)/this.rateSeconds.presented:null,'fps','valid quality intervals'),
        droppedFrames:field(has('dropped')?totals.dropped:null,'frames','session'),
        renderedFrames:field(has('rendered')?totals.rendered:null,'frames','session'),
        freezes:field(has('freezes')?totals.freezes:null,'count','session'),
        freezeMs:field(has('freezeSeconds')?totals.freezeSeconds*1000:null,'ms','session'),
        decodeMsPerFrame:field(has('decodeSeconds')&&totals.decoded>0?1000*totals.decodeSeconds/totals.decoded:null,'ms','session'),
        bufferMs:field(totals&&totals.videoEmitted>0?1000*totals.videoDelay/totals.videoEmitted:null,'ms','session'),
        targetMs:field(totals?.videoTargetN>0?1000*totals.videoTarget/totals.videoTargetN:null,'ms','session'),
        minimumMs:field(totals?.videoMinimumN>0?1000*totals.videoMinimum/totals.videoMinimumN:null,'ms','session'),
        width:field(has('width')?totals.width:null,'px','sample'),
        height:field(has('height')?totals.height:null,'px','sample'),
        frameIntervalMeanMs:field(has('interFrames')&&totals.interFrames>1?1000*totals.interDelay/totals.interFrames:null,
          'ms','decoded frames (engine), session'),
        frameIntervalStddevMs:field(has('interFrames')&&totals.interFrames>1
          ?1000*Math.sqrt(Math.max(0,totals.interDelaySq/totals.interFrames-(totals.interDelay/totals.interFrames)**2)):null,
          'ms','decoded frames (engine), session'),
        engineDroppedFrames:field(has('engineDropped')?totals.engineDropped:null,'frames','session'),
        assemblyMsPerFrame:field(has('assembled')&&totals.assembled>0?1000*totals.assemblySeconds/totals.assembled:null,'ms','frames assembled from several packets, session'),
        dropsPerMinute:field(this.rateSeconds.presented>0?60*totals.dropped/this.rateSeconds.presented:null,'frames/min','valid quality intervals'),
      },
      Network:{
        bitrateMbps:field(this.rateSeconds.bytes>0?8*totals.bytes/this.rateSeconds.bytes/1e6:null,'Mbps','valid counter intervals'),
        lossPercent:field(has('received')&&has('lost')&&totals.received+totals.lost>0
          ?100*totals.lost/(totals.received+totals.lost):null,'%','session'),
        rttMs:field(totals&&totals.rttN>0?1000*totals.rttSum/totals.rttN:null,'ms','sample'),
        rttRangeMs:field(this.rttMax!==null?1000*(this.rttMax-this.rttMin):null,'ms','sample range'),
        packetsReceived:field(has('received')?totals.received:null,'packets','session'),
        packetsLost:field(has('lost')?totals.lost:null,'packets','session'),
        nackCount:field(has('nack')?totals.nack:null,'count','video, session'),
        pliCount:field(has('pli')?totals.pli:null,'count','video, session'),
      },
      Audio:{
        bufferMs:field(totals&&totals.audioEmitted>0?1000*totals.audioDelay/totals.audioEmitted:null,'ms','session'),
        targetMs:field(has('audioTarget')&&totals.audioTargetEmitted>0?1000*totals.audioTarget/totals.audioTargetEmitted:null,'ms','session'),
        concealmentEvents:field(has('concealEvents')?totals.concealEvents:null,'count','session'),
        jitterMs:field(totals&&totals.jitterN>0?1000*totals.jitterSum/totals.jitterN:null,'ms','sample'),
        concealPercent:field(has('concealed')&&has('audioSamples')&&totals.audioSamples>0
          ?100*totals.concealed/totals.audioSamples:null,'%','session'),
        packetsLost:field(has('audioLost')?totals.audioLost:null,'packets','session'),
        samplesReceived:field(has('audioSamples')?totals.audioSamples:null,'samples','session'),
        concealedSamples:field(has('concealed')?totals.concealed:null,'samples','session'),
        insertedSamples:field(has('inserted')?totals.inserted:null,'samples','session'),
        removedSamples:field(has('removed')?totals.removed:null,'samples','session'),
        timeStretchPercent:field(has('inserted')&&has('removed')&&has('audioSamples')&&totals.audioSamples>0
          ?100*(totals.inserted+totals.removed)/totals.audioSamples:null,'%','session'),
      },
      LegacyDelay:this.legacyFields(),
      Resources:this.resourceFields(),
      Input:{
        messagesSent:field(has('messages')?totals.messages:null,'messages','session'),
      },
      Host:{
        processingMeanMs:field(this.host?.frames>0?this.host.sum/this.host.frames:null,'ms','PC encode time per frame (Sunshine)'),
        processingMaxMs:field(this.host?.frames>0?this.host.max:null,'ms','PC encode time per frame (Sunshine)'),
      },
      Coverage:{
        durationMs:field(Math.round(seconds*1000),'ms','session'),
        samples:field(this.samples,'count','session'),
        decodedSeconds:field(this.rateSeconds.decoded,'s','valid counter intervals'),
        bitrateSeconds:field(this.rateSeconds.bytes,'s','valid counter intervals'),
        presentedSeconds:field(this.rateSeconds.presented,'s','valid quality intervals'),
      },
      Composition:this.presentation.groups(),CompositionRtp:this.presentation.rtp.fields('ms'),
      ...this.encoded.groups(),Trend:this.trend.fields(),
      JavaScript:{heapStartMiB:field(this.heap.first,'MiB','JS heap estimate'),
        heapEndMiB:field(this.heap.last,'MiB','JS heap estimate'),heapMaxMiB:field(this.heap.max,'MiB','JS heap estimate'),
        timerDelayMaxMs:field(this.timerDelayMax,'ms','sampler timer')},
    };
  }
  resourceFields(){
    const r=this.resources,coverage='TV-wide, not the app';
    return {cpuMean:field(r&&r.cpuN>0?r.cpuSum/r.cpuN:null,'%',coverage+', sample mean'),cpuMax:field(r?.cpuMax??null,'%',coverage+', sample max'),
      freeFirstMb:field(r?.freeFirst??null,'MB',coverage+', first sample'),freeLastMb:field(r?.freeLast??null,'MB',coverage+', last sample')};
  }
  legacyFields(){
    const out={};
    for(const names of Object.values(LEGACY_FIELDS))for(const name of Object.keys(names)){
      const n=this.legacy?.count[name]??0;
      out[name]=field(n>0?this.legacy.sum[name]/n:null,'ms','legacy goog stats, sample mean');
    }
    for(const names of Object.values(LEGACY_RATES))for(const name of Object.keys(names)){
      const n=this.legacy?.count[name]??0;
      out[name]=field(n>0?100*this.legacy.sum[name]/n:null,'%','legacy goog stats, sample mean');
    }
    for(const names of Object.values(LEGACY_COUNTERS))for(const name of Object.keys(names)){
      const counter=this.legacy?.counters[name];
      out[name]=field(counter?counter.total:null,'count','legacy goog stats, session delta');
    }
    return out;
  }
  snapshot(){
    if(!this.active)return null;
    return {groups:this.groups(),live:this.live,samples:this.samples,failures:this.failures,
      durationMs:Math.round((this.totals?.duration??0)*1000)};
  }
  notes(){
    const notes=['WebRTC engine stats; RTT and jitter buffer are not input-to-photon latency.',
      'Decoded width/height describe received pixels, not the TV panel.',
      'WASM player windows (assembly, submit, lead, clock) are not available in the WebRTC route.'];
    notes.push('Composition: rVFC submission to compositor, not the physical panel. Missed callbacks excluded from interval percentiles.',
      'Cadence p95: upper bin bound (0.25 ms); frame load p95: 1 KiB. Worst window is not session p95. Overflow windows are counted.',
      'HostRtp: received 90 kHz RTP intervals, not host capture/processing. Missing frames can enlarge intervals.',
      'CompositionRtp: RTP intervals only for adjacent compositor callbacks, not all received/captured frames.',
      'EncodedFrames: depacketized encoded access units, not network bytes or packets/frame. Last worker window may be incomplete.',
      'JavaScript heap is a nonstandard estimate, not TV RAM, decoder memory or CPU. Timer delay is main-thread scheduling.',
      'Trend: first/last 10 measured seconds; coverage excludes gaps, recovery downtime and invalid counter intervals.');
    if(!this.presentation.available)notes.push('Composition callbacks unavailable on this browser.');
    if(!this.frameDetails)notes.push('Frame details are off (Settings → Diagnosis): no send cadence or encoded frame size.');
    else if(!this.encoded.host.n)notes.push('Encoded frame source unavailable or no complete observation window.');
    if(this.encoded.failed)notes.push('Encoded observation failed; browser passthrough restored.');
    notes.push('Video cadence is the spread between consecutive decoded frames (engine counters), not compositor or panel timing.',
      'Audio time stretch is inserted plus removed samples over received samples.');
    if(Object.keys(this.legacy?.count??{}).length||Object.keys(this.legacy?.counters??{}).length)notes.push('LegacyDelay: Chromium goog* delays and stretch rates, instantaneous values averaged per sample; NACK, PLI and loss counters are session deltas. The standard jitter-buffer and decode counters are absent on this engine.');
    if(this.legacy?.failed)notes.push('Legacy goog stats unavailable or unresponsive on this engine.');
    if(!this.samples)notes.push('No WebRTC stats sample was collected.');
    if(this.failures)notes.push(this.failures+' stats sample(s) unavailable; the previous summary was retained.');
    return notes;
  }
  stop(){
    if(!this.active)return null;
    this.active=false;++this.epoch;
    if(this.timer!==null)this.clock.clearTimeout(this.timer);
    this.timer=null;
    this.presentation.pause();this.encoded.stop();
    const summary={groups:this.groups(),notes:this.notes()};
    this.previous=null;this.previousQuality=null;this.channels=null;
    return summary;
  }
}
