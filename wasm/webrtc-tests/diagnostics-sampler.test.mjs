import test from 'node:test';
import assert from 'node:assert/strict';
import {WebRtcDiagnosticsSampler} from '../platform/webrtc/src/diagnostics-sampler.mjs';
import {DiagnosticsStore,DiagnosticsSession,validDiagnostic} from '../platform/webrtc/src/diagnostics-store.mjs';
import {DiagnosticWindow,WindowSummary,PresentationDiagnostics,EncodedDiagnostics,encodedDiagnosticsWorker} from '../platform/webrtc/src/diagnostic-frames.mjs';

test('bounded histogram reports window percentiles honestly, including overflow',()=>{
  const window=new DiagnosticWindow(0.25,20);
  for(let i=0;i<95;i++)window.add(16.67);
  for(let i=0;i<5;i++)window.add(50);
  const sample=window.take();
  assert.equal(sample.n,100);assert.equal(sample.p95,16.75);assert.equal(sample.max,50);
  assert.equal(sample.late,5);assert.equal(window.take(),null);
  for(let i=0;i<100000;i++)window.add(3000);
  assert.equal(window.bins.length,8192);assert.equal(window.take().p95,null);
  const summary=new WindowSummary();summary.add(sample);summary.add({n:1,sum:20,max:20,p95:20,deviation:0,late:0});
  assert.equal(summary.fields('ms').intervals.value,101);
  assert.equal(summary.fields('ms').worstWindowP95.value,20);
});

test('presentation callbacks are opt-in, exclude coalesced intervals and cannot outlive pause/stop',()=>{
  const requests=new Map();let serial=0;const video={
    requestVideoFrameCallback(fn){requests.set(++serial,fn);return serial;},
    cancelVideoFrameCallback(id){requests.delete(id);}};
  const observer=new PresentationDiagnostics(video,60);
  assert.equal(requests.size,0);observer.start();
  const emit=(time,frames)=>{const [id,fn]=requests.entries().next().value;requests.delete(id);fn(time,{presentationTime:time,presentedFrames:frames});};
  emit(0,1);emit(16,2);emit(48,4);emit(64,5);observer.flush();
  assert.equal(observer.groups().intervals.value,2,'unknown intermediate frame intervals excluded');
  assert.equal(observer.groups().missedCallbacks.value,1);
  assert.equal(observer.groups().maxCallbackGap.value,32);
  const stale=requests.values().next().value;observer.pause();stale(100,{presentationTime:100,presentedFrames:6});
  assert.equal(requests.size,0);observer.start();emit(10000,1);emit(10017,2);observer.pause();observer.flush();
  assert.equal(observer.groups().max.value,17,'recovery downtime is not frame cadence');
  assert.equal(requests.size,0);
});

test('encoded worker forwards identical frames and measures 90kHz RTP wrap, without retaining payload',async()=>{
  let handler;const messages=[];const scope={postMessage:value=>messages.push(value),
    addEventListener(type,fn){if(type==='message')handler=fn;},TransformStream};
  encodedDiagnosticsWorker(scope,DiagnosticWindow);
  assert.equal(messages.shift().type,'ready');
  const frames=[{timestamp:4294965796,data:new ArrayBuffer(1024)},
    {timestamp:0,data:new ArrayBuffer(2048)},{timestamp:1500,data:new ArrayBuffer(3072)}];
  const output=[];let finish;
  const done=new Promise(resolve=>{finish=resolve;});
  scope.onrtctransform({transformer:{readable:new ReadableStream({start(controller){frames.forEach(frame=>controller.enqueue(frame));controller.close();}}),
    writable:new WritableStream({write(frame){output.push(frame);},close(){finish();}})}});
  await done;handler({data:{type:'sample',id:1}});
  const sample=messages.find(message=>message.type==='sample');
  assert.deepEqual(output,frames);assert.equal(output[0],frames[0]);
  assert.equal(sample.host.n,2);assert.ok(Math.abs(sample.host.sum-100/3)<0.00001);
  assert.equal(sample.load.n,3);assert.equal(sample.load.sum,6);assert.equal(sample.load.max,3);
  assert.equal(JSON.stringify(sample).includes('data'),false);
});

test('encoded collector attaches only after ready, removes a failed transform and ignores stale replies',()=>{
  let created=0,worker;const receiver={track:{kind:'video'},transform:null};
  const scope={RTCRtpScriptTransform:class{constructor(w){this.worker=w;}},
    Worker:class{constructor(){created++;worker=this;}postMessage(message){this.sent=message;}terminate(){this.terminated=true;}},
    Blob:class{},URL:{createObjectURL:()=>'/local-worker',revokeObjectURL(){}}};
  const collector=new EncodedDiagnostics({getPeer:()=>({getReceivers:()=>[receiver]}),scope});
  assert.equal(created,0);collector.start();assert.equal(created,1);assert.equal(receiver.transform,null);
  worker.onmessage({data:{type:'ready'}});assert.ok(receiver.transform);
  collector.sample();const stale=worker.onmessage;
  worker.onerror({preventDefault(){}});assert.equal(receiver.transform,null);assert.equal(worker.terminated,true);
  stale({data:{type:'sample',id:1,host:{n:10,sum:100,max:10,p95:10,deviation:0,late:0},load:null}});
  assert.equal(collector.groups().HostRtp.intervals.value,0);
  collector.stop();assert.equal(receiver.transform,null);
});

