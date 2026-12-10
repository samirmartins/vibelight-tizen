import test from 'node:test';
import assert from 'node:assert/strict';
import {DiagnosticsStore,DiagnosticsSession,MAX_DIAGNOSTICS,validDiagnostic,diagnosticId} from '../platform/webrtc/src/diagnostics-store.mjs';

function storage(){const data=new Map();return {data,getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,value)};}
function context(){return {version:'4.0.4',build:'local',variant:'Normal',appId:'7',title:'Alpha',durationMs:600000,
  settings:{width:1920,height:1080,fps:60,codec:'h264'}};}
function groups(offset=0){return {
  Transmission:{bitrate:{value:30+offset,unit:'Mbps',coverage:'recordedMs'}},
  Network:{rtt:{value:5+offset,unit:'ms',coverage:'recordedMs'}},
  FPS:{fpsPresented:{value:60,unit:'FPS',coverage:'recordedMs'}},
};}
function record(id='a'.repeat(32),offset=0){
  return {id,savedAt:1000+offset,context:{...context(),recordedMs:60000},groups:groups(offset)};
}
test('an inactive session never starts the sampler, never times anything and records nothing',()=>{
  const store=new DiagnosticsStore(storage());
  let starts=0,stops=0,timeouts=0;
  const sampler={start(){starts++;},stop(){stops++;return {groups:groups()};}};
  const clock={now:()=>1000,setTimeout(){timeouts++;return 1;},clearTimeout(){}};
  const session=new DiagnosticsSession({store,context:context(),sampler,clock});
  assert.equal(session.isActive(),false);
  assert.equal(session.finish(),null);
  assert.equal(starts,0);assert.equal(stops,0);assert.equal(timeouts,0);
  assert.equal(store.list().length,0);
});
test('activation samples only after the explicit request and finishes with context and duration',()=>{
  let starts=0,stops=0,time=1000;
  const sampler={start(){starts++;},stop(){stops++;return {groups:groups(),notes:['loss burst']};}};
  const store=new DiagnosticsStore(storage());
  const session=new DiagnosticsSession({store,context:context(),sampler,clock:{now:()=>time}});
  assert.equal(session.activate(),true);
  assert.equal(session.activate(),false,'activation is idempotent');
  time=61000;
  const result=session.finish();
  assert.equal(starts,1);assert.equal(stops,1);
  assert.equal(result.saved,true);
  assert.equal(result.record.context.recordedMs,60000);
  assert.equal(result.record.context.title,'Alpha');
  assert.equal(result.record.notes[0],'loss burst');
  assert.equal(store.list().length,1);
  assert.equal(session.finish(),null,'finish is idempotent');
  assert.equal(starts,1);
});
test('a new session starts OFF and its sampler is untouched',()=>{
  const store=new DiagnosticsStore(storage());let starts=0;
  const sampler={start(){starts++;},stop(){return {groups:groups()};}};
  new DiagnosticsSession({store,context:context(),sampler});
  new DiagnosticsSession({store,context:context(),sampler});
  assert.equal(starts,0);
});
test('the store keeps the newest ten summaries and rejects malformed records',()=>{
  const store=new DiagnosticsStore(storage());
  for(let index=0;index<12;index++)store.add(record(index.toString(16).padStart(32,'0'),index));
  assert.equal(store.list().length,MAX_DIAGNOSTICS);
  assert.equal(store.list()[0].savedAt,1011,'newest first');
  assert.equal(store.list().at(-1).savedAt,1002,'oldest two dropped');
  assert.throws(()=>store.add({...record(),id:'nope'}),/Invalid diagnostic/);
  assert.throws(()=>store.add({...record(),groups:{Bad:{field:{value:Infinity}}}}),/Invalid diagnostic/);
  assert.throws(()=>store.add({...record(),context:{...record().context,settings:{bad:()=>1}}}),/Invalid diagnostic/);
  assert.equal(validDiagnostic(record()),true);
});
test('individual deletion and storage failure keep the in-memory list explicit',()=>{
  const data=storage();const store=new DiagnosticsStore(data);
  store.add(record('a'.repeat(32),0));store.add(record('b'.repeat(32),1));
  assert.equal(store.remove('c'.repeat(32)),false);
  assert.equal(store.remove('a'.repeat(32)),true);
  assert.deepEqual(store.list().map(item=>item.id),['b'.repeat(32)]);
  assert.equal(store.remove('not-hex'),false);
  const failing=new DiagnosticsStore({getItem:()=>null,setItem(){throw new Error('quota');}});
  const result=failing.add(record());
  assert.equal(result.saved,false,'storage failure is reported');
  assert.equal(failing.list().length,1,'memory keeps the record for this session');
});
test('comparison reports deltas, unit mismatches, missing fields and context differences',()=>{
  const store=new DiagnosticsStore(storage());
  const first=record('a'.repeat(32),0);
  const second=record('b'.repeat(32),5);
  second.groups.Network.rtt.unit='s';
  delete second.groups.FPS.fpsPresented;
  second.context.version='other';
  store.add(first);store.add(second);
  const comparison=store.compare(first.id,second.id);
  assert.equal(comparison.fields.find(field=>field.field==='bitrate').delta,5);
  assert.equal(comparison.fields.find(field=>field.field==='rtt').status,'unit-mismatch');
  assert.equal(comparison.fields.find(field=>field.field==='fpsPresented').status,'missing');
  assert.ok(comparison.context.some(item=>item.field==='version'));
  assert.equal(store.compare(first.id,first.id),null);
  assert.equal(store.compare(first.id,'c'.repeat(32)),null);
});
test('comparison retains A/B values and refuses deltas across coverage or unavailable sources',()=>{
  const store=new DiagnosticsStore(storage()),a=record(),b=record('b'.repeat(32),5);
  b.groups.FPS.fpsPresented.coverage='different observation';
  a.groups.Network.rtt.value=null;b.context.settings.codec='hevc';
  store.add(a);store.add(b);const result=store.compare(a.id,b.id);
  const bitrate=result.fields.find(field=>field.field==='bitrate');
  assert.equal(bitrate.a,30);assert.equal(bitrate.b,35);assert.equal(bitrate.delta,5);
  assert.equal(result.fields.find(field=>field.field==='fpsPresented').status,'coverage-mismatch');
  assert.equal(result.fields.find(field=>field.field==='rtt').status,'unavailable');
  assert.ok(result.context.some(field=>field.field==='settings.codec'&&field.a==='h264'&&field.b==='hevc'));
});
test('ids are 32 lowercase hex characters and records survive a reload',()=>{
  const id=diagnosticId(globalThis.crypto);
  assert.match(id,/^[0-9a-f]{32}$/);
  const data=storage();const store=new DiagnosticsStore(data);
  store.add(record());
  const reloaded=new DiagnosticsStore(data);
  assert.equal(reloaded.list().length,1);
  assert.equal(reloaded.get('a'.repeat(32)).context.title,'Alpha');
});
test('fractional monotonic clocks are saved as integer milliseconds',()=>{
  let time=1000.25;
  const store=new DiagnosticsStore(storage());
  const sampler={start(){},stop(){return {groups:groups()};}};
  const session=new DiagnosticsSession({store,context:context(),sampler,clock:{now:()=>time},now:()=>time});
  session.activate();time=61234.75;
  const result=session.finish();
  assert.equal(result.saved,true);
  assert.equal(result.record.savedAt,61234);
  assert.equal(result.record.context.recordedMs,60234);
});

test('an optional facts line is accepted only as a short string',()=>{
  const base=record();
  assert.equal(validDiagnostic({...base,context:{...base.context,facts:'Chromium 120 · Tizen 9.0'}}),true);
  for(const facts of [42,{},[],null,'x'.repeat(513)])
    assert.equal(validDiagnostic({...base,context:{...base.context,facts}}),false,JSON.stringify(facts)?.slice(0,20));
});
