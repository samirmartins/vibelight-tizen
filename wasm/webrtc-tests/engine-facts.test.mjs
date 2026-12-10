// Diagnosis fields of release 0.1.2 (F1–F3): which decoder the TV browser used, the screen and page size, and the
// negotiated SRTP/DTLS ciphers. They answer, in any future record, whether decoding is in hardware and whether a stream
// above 1080p is shown at 1080p. Values come from getStats and the page; nothing is sent anywhere.
import test from 'node:test';
import assert from 'node:assert/strict';
import {WebRtcDiagnosticsSampler,engineFactsText} from '../platform/webrtc/src/diagnostics-sampler.mjs';
import {reportFromRecord} from '../platform/webrtc/src/diagnostic-report.mjs';
import {validDiagnostic} from '../platform/webrtc/src/diagnostics-store.mjs';

class Clock{
  constructor(){this.time=0;this.tasks=new Map();this.id=0;this.performance={now:()=>this.time};
    this.screen={width:1920,height:1080};this.innerWidth=1920;this.innerHeight=1080;this.devicePixelRatio=1;}
  now(){return this.time;}
  setTimeout(fn,ms){const id=++this.id;this.tasks.set(id,{fn,at:this.time+ms});return id;}
  clearTimeout(id){this.tasks.delete(id);}
  async advance(ms){this.time+=ms;for(const [id,task] of [...this.tasks])if(task.at<=this.time){this.tasks.delete(id);await task.fn();}}
}
const stats=t=>new Map([
  ['vid',{id:'vid',type:'inbound-rtp',kind:'video',timestamp:t*1000,framesDecoded:t*60,totalDecodeTime:t*0.3,bytesReceived:t*1e6,
    codecId:'c1',decoderImplementation:'ExternalDecoder',powerEfficientDecoder:true}],
  ['c1',{id:'c1',type:'codec',mimeType:'video/H264'}],
  ['tr',{id:'tr',type:'transport',selectedCandidatePairId:'pair',srtpCipher:'AEAD_AES_256_GCM',dtlsCipher:'TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256'}],
  ['pair',{id:'pair',type:'candidate-pair',nominated:true,state:'succeeded',currentRoundTripTime:0.002}],
]);

test('the sampler records decoder, codec, screen, page and ciphers in one short line',async()=>{
  const clock=new Clock();let t=0;
  const sampler=new WebRtcDiagnosticsSampler({clock,getStats:()=>stats(++t)});
  sampler.start();for(let i=0;i<3;i++)await clock.advance(1000);
  assert.equal(sampler.engineFacts(),
    'decoder ExternalDecoder · power efficient yes · codec H264 · screen 1920×1080 · page 1920×1080 · pixel ratio 1 · '+
    'SRTP AEAD_AES_256_GCM · DTLS TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256');
  sampler.stop();
});

test('unknown parts are left out, odd characters are dropped and the line stays within 512 characters',()=>{
  assert.equal(engineFactsText({}),null,'nothing known gives no line');
  assert.equal(engineFactsText({decoder:'libvpx',powerEfficient:false}),'decoder libvpx · power efficient no');
  assert.equal(engineFactsText({decoder:'<b>x</b>\n'}),'decoder bx/b');
  assert.equal(engineFactsText({screenWidth:3840,screenHeight:2160,pixelRatio:2}),'screen 3840×2160 · pixel ratio 2');
  assert.ok(engineFactsText({decoder:'x'.repeat(2000),srtp:'y'.repeat(2000)}).length<=512);
});

const f=(value,unit='x',coverage='session')=>({value,unit,coverage});
const record={id:'0123456789abcdef0123456789abcdef',savedAt:1763581377000,
  context:{version:'0.1.2',build:'ade8212d6202',variant:'GameMode',appId:'1',title:'Game',durationMs:60000,recordedMs:60000,
    settings:{width:2560,height:1440,fps:60,codec:'h264',hdr:false,audioChannels:2,bitrateKbps:40000,rumble:true},
    engine:'decoder ExternalDecoder · power efficient yes · codec H264 · screen 1920×1080 · page 1920×1080 · pixel ratio 1'},
  groups:{Video:{decodedFps:f(59.8),decodeMsPerFrame:f(4.236,'ms')},Coverage:{durationMs:f(60000,'ms')}}};

test('the diagnosis shows the decoder line with the decode time per frame in its technical details',()=>{
  const details=reportFromRecord(record,{tv:'TV',tizen:'9.0'}).details;
  const row=details.find(item=>item[0]==='Decoder and screen');
  assert.deepEqual(row,['Decoder and screen','decoder ExternalDecoder · power efficient yes · codec H264 · screen 1920×1080 · '+
    'page 1920×1080 · pixel ratio 1 · decode 4.24 ms/frame']);
  const older={...record,context:{...record.context,engine:undefined},groups:{Coverage:{durationMs:f(60000,'ms')}}};
  assert.equal(reportFromRecord(older,{tv:'TV',tizen:'9.0'}).details.some(item=>item[0]==='Decoder and screen'),false,
    'a record without these fields has no such row');
});

test('a saved record may carry the line, within 512 characters',()=>{
  const groups={Video:{decodedFps:f(59.8,'fps')}};
  const base={id:'0123456789abcdef0123456789abcdef',savedAt:1,groups,
    context:{version:'0.1.2',build:'abc1234',variant:'GameMode',title:'G',appId:'1',durationMs:1,recordedMs:1,
      settings:{width:1920,height:1080,fps:60,codec:'h264',bitrateKbps:30000,audioChannels:2,hdr:false}}};
  assert.equal(validDiagnostic(base),true);
  assert.equal(validDiagnostic({...base,context:{...base.context,engine:'decoder x'}}),true);
  assert.equal(validDiagnostic({...base,context:{...base.context,engine:'x'.repeat(513)}}),false);
  assert.equal(validDiagnostic({...base,context:{...base.context,engine:7}}),false);
});

test('the decoder line also shows the decoded video size, which tells what the TV decodes (not what the panel shows)',()=>{
  const groups={...record.groups,Video:{...record.groups.Video,width:f(3840,'px'),height:f(2160,'px')}};
  const row=reportFromRecord({...record,groups},{tv:'TV',tizen:'9.0'}).details.find(item=>item[0]==='Decoder and screen');
  assert.deepEqual(row,['Decoder and screen','decoded video 3840×2160 · decoder ExternalDecoder · power efficient yes · codec H264 · '+
    'screen 1920×1080 · page 1920×1080 · pixel ratio 1 · decode 4.24 ms/frame']);
  const onlySize={...record,context:{...record.context,engine:undefined},groups:{Video:{width:f(2560,'px'),height:f(1440,'px')}}};
  assert.deepEqual(reportFromRecord(onlySize,{tv:'TV',tizen:'9.0'}).details.find(item=>item[0]==='Decoder and screen'),
    ['Decoder and screen','decoded video 2560×1440']);
});