test('API presence without delivered encoded frames is unavailable, not a fake zero measurement',()=>{
  let worker;const receiver={track:{kind:'video'},transform:null};
  const scope={RTCRtpScriptTransform:class{},Worker:class{constructor(){worker=this;}postMessage(message){this.sent=message;}terminate(){}},
    Blob:class{},URL:{createObjectURL:()=>'/local-worker',revokeObjectURL(){}}};
  const collector=new EncodedDiagnostics({scope,getPeer:()=>({getReceivers:()=>[receiver]})});
  collector.start();worker.onmessage({data:{type:'ready'}});
  for(let i=1;i<=3;i++){collector.sample();worker.onmessage({data:{type:'sample',id:i,host:null,load:null,seen:0}});collector.checkFlow(true);}
  assert.equal(collector.status,'unavailable');assert.equal(receiver.transform,null);
  assert.equal(collector.groups().EncodedFrames.mean.value,null);
});

class FakeClock {
  constructor(){this.tasks=new Map();this.next=1;this.time=1000;}
  now(){return this.time;}
  performance={now:()=>this.time};
  setTimeout(fn,ms){const id=this.next++;this.tasks.set(id,{fn,at:this.time+ms});return id;}
  clearTimeout(id){this.tasks.delete(id);}
  get size(){return this.tasks.size;}
  async advance(ms){
    this.time+=ms;
    for(const [id,task] of [...this.tasks])if(task.at<=this.time){this.tasks.delete(id);await task.fn();}
  }
}
function video({width=1920,height=1080,quality={totalVideoFrames:0,droppedVideoFrames:0}}={}){
  return {videoWidth:width,videoHeight:height,getVideoPlaybackQuality:()=>quality};
}
function videoReport(extra={}){
  return {id:'vid',type:'inbound-rtp',kind:'video',isRemote:false,
    timestamp:0,framesDecoded:0,bytesReceived:0,packetsReceived:0,packetsLost:0,
    freezeCount:0,totalFreezesDuration:0,jitterBufferDelay:0,jitterBufferEmittedCount:0,
    totalDecodeTime:0,frameWidth:1920,frameHeight:1080,...extra};
}
function audioReport(extra={}){
  return {id:'aud',type:'inbound-rtp',kind:'audio',isRemote:false,
    timestamp:0,packetsReceived:0,packetsLost:0,jitter:0,totalSamplesReceived:0,
    concealedSamples:0,jitterBufferDelay:0,jitterBufferEmittedCount:0,...extra};
}
function pair(rtt=0){return {id:'pair',type:'candidate-pair',nominated:true,state:'succeeded',currentRoundTripTime:rtt};}
function channel(sent=0){return {id:'dc',type:'data-channel',messagesSent:sent};}
function report({video:videoStats,audio:audioStats,sent=0}={}){
  const rows=[videoStats,audioStats,pair(0.005),channel(sent)].filter(Boolean);
  return new Map(rows.map(row=>[row.id,row]));
}
const count=(groups,group,field)=>groups?.[group]?.[field]?.value;
test('trend and JS heap are opt-in bounded summaries, with coverage and source-specific units',async()=>{
  const clock=new FakeClock();let reads=0,index=0;
  Object.defineProperty(clock.performance,'memory',{get(){reads++;return {usedJSHeapSize:++index*1048576};}});
  let t=0;
  const sampler=new WebRtcDiagnosticsSampler({clock,video:video(),getStats:()=>report({
    video:videoReport({timestamp:++t*1000,framesDecoded:t*60,bytesReceived:t*125000})})});
  assert.equal(reads,0);sampler.start();
  for(let i=0;i<40;i++)await clock.advance(1000);
  const result=sampler.stop(),g=result.groups;
  assert.equal(count(g,'Trend','firstDecodedFps'),60);assert.equal(count(g,'Trend','lastDecodedFps'),60);
  assert.equal(count(g,'Trend','firstBitrateMbps'),1);assert.equal(count(g,'Trend','lastBitrateMbps'),1);
  assert.equal(count(g,'Trend','firstCoverageSeconds'),10);assert.equal(count(g,'Trend','lastCoverageSeconds'),10);
  assert.equal(count(g,'JavaScript','heapStartMiB'),1);assert.equal(count(g,'JavaScript','heapEndMiB'),40);
  assert.equal(count(g,'JavaScript','heapMaxMiB'),40);assert.equal(reads,40);
  assert.ok(sampler.trend.last.length<=10);assert.equal(clock.size,0);
  assert.ok(result.notes.some(note=>/heap.*TV RAM/i.test(note)));
});

