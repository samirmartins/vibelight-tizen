'use strict';
const assert=require('assert'),fixture=require('./fixtures/diagnostic-runtime.cjs');
let f=fixture();
// A legacy ON preference must not authorize statistics in a new session.
f.nodes.diagnosticsSwitch={checked:true};f.nodes.performanceStatsSwitch={checked:true};
f.d.start();f.d.connected();f.d.sample(f.sample(1));
assert.equal(f.generations.length+f.timers.size+f.frames.size,0,'new sessions must remain uninstrumented');
f.d.finish();assert.equal(f.storage.size,0,'a session never activated leaves no report');
f=fixture();f.d.start({game:'Artificial game',config:{pacing:true,bitrate:30}});f.d.connected();
f.advance(10000);assert(f.d.activate());assert.equal(f.frames.size,1);assert.equal(f.timers.size,1);
const gen=f.generations.at(-1); assert(gen>0);assert(f.d.isRecording());
assert(!f.d.activate(),'repeated activation does not duplicate observers');
f.frame(100,1);f.frame(116.667,2);f.frame(183.334,3);f.frame(250.001,7);
f.d.sample(f.sample(gen,{hostDeviation:2.2,cadDeviation:3.3}));f.advance(2000);f.d.sample(f.sample(gen,{ms:1000,rx:30,sub:30,rtt:9}));
const stale=[...f.frames.values()][0];f.video.drops+=2;f.c._mlAudioStats.underruns+=1;f.tick();
f.d.finish('Exit code 0');f.d.finish('duplicate');
assert.equal(f.timers.size+f.frames.size+f.listeners.size,0);
const records=f.c.DiagnosticHistory.create(f.c.localStorage).list().records;
assert.equal(records.length,1);const r=records[0];
assert(r.durationMs>r.recordedMs,'late activation has partial coverage');
assert.equal(r.rows.length,9);assert(r.details.length>4);
assert.equal(r.metrics.fpsReceived,50,'duration-weighted counts');
assert.equal(r.metrics.rtt,5,'duration-weighted RTT');
assert.equal(r.metrics.audioUnderruns,1);assert.equal(r.metrics.browserDrops,2);
assert(r.metrics.presentMax>66,'retain long presentation intervals');
assert.equal(r.metrics.coalesced,1,'callback coalescence is not a dropped frame');
assert.equal(r.config.pacing,true);assert.equal(r.game,'Artificial game');
assert.match(r.details.find(row=>row[0]==='Host cadence')[1],/window deviation mean 2.2 ms/);
assert.match(r.details.find(row=>row[0]==='Player cadence')[1],/window deviation mean 3.3 ms/);
assert.match(r.details.find(row=>row[0]==='Observations')[1],/native coverage 3s/);
const n=f.events.length;stale(500,{presentedFrames:10});f.d.sample(f.sample(gen));
assert.equal(f.events.length,n);assert.equal(f.frames.size,0);
f.d.start();f.d.connected();assert(!f.d.isRecording());f.d.finish();
assert.equal(f.c.DiagnosticHistory.create(f.c.localStorage).list().records.length,1,'new unarmed session preserves history');
f.d.start();f.d.connected();f.d.activate();const gen2=f.generations.at(-1);
assert(gen2!==gen);f.d.sample(f.sample(gen));f.advance(1000);f.d.finish();
const empty=f.c.DiagnosticHistory.create(f.c.localStorage).list().records[0];
assert.equal(empty.metrics.fpsReceived,null,'stale windows cannot populate next session');

// Audio may still be filling its buffer when recording starts. Only count
// faults after activation, including those before the first periodic sample.
for (const backend of ['AudioWorklet','ScriptProcessor']) {
  const early=fixture(), audio=early.c._mlAudioStats;
  Object.assign(audio,{backend,started:false,underruns:3,overruns:4});
  early.d.start();early.d.connected();early.d.activate();
  assert.strictEqual(early.d.current().audioQueue,null,'no playback depth during prefill');
  audio.underruns+=2;audio.overruns++;audio.started=true;early.tick();
  assert.strictEqual(early.d.current().audioUnderruns,2,'first two dropouts after activation');
  assert.strictEqual(early.d.current().audioOverruns,1,'first overflow after activation');
  early.tick();
  early.d.finish();
  const saved=early.c.DiagnosticHistory.create(early.c.localStorage).list().records[0];
  assert.strictEqual(saved.metrics.audioUnderruns,2,'subsequent samples cannot double count');
  assert.strictEqual(saved.metrics.audioOverruns,1);
}

// The scheduler creates a fresh snapshot when the stream is configured.
const late=fixture();
late.c._mlAudioStats.started=false;
late.d.start();late.d.connected();late.d.activate();
late.c._mlAudioStats={backend:'ScriptProcessor',started:true,depthMs:18,targetMs:30,underruns:2,overruns:0};
late.tick();
assert.strictEqual(late.d.current().audioUnderruns,2,'new counters start at zero during recording');
late.c._mlAudioStats.underruns++;
late.c._mlAudioStats.started=false;
late.d.finish();
assert.strictEqual(late.c.DiagnosticHistory.create(late.c.localStorage).list().records[0].metrics.audioUnderruns,3,
  'finish includes the final dropout even while rebuffering');

const brief=fixture();
delete brief.c._mlAudioStats;
brief.d.start();brief.d.connected();brief.d.activate();brief.advance(900);
brief.c._mlAudioStats={backend:'AudioWorklet',started:false,depthMs:0,targetMs:25,underruns:1,overruns:0};
brief.d.finish();
const shortReport=brief.c.DiagnosticHistory.create(brief.c.localStorage).list().records[0];
assert.strictEqual(shortReport.metrics.audioUnderruns,1,'a dropout can precede the first tick');
assert.strictEqual(shortReport.metrics.audioQueue,null,'no queue measurement while waiting for playback');

const denied=fixture();denied.d.start();denied.d.connected();denied.d.activate();denied.advance(1000);
Object.defineProperty(denied.c,'localStorage',{get(){throw Error('disabled storage');},configurable:true});
assert.doesNotThrow(()=>denied.d.finish('Exit code 0'),'storage access failure cannot interrupt stream teardown');
assert.equal(denied.timers.size+denied.frames.size+denied.listeners.size,0);
assert(denied.events.some(e=>String(e).startsWith('Could not save diagnosis')));
console.log('diagnostic_session_test: explicit activation, late coverage, shared observers, aggregates and generations PASS');
