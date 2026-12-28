import test from 'node:test';
import assert from 'node:assert/strict';
import {WasmHistoryStore,migrateWebRtcRecords} from '../platform/webrtc/src/diagnostic-history-store.mjs';
import {DiagnosticHistory} from './helpers/common-diagnostics.mjs';

const OLD_KEY='vibelight.webrtc.diagnostics.v1';
const storage=()=>{const map=new Map();return {getItem:k=>map.has(k)?map.get(k):null,setItem:(k,v)=>map.set(k,String(v)),removeItem:k=>map.delete(k),map};};
const f=(value,unit='x')=>({value,unit,coverage:'session'});
const old=(n,savedAt)=>({id:String(n).padStart(32,'0'),savedAt,context:{version:'0.1.0',build:'abcdef123456',variant:'Normal',appId:'1',title:'Spider-Man 2',
  durationMs:64000,recordedMs:60000,settings:{width:1920,height:1080,fps:60,codec:'h264',bitrateKbps:30000,audioChannels:2}},
  groups:{Video:{decodedFps:f(60,'fps'),presentedFps:f(55,'fps')},Network:{},Coverage:{durationMs:f(60000,'ms')}}});

test('a finished session is saved as a WASM history record',()=>{
  const data=storage(),store=new WasmHistoryStore({storage:data,history:DiagnosticHistory,tv:'Neo QLED',tizen:'9.0'});
  const result=store.add(old(1,2000));
  assert.equal(result.saved,true);assert.equal(result.record.version,2);
  const list=DiagnosticHistory.create(data).list();
  assert.equal(list.ok,true);assert.equal(list.records.length,1);
  assert.equal(list.records[0].rows[1][0],'FPS');assert.equal(list.records[0].device,'Neo QLED · Tizen 9.0 · build abcdef123456');
  assert.equal(data.getItem(OLD_KEY),null,'the former WebRTC format is not written any more');
});
test('a failed write is reported and keeps the previous history',()=>{
  const data=storage(),store=new WasmHistoryStore({storage:data,history:DiagnosticHistory});store.add(old(1,2000));
  const before=data.getItem(DiagnosticHistory.key);
  data.setItem=()=>{throw new Error('quota');};
  assert.equal(store.add(old(2,3000)).saved,false);
  assert.equal(data.getItem(DiagnosticHistory.key),before);
});
test('records saved in the former WebRTC format become legacy entries, once, in date order',()=>{
  const data=storage();
  data.setItem(OLD_KEY,JSON.stringify({version:1,records:[old(2,5000),old(1,1000)]}));
  assert.equal(migrateWebRtcRecords(data,DiagnosticHistory),true);
  const list=DiagnosticHistory.create(data).list().records;
  assert.deepEqual(list.map(r=>r.legacy),[true,true]);
  assert.deepEqual(list.map(r=>r.createdAt),[5000,1000]);
  assert.equal(list[0].legacyConfig,'1920×1080 H264 60fps');
  assert.equal(data.getItem(OLD_KEY),null,'the old key is removed after a successful import');
  assert.equal(migrateWebRtcRecords(data,DiagnosticHistory),false,'nothing left to import');
  assert.equal(DiagnosticHistory.create(data).list().records.length,2);
});
test('new sessions are listed before imported older records and the limit stays ten',()=>{
  const data=storage();
  data.setItem(OLD_KEY,JSON.stringify({version:1,records:[old(1,1000)]}));
  const store=new WasmHistoryStore({storage:data,history:DiagnosticHistory});
  store.add(old(2,9000));
  const list=DiagnosticHistory.create(data).list().records;
  assert.deepEqual(list.map(r=>r.createdAt),[9000,1000]);
  for(let i=3;i<15;i++)store.add(old(i,10000+i));
  assert.equal(DiagnosticHistory.create(data).list().records.length,10);
});
test('an unreadable former record leaves the old key untouched',()=>{
  const data=storage();data.setItem(OLD_KEY,'{bad');
  assert.equal(migrateWebRtcRecords(data,DiagnosticHistory),false);assert.equal(data.getItem(OLD_KEY),'{bad');
});

test('duplicate legacy identifiers cannot corrupt the canonical history',()=>{
  const data=storage();data.setItem(OLD_KEY,JSON.stringify({version:1,records:[old(1,5000),old(1,1000)]}));
  assert.equal(migrateWebRtcRecords(data,DiagnosticHistory),true);
  const list=DiagnosticHistory.create(data).list();
  assert.equal(list.ok,true);assert.equal(list.records.length,1);assert.equal(list.records[0].createdAt,5000);
});