test('missing counters do not dilute rate denominators or invent trends and heap',async()=>{
  const clock=new FakeClock();const rows=[videoReport({timestamp:1000}),
    videoReport({timestamp:2000,framesDecoded:60,bytesReceived:1000}),
    {...videoReport({timestamp:3000}),framesDecoded:undefined,bytesReceived:undefined},
    videoReport({timestamp:4000,framesDecoded:120,bytesReceived:2000}),
    videoReport({timestamp:5000,framesDecoded:180,bytesReceived:3000})];
  const sampler=new WebRtcDiagnosticsSampler({clock,getStats:()=>report({video:rows.shift()})});
  sampler.start();for(let i=0;i<5;i++)await clock.advance(1000);
  const g=sampler.stop().groups;
  assert.equal(count(g,'Video','decodedFps'),60);
  assert.equal(count(g,'Network','bitrateMbps'),0.008);
  assert.equal(count(g,'JavaScript','heapStartMiB'),null);
  assert.equal(count(g,'Trend','firstPresentedFps'),null);
  assert.equal(count(g,'Trend','firstCoverageSeconds'),2);
});
test('missing quality samples establish a fresh baseline instead of overstating browser FPS',async()=>{
  const clock=new FakeClock();let i=0,q=0;
  const sampler=new WebRtcDiagnosticsSampler({clock,getStats:()=>report({video:videoReport({timestamp:++i*1000})}),
    video:{getVideoPlaybackQuality(){q++;return q===2?null:{totalVideoFrames:q*60,droppedVideoFrames:0};}}});
  sampler.start();for(let i=0;i<4;i++)await clock.advance(1000);
  assert.equal(count(sampler.stop().groups,'Video','presentedFps'),60);
});
test('a timer queued before recovery cannot sample the new transport or restart observers',async()=>{
  const clock=new FakeClock();let calls=0;
  const sampler=new WebRtcDiagnosticsSampler({clock,getStats(){calls++;}});
  sampler.start();const oldTick=clock.tasks.values().next().value.fn;
  sampler.resetTransport(true);await oldTick();assert.equal(calls,0);assert.equal(clock.size,0);
  sampler.resetTransport(false);await oldTick();assert.equal(calls,0);assert.equal(clock.size,1);
  sampler.stop();await oldTick();assert.equal(calls,0);assert.equal(clock.size,0);
});
test('transport recovery does no work while diagnostics are OFF',()=>{
  const clock=new FakeClock();let calls=0;
  const sampler=new WebRtcDiagnosticsSampler({clock,getStats:()=>{calls++;}});
  assert.equal(sampler.resetTransport(true),false);assert.equal(sampler.resetTransport(false),false);
  assert.equal(calls,0);assert.equal(clock.size,0);assert.equal(sampler.previous,null);
});
test('opt-in recovery retains session totals, pauses sampling and discards late stats from the old peer',async()=>{
  const clock=new FakeClock();let release;
  const sampler=new WebRtcDiagnosticsSampler({clock,getStats:()=>new Promise(resolve=>{release=resolve;})});
  sampler.start();sampler.totals.bytes=500;const pending=clock.advance(1000);
  sampler.resetTransport(true);release(report({video:videoReport({bytesReceived:999999})}));await pending;
  assert.equal(sampler.samples,0);assert.equal(clock.size,0);assert.equal(sampler.totals.bytes,500);
  let time=0;sampler.getStats=()=>report({video:videoReport({timestamp:++time*1000,bytesReceived:time*100})});
  sampler.resetTransport(false);await clock.advance(1000);await clock.advance(1000);
  assert.equal(sampler.totals.bytes,600);assert.equal(sampler.totals.duration,1);sampler.stop();assert.equal(clock.size,0);
});

test('an inactive sampler never touches stats, video or timers',()=>{
  const clock=new FakeClock();
  let stats=0;
  const guarded={get videoWidth(){throw Error('video touched while OFF');},
    getVideoPlaybackQuality(){throw Error('quality touched while OFF');}};
  const sampler=new WebRtcDiagnosticsSampler({getStats(){stats++;throw Error('stats read while OFF');},
    video:guarded,clock});
  assert.equal(sampler.isActive(),false);
  assert.equal(sampler.snapshot(),null);
  assert.equal(clock.size,0);
  assert.equal(stats,0);
});

test('start samples only on the explicit call, at the one-second cadence, and stop cancels it',async()=>{
  const clock=new FakeClock();let calls=0;
  const sampler=new WebRtcDiagnosticsSampler({clock,getStats(){calls++;return Promise.resolve(report());},video:video()});
  assert.equal(sampler.start(),true);
  assert.equal(sampler.start(),false,'start is idempotent');
  assert.equal(calls,0);
  assert.equal(clock.size,1);
  await clock.advance(1000);
  assert.equal(calls,1);
  assert.equal(clock.size,1,'one retry/next timer, never a leak');
  await clock.advance(1000);
  assert.equal(calls,2);
  sampler.stop();
  assert.equal(clock.size,0);
  assert.equal(sampler.stop(),null,'a second stop records nothing');
});

