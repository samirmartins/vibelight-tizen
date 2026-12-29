// What the TV and the gateway learned about the media path, written into the diagnosis record so a single
// session explains which playout mechanism really acted.
import test from 'node:test';
import assert from 'node:assert/strict';
import {engineSummary,playoutExtensionNegotiated,validMediaFacts,describeMediaFacts} from '../platform/webrtc/src/media-facts.mjs';

const tizenAgent='Mozilla/5.0 (SMART-TV; LINUX; Tizen 9.0) AppleWebKit/537.36 (KHTML, like Gecko) 120.0.6099.5/9.0 TV Safari/537.36';
const chromeAgent='Mozilla/5.0 (X11; Linux aarch64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.8123.100 Safari/537.36';

test('the engine and the Tizen version are read from the user agent, and an unknown engine says so',()=>{
  assert.deepEqual(engineSummary(chromeAgent),{engine:'Chromium 156',tizen:null});
  assert.deepEqual(engineSummary('Mozilla/5.0 (SMART-TV; Tizen 5.5) Chrome/69.0.3497.106 TV Safari/537.36'),{engine:'Chromium 69',tizen:'5.5'});
  assert.equal(engineSummary(tizenAgent).tizen,'9.0');
  assert.equal(engineSummary(tizenAgent).engine,'Chromium 120','Samsung TV agents carry the engine as a bare version before the Tizen build');
  for(const agent of [undefined,null,'',42,'something else'])assert.deepEqual(engineSummary(agent),{engine:'engine unknown',tizen:null});
});

test('the playout-delay extension is found in the video section of an answer only',()=>{
  const uri='http://www.webrtc.org/experiments/rtp-hdrext/playout-delay';
  const answer=(audio,video)=>`v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n${audio}m=video 9 UDP/TLS/RTP/SAVPF 96\r\n${video}`;
  assert.equal(playoutExtensionNegotiated(answer('',`a=extmap:6 ${uri}\r\n`)),true);
  assert.equal(playoutExtensionNegotiated(answer(`a=extmap:6 ${uri}\r\n`,'')),false,'an audio-only mapping is not the video one');
  assert.equal(playoutExtensionNegotiated(answer('','a=rtpmap:96 H264/90000\r\n')),false);
  for(const text of [undefined,null,'',7])assert.equal(playoutExtensionNegotiated(text),false);
});

test('gateway facts are accepted only in the exact shape the gateway sends',()=>{
  assert.equal(validMediaFacts({version:1,type:'media-facts',playoutDelayNegotiated:true,networkPriority:'marked'}),true);
  assert.equal(validMediaFacts({version:1,type:'media-facts',playoutDelayNegotiated:false,networkPriority:'not-applied'}),true);
  for(const bad of [null,{},{type:'media-facts'},{version:1,type:'media-facts',playoutDelayNegotiated:'yes',networkPriority:'marked'},
    {version:1,type:'media-facts',playoutDelayNegotiated:true,networkPriority:'maybe'},{version:2,type:'media-facts',playoutDelayNegotiated:true,networkPriority:'marked'},
    {version:1,type:'media-facts',playoutDelayNegotiated:true,networkPriority:'marked',extra:1}])
    assert.equal(validMediaFacts(bad),false,JSON.stringify(bad));
});

test('the record line names each mechanism and says unknown where nothing was reported',()=>{
  const text=describeMediaFacts({userAgent:tizenAgent,hints:{video:true,audio:false},extension:true,
    gateway:{version:1,type:'media-facts',playoutDelayNegotiated:true,networkPriority:'marked'}});
  assert.equal(text,'Chromium 120 · Tizen 9.0 · playout hint video yes, audio no · extension negotiated yes · host negotiated yes · network priority marked');
  const none=describeMediaFacts({userAgent:'',hints:null,extension:false,gateway:null});
  assert.equal(none,'engine unknown · playout hint video unknown, audio unknown · extension negotiated no · host negotiated unknown · network priority unknown');
  assert.ok(describeMediaFacts({userAgent:tizenAgent,hints:{video:true,audio:true},extension:true,gateway:null}).length<=512);
});