test('session aggregates use allowlisted counters with honest units and no invented zeros',async()=>{
  const clock=new FakeClock();
  const quality={totalVideoFrames:0,droppedVideoFrames:0};
  const samples=[
    report({video:videoReport({timestamp:1000}),audio:audioReport({timestamp:1000}),sent:10}),
    report({video:videoReport({timestamp:2000,framesDecoded:60,bytesReceived:3750000,
        packetsReceived:1000,packetsLost:10,freezeCount:1,totalFreezesDuration:0.25,
        jitterBufferDelay:0.5,jitterBufferEmittedCount:100,totalDecodeTime:0.1}),
      audio:audioReport({timestamp:2000,packetsReceived:400,packetsLost:3,jitter:0.004,
        totalSamplesReceived:48000,concealedSamples:480,jitterBufferDelay:0.2,jitterBufferEmittedCount:40}),
      sent:40}),
  ];
  const sampler=new WebRtcDiagnosticsSampler({clock,getStats:()=>Promise.resolve(samples.shift()),video:video({quality})});
  sampler.start();
  await clock.advance(1000);              // Baseline counters only.
  quality.totalVideoFrames=60;quality.droppedVideoFrames=2;
  await clock.advance(1000);              // One measured second.
  const summary=sampler.stop();
  const g=summary.groups;
  assert.equal(count(g,'Video','decodedFps'),60);
  assert.equal(count(g,'Video','presentedFps'),58);
  assert.equal(count(g,'Video','droppedFrames'),2);
  assert.equal(count(g,'Video','renderedFrames'),60);
  assert.equal(count(g,'Video','freezes'),1);
  assert.equal(count(g,'Video','freezeMs'),250);
  assert.equal(count(g,'Video','decodeMsPerFrame'),1000*0.1/60);
  assert.equal(count(g,'Video','bufferMs'),5);
  assert.equal(count(g,'Video','width'),1920);
  assert.equal(count(g,'Video','height'),1080);
  assert.equal(count(g,'Network','bitrateMbps'),30);
  assert.equal(count(g,'Network','lossPercent'),100*10/1010);
  assert.equal(count(g,'Network','rttMs'),5);
  assert.equal(count(g,'Network','packetsReceived'),1000);
  assert.equal(count(g,'Network','packetsLost'),10);
  assert.equal(count(g,'Audio','bufferMs'),5);
  assert.equal(count(g,'Audio','jitterMs'),4);
  assert.equal(count(g,'Audio','concealPercent'),1);
  assert.equal(count(g,'Audio','packetsLost'),3);
  assert.equal(count(g,'Audio','samplesReceived'),48000);
  assert.equal(count(g,'Audio','concealedSamples'),480);
  assert.equal(count(g,'Input','messagesSent'),30);
  assert.equal(count(g,'Coverage','durationMs'),1000);
  assert.equal(count(g,'Coverage','samples'),2);
  assert.equal(g.Video.decodedFps.unit,'fps');
  assert.equal(g.Network.rttMs.unit,'ms');
  assert.equal(g.Network.lossPercent.unit,'%');
  // Evidence of a schema that never carries raw stats or addresses.
  const text=JSON.stringify(summary);
  for(const forbidden of ['jitterBufferDelay','freezeCount','frameWidth','certificateId','remoteAddress','transportId','sdp'])
    assert.equal(text.includes(forbidden),false,forbidden);
});

test('the live window follows the latest sample while history retains weighted session rates',async()=>{
  const clock=new FakeClock();
  const samples=[videoReport({timestamp:1000,framesReceived:0}),
    videoReport({timestamp:2000,framesReceived:62,framesDecoded:60,bytesReceived:3750000}),
    videoReport({timestamp:3000,framesReceived:95,framesDecoded:90,bytesReceived:5000000})];
  const sampler=new WebRtcDiagnosticsSampler({clock,getStats:()=>report({video:samples.shift()})});
  const windows=[];sampler.onSample=()=>windows.push(sampler.snapshot().live);
  sampler.start();
  for(let i=0;i<3;i++)await clock.advance(1000);
  assert.deepEqual(windows.map(window=>window.receivedFps),[null,62,33]);
  assert.deepEqual(windows.map(window=>window.decodedFps),[null,60,30]);
  assert.deepEqual(windows.map(window=>window.bitrateMbps),[null,30,10]);
  assert.equal(count(sampler.snapshot().groups,'Video','decodedFps'),45);
  sampler.resetTransport(true);
  assert.deepEqual(sampler.snapshot().live,{},'recovery clears stale live values');
  assert.equal(count(sampler.stop().groups,'Video','decodedFps'),45);
});

test('missing audio never becomes zero and absent counters stay null',async()=>{
  const clock=new FakeClock();
  const samples=[report({video:videoReport({timestamp:1000})}),
    report({video:videoReport({timestamp:2000,framesDecoded:60,bytesReceived:1000,packetsReceived:60})})];
  const sampler=new WebRtcDiagnosticsSampler({clock,getStats:()=>Promise.resolve(samples.shift()),
    video:{videoWidth:1920,videoHeight:1080}});
  sampler.start();await clock.advance(1000);await clock.advance(1000);
  const g=sampler.stop().groups;
  for(const field of ['bufferMs','jitterMs','concealPercent','packetsLost','samplesReceived','concealedSamples'])
    assert.equal(count(g,'Audio',field),null,field);
  assert.equal(count(g,'Video','droppedFrames'),null,'no playback quality source');
});

test('a counter reset is ignored instead of producing a negative or invented value',async()=>{
  const clock=new FakeClock();
  const quality={totalVideoFrames:0,droppedVideoFrames:0};
  const samples=[report({video:videoReport({timestamp:1000,framesDecoded:600,packetsReceived:600}),sent:50}),
    report({video:videoReport({timestamp:2000,framesDecoded:3,packetsReceived:3,packetsLost:1}),sent:2})];
  const sampler=new WebRtcDiagnosticsSampler({clock,getStats:()=>Promise.resolve(samples.shift()),video:video({quality})});
  sampler.start();await clock.advance(1000);await clock.advance(1000);
  const g=sampler.stop().groups;
  assert.equal(count(g,'Video','decodedFps'),null);
  assert.equal(count(g,'Network','lossPercent'),null);
  assert.equal(count(g,'Input','messagesSent'),null);
  assert.equal(count(g,'Network','packetsReceived'),null);
});

test('a stats failure keeps the previous summary, reports it and retries on the next tick',async()=>{
  const clock=new FakeClock();let calls=0;
  const ok=report({video:videoReport({timestamp:1000}),audio:audioReport({timestamp:1000})});
  const next=report({video:videoReport({timestamp:2000,framesDecoded:60,packetsReceived:60}),
    audio:audioReport({timestamp:2000})});
  const sampler=new WebRtcDiagnosticsSampler({clock,getStats(){
    calls++;
    if(calls===2)return Promise.reject(new Error('engine gone'));
    return Promise.resolve(calls===1?ok:next);
  },video:video()});
  sampler.start();
  await clock.advance(1000);
  await clock.advance(1000);              // Failure, no consume.
  assert.equal(clock.size,1,'still retrying');
  assert.equal(sampler.snapshot().failures,1);
  await clock.advance(1000);
  const summary=sampler.stop();
  assert.equal(count(summary.groups,'Video','decodedFps'),60);
  assert.ok(summary.notes.some(note=>/unavailable/.test(note)));
});

test('stop during an in-flight sample discards the late result',async()=>{
  const clock=new FakeClock();let release;
  const pending=new Promise(resolve=>{release=resolve;});
  const sampler=new WebRtcDiagnosticsSampler({clock,getStats:()=>pending,video:video()});
  sampler.start();
  const run=clock.advance(1000);          // The sample awaits the pending promise.
  sampler.stop();
  release(report({video:videoReport({timestamp:1000,framesDecoded:60,packetsReceived:60})}));
  await run;
  assert.equal(clock.size,0);
  assert.equal(sampler.snapshot(),null);
});

test('finished records document the WebRTC engine and its latency limits',async()=>{
  const clock=new FakeClock();
  const samples=[report({video:videoReport({timestamp:1000})}),
    report({video:videoReport({timestamp:2000,framesDecoded:60,packetsReceived:60})})];
  const sampler=new WebRtcDiagnosticsSampler({clock,getStats:()=>Promise.resolve(samples.shift()),video:video()});
  sampler.start();await clock.advance(1000);await clock.advance(1000);
  const summary=sampler.stop();
  assert.ok(summary.notes.some(note=>/not input-to-photon latency/.test(note)));
  assert.ok(summary.notes.some(note=>/assembly/.test(note)&&/clock/.test(note)));
});

test('the store saves sampler groups and compares them without touching the engine again',async()=>{
  const clock=new FakeClock();
  const samples=[report({video:videoReport({timestamp:1000})}),
    report({video:videoReport({timestamp:2000,framesDecoded:60,packetsReceived:60})})];
  const sampler=new WebRtcDiagnosticsSampler({clock,getStats:()=>Promise.resolve(samples.shift()),video:video()});
  const data=new Map();
  const store=new DiagnosticsStore({getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,value)});
  const session=new DiagnosticsSession({store,clock,now:()=>clock.now(),sampler,
    context:{version:'4.0.4',build:'local',variant:'Normal',appId:'7',title:'Alpha',durationMs:600000,
      settings:{width:1920,height:1080,fps:60,codec:'h264'}}});
  assert.equal(session.activate(),true);
  await clock.advance(1000);await clock.advance(1000);
  const result=session.finish();
  assert.equal(result.saved,true);
  assert.equal(validDiagnostic(result.record),true);
  assert.equal(result.record.context.recordedMs,2000);
  assert.equal(result.record.groups.Video.decodedFps.value,60);
  assert.equal(store.list().length,1);
  assert.equal(clock.size,0,'finish leaves no diagnostic timer behind');
});

// Cadence, recovery and audio-stretch sources. Each value comes from one named
// engine counter; a missing counter is null, never a fabricated zero.
test('cadence stddev, engine drops, NACK/PLI and audio stretch come from their own counters',async()=>{
  const clock=new FakeClock();let t=0;
  // 60 decoded frames per second alternating 15 ms and 18 ms apart: mean 16.5 ms, stddev 1.5 ms.
  const sampler=new WebRtcDiagnosticsSampler({clock,getStats:()=>{t++;return report({
    video:videoReport({timestamp:t*1000,framesDecoded:t*60,totalInterFrameDelay:t*0.99,totalSquaredInterFrameDelay:t*0.01647,
      framesDropped:t*2,nackCount:t*3,pliCount:t}),
    audio:audioReport({timestamp:t*1000,totalSamplesReceived:t*48000,insertedSamplesForDeceleration:t*480,removedSamplesForAcceleration:t*240})});}});
  sampler.start();for(let i=0;i<4;i++)await clock.advance(1000);
  const g=sampler.stop().groups;
  assert.ok(Math.abs(count(g,'Video','frameIntervalStddevMs')-1.5)<0.01,String(count(g,'Video','frameIntervalStddevMs')));
  assert.ok(Math.abs(count(g,'Video','frameIntervalMeanMs')-16.5)<0.01);
  assert.equal(count(g,'Video','engineDroppedFrames'),6);
  assert.equal(count(g,'Network','nackCount'),9);assert.equal(count(g,'Network','pliCount'),3);
  assert.equal(count(g,'Audio','insertedSamples'),1440);assert.equal(count(g,'Audio','removedSamples'),720);
  assert.ok(Math.abs(count(g,'Audio','timeStretchPercent')-1.5)<0.0001);
  assert.equal(g.Video.frameIntervalStddevMs.unit,'ms');
  assert.match(g.Video.frameIntervalStddevMs.coverage,/decoded/);
});
test('engines without those counters report unavailable instead of zero',async()=>{
  const clock=new FakeClock();let t=0;
  const sampler=new WebRtcDiagnosticsSampler({clock,getStats:()=>report({
    video:videoReport({timestamp:++t*1000,framesDecoded:t*60}),audio:audioReport({timestamp:t*1000,totalSamplesReceived:t*48000})})});
  sampler.start();for(let i=0;i<3;i++)await clock.advance(1000);
  const g=sampler.stop().groups;
  for(const [group,name] of [['Video','frameIntervalStddevMs'],['Video','frameIntervalMeanMs'],['Video','engineDroppedFrames'],
    ['Network','nackCount'],['Network','pliCount'],['Audio','insertedSamples'],['Audio','removedSamples'],['Audio','timeStretchPercent']])
    assert.equal(count(g,group,name),null,group+'.'+name);
});

// Legacy Chromium (Tizen 5.5, Chrome 69) lacks the standard jitter-buffer and decode
// counters but answers the callback form of getStats with goog* statistics.
function legacyResponse(rows){
  return {result:()=>rows.map(row=>({type:'ssrc',id:'ssrc_'+row.mediaType,names:()=>Object.keys(row),stat:name=>row[name]}))};
}
// Chrome 69 inbound-rtp has no jitter-buffer or decode counters at all (not zero).
const oldEngineVideo=extra=>{const row=videoReport(extra);delete row.jitterBufferDelay;delete row.jitterBufferEmittedCount;delete row.totalDecodeTime;return row;};
const oldEngineAudio=extra=>{const row=audioReport(extra);delete row.jitterBufferDelay;delete row.jitterBufferEmittedCount;return row;};
const legacyRows=[
  {mediaType:'video',googJitterBufferMs:'30',googCurrentDelayMs:'50',googTargetDelayMs:'45',googDecodeMs:'4',googRenderDelayMs:'10',googMinPlayoutDelayMs:'0'},
  {mediaType:'audio',googJitterBufferMs:'60',googCurrentDelayMs:'70'}];
test('legacy goog delay stats fill in only when the standard counters are absent',async()=>{
  const clock=new FakeClock();let t=0,legacyCalls=0;
  const peer={getStats(callback){legacyCalls++;callback(legacyResponse(legacyRows));}};
  const sampler=new WebRtcDiagnosticsSampler({clock,getPeer:()=>peer,getStats:()=>report({
    video:oldEngineVideo({timestamp:++t*1000,framesDecoded:t*60}),audio:oldEngineAudio({timestamp:t*1000,totalSamplesReceived:t*48000})})});
  sampler.start();assert.equal(legacyCalls,0,'nothing is requested before the first sample');
  for(let i=0;i<3;i++)await clock.advance(1000);
  const result=sampler.stop(),g=result.groups;
  assert.ok(legacyCalls>=2);
  assert.equal(count(g,'LegacyDelay','videoJitterBufferMs'),30);assert.equal(count(g,'LegacyDelay','videoCurrentDelayMs'),50);
  assert.equal(count(g,'LegacyDelay','videoTargetDelayMs'),45);assert.equal(count(g,'LegacyDelay','videoDecodeMs'),4);
  assert.equal(count(g,'LegacyDelay','videoRenderDelayMs'),10);assert.equal(count(g,'LegacyDelay','audioJitterBufferMs'),60);
  assert.equal(count(g,'LegacyDelay','audioCurrentDelayMs'),70);
  assert.match(g.LegacyDelay.videoJitterBufferMs.coverage,/legacy goog/);
  assert.ok(result.notes.some(note=>/goog/i.test(note)));
});
test('legacy audio stretch rates and recovery counters are reported with their own source labels',async()=>{
  const clock=new FakeClock();let t=0;
  const rowsAt=n=>[
    {mediaType:'video',googJitterBufferMs:'30',googNacksSent:String(10+n*2),googPlisSent:String(n),packetsLost:String(100+n*3)},
    {mediaType:'audio',googJitterBufferMs:'60',googExpandRate:'0.02',googSpeechExpandRate:'0.01',
      googAccelerateRate:'0.04',googPreemptiveExpandRate:'0.00',packetsLost:String(5+n)}];
  const peer={getStats(callback){callback(legacyResponse(rowsAt(t)));}};
  const sampler=new WebRtcDiagnosticsSampler({clock,getPeer:()=>peer,getStats:()=>report({
    video:oldEngineVideo({timestamp:++t*1000,framesDecoded:t*60}),audio:oldEngineAudio({timestamp:t*1000,totalSamplesReceived:t*48000})})});
  sampler.start();
  for(let i=0;i<4;i++)await clock.advance(1000);
  const result=sampler.stop(),g=result.groups.LegacyDelay;
  // Instantaneous rates are fractions in Chrome 69; the report states percent of samples.
  assert.equal(g.audioExpandPercent.value,2);assert.equal(g.audioSpeechExpandPercent.value,1);
  assert.equal(g.audioAcceleratePercent.value,4);assert.equal(g.audioPreemptiveExpandPercent.value,0);
  assert.equal(g.audioExpandPercent.unit,'%');assert.match(g.audioExpandPercent.coverage,/legacy goog/);
  // Cumulative counters are session deltas from the first legacy observation, not absolute values.
  const first=rowsAt(1),last=rowsAt(4);
  assert.equal(g.videoNacksSent.value,Number(last[0].googNacksSent)-Number(first[0].googNacksSent));
  assert.equal(g.videoPlisSent.value,3);
  assert.equal(g.videoPacketsLost.value,9);assert.equal(g.audioPacketsLost.value,3);
  assert.equal(g.videoNacksSent.unit,'count');assert.match(g.videoNacksSent.coverage,/session delta/);
});
test('legacy counters stay unavailable when absent, and a counter reset is not a negative or invented value',async()=>{
  const clock=new FakeClock();let t=0;
  const peer={getStats(callback){
    const reset=t>=3;callback(legacyResponse([
      {mediaType:'video',googJitterBufferMs:'30',googNacksSent:reset?'1':String(50+t)},
      {mediaType:'audio',googJitterBufferMs:'60'}]));}};
  const sampler=new WebRtcDiagnosticsSampler({clock,getPeer:()=>peer,getStats:()=>report({
    video:oldEngineVideo({timestamp:++t*1000,framesDecoded:t*60}),audio:oldEngineAudio({timestamp:t*1000,totalSamplesReceived:t*48000})})});
  sampler.start();
  for(let i=0;i<5;i++)await clock.advance(1000);
  const g=sampler.stop().groups.LegacyDelay;
  assert.equal(g.audioExpandPercent.value,null);assert.equal(g.videoPlisSent.value,null);
  assert.equal(g.audioPacketsLost.value,null);assert.ok(g.videoNacksSent.value>=0);
});
test('modern stats never trigger the legacy API, and it is not retried after it fails',async()=>{
  let clock=new FakeClock();let t=0,legacyCalls=0;
  const peer={getStats(){legacyCalls++;}};
  let sampler=new WebRtcDiagnosticsSampler({clock,getPeer:()=>peer,getStats:()=>report({
    video:videoReport({timestamp:++t*1000,framesDecoded:t*60,totalDecodeTime:t*0.2,jitterBufferDelay:t*3,jitterBufferEmittedCount:t*60})})});
  sampler.start();for(let i=0;i<3;i++)await clock.advance(1000);
  assert.equal(legacyCalls,0);assert.equal(count(sampler.stop().groups,'LegacyDelay','videoJitterBufferMs'),null);
  clock=new FakeClock();t=0;legacyCalls=0;
  const broken={getStats(){legacyCalls++;throw new Error('removed');}};
  sampler=new WebRtcDiagnosticsSampler({clock,getPeer:()=>broken,getStats:()=>report({video:oldEngineVideo({timestamp:++t*1000,framesDecoded:t*60})})});
  sampler.start();for(let i=0;i<4;i++)await clock.advance(1000);
  const result=sampler.stop();
  assert.equal(legacyCalls,1);assert.equal(sampler.samples,4);
  assert.equal(count(result.groups,'LegacyDelay','videoJitterBufferMs'),null);
  assert.ok(result.notes.some(note=>/legacy/i.test(note)&&/unavailable/i.test(note)));
});
test('legacy stats that never answer cannot stall sampling, and OFF never reads them',async()=>{
  const clock=new FakeClock();let t=0,legacyCalls=0;
  const peer={getStats(){legacyCalls++;}};
  const sampler=new WebRtcDiagnosticsSampler({clock,getPeer:()=>peer,getStats:()=>report({video:oldEngineVideo({timestamp:++t*1000,framesDecoded:t*60})})});
  assert.equal(legacyCalls,0);
  sampler.start();
  const first=clock.advance(1000);await Promise.resolve();   // the tick now waits for the silent legacy callback
  await clock.advance(1000);await first;                       // its timeout fires and the sample completes
  for(let i=0;i<3;i++)await clock.advance(1000);
  assert.ok(sampler.samples>=4,'a silent legacy callback must not block the timer chain: '+sampler.samples);
  assert.equal(legacyCalls,1,'a silent legacy callback is not retried');
  sampler.stop();legacyCalls=0;await clock.advance(5000);assert.equal(legacyCalls,0);
});

// WASM saved reports show received FPS and the TV-wide CPU load and free memory (tizen.systeminfo).
test('received frame rate is its own session counter',async()=>{
  const clock=new FakeClock();let t=0;
  const sampler=new WebRtcDiagnosticsSampler({clock,video:video(),getStats:()=>report({
    video:videoReport({timestamp:++t*1000,framesDecoded:t*60,framesReceived:t*61,bytesReceived:t*125000})})});
  sampler.start();for(let i=0;i<5;i++)await clock.advance(1000);
  const g=sampler.stop().groups;
  assert.equal(count(g,'Video','receivedFps'),61);assert.equal(count(g,'Video','decodedFps'),60);
});
test('TV CPU load and free memory are read only while recording and stay unavailable without the API',async()=>{
  const clock=new FakeClock();let memory=0,cpu=0,calls=0;
  clock.tizen={systeminfo:{getAvailableMemory:()=>{calls++;return (2000-++memory*100)*1048576;},
    getPropertyValue:(name,ok)=>{calls++;ok({load:[0.1,0.5,0.3][cpu++%3]});}}};
  let t=0;
  const sampler=new WebRtcDiagnosticsSampler({clock,video:video(),getStats:()=>report({
    video:videoReport({timestamp:++t*1000,framesDecoded:t*60})})});
  assert.equal(calls,0,'nothing is read before recording');
  sampler.start();for(let i=0;i<10;i++)await clock.advance(1000);
  const g=sampler.stop().groups.Resources;
  assert.equal(g.freeFirstMb.value,1900);assert.ok(g.freeLastMb.value<1900);
  assert.equal(g.cpuMax.value,50);assert.ok(g.cpuMean.value>20&&g.cpuMean.value<40);
  assert.match(g.cpuMean.coverage,/TV-wide/);
  const bare=new FakeClock();let u=0;
  const none=new WebRtcDiagnosticsSampler({clock:bare,video:video(),getStats:()=>report({video:videoReport({timestamp:++u*1000,framesDecoded:u*60})})});
  none.start();for(let i=0;i<3;i++)await bare.advance(1000);
  const unavailable=none.stop().groups.Resources;
  assert.equal(unavailable.cpuMean.value,null);assert.equal(unavailable.freeFirstMb.value,null);
});

test('frame assembly, the audio buffer target and concealment events come from their own engine counters',async()=>{
  const clock=new FakeClock();let t=0;
  const sampler=new WebRtcDiagnosticsSampler({clock,getStats:()=>{
    t++;
    return report({
      video:videoReport({timestamp:t*1000,framesDecoded:t*60,framesDropped:t*3,totalAssemblyTime:t*0.06,framesAssembledFromMultiplePackets:t*30}),
      audio:audioReport({timestamp:t*1000,jitterBufferDelay:t*0.5,jitterBufferTargetDelay:t*0.6,jitterBufferEmittedCount:t*100,concealmentEvents:t*2})});}});
  sampler.start();
  for(let i=0;i<5;i++)await clock.advance(1000);
  const g=sampler.stop().groups;
  assert.equal(count(g,'Video','assemblyMsPerFrame'),2,'0.06 s over 30 assembled frames is 2 ms');
  assert.equal(Math.round(count(g,'Audio','targetMs')*100)/100,6,'0.6 s over 100 emitted samples is 6 ms');
  assert.equal(count(g,'Audio','concealmentEvents'),8,'four intervals of two events');
  assert.equal(count(g,'Video','engineDroppedFrames'),12);
});

test('counters the engine does not report stay unavailable instead of zero',async()=>{
  const clock=new FakeClock();let t=0;
  const sampler=new WebRtcDiagnosticsSampler({clock,getStats:()=>report({video:videoReport({timestamp:++t*1000,framesDecoded:t*60}),audio:audioReport({timestamp:t*1000})})});
  sampler.start();
  for(let i=0;i<4;i++)await clock.advance(1000);
  const g=sampler.stop().groups;
  assert.equal(count(g,'Video','assemblyMsPerFrame'),null);
  assert.equal(count(g,'Audio','targetMs'),null);
  assert.equal(count(g,'Audio','concealmentEvents'),null);
});

test('video target and minimum use valid emitted frame deltas only',async()=>{
  const clock=new FakeClock();let i=0;
  const sampler=new WebRtcDiagnosticsSampler({clock,video:video(),getStats:()=>{
    const n=[0,10,10,0][i++];
    return report({video:videoReport({timestamp:i*1000,jitterBufferDelay:n*.018,jitterBufferEmittedCount:n,
      jitterBufferTargetDelay:n*.024,jitterBufferMinimumDelay:n*.012})});
  }});
  sampler.start();
  for(let t=0;t<4;t++)await clock.advance(1000);
  const g=sampler.stop().groups;
  assert.equal(count(g,'Video','targetMs'),24);
  assert.equal(count(g,'Video','minimumMs'),12);
});

test('remote frame timing separates delivery from composition',()=>{
  let emit;
  const observer=new PresentationDiagnostics({requestVideoFrameCallback(fn){emit=fn;return 1;},cancelVideoFrameCallback(){}});
  observer.start();
  emit(0,{captureTime:10,receiveTime:42,presentationTime:60,presentedFrames:1});
  emit(0,{presentationTime:76,presentedFrames:2});
  observer.pause();
  assert.equal(observer.groups().deliveryMs.value,32);
  assert.equal(observer.groups().compositionMs.value,18);
});
