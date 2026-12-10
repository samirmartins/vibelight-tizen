// A paired PC that stopped answering may have a new IP from the router (WASM 4.0.8, ca5584a). It is looked for on the
// local network, and the new address is kept only after the PC proves with its pinned fingerprint that it is the same
// PC; one search at a time, never during a stream, and a search that did not find the PC waits a minute.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createMovedPcSearch,MOVED_RETRY_MS} from '../platform/webrtc/src/moved-pc.mjs';

const FP='a'.repeat(64);
const entry={host:'192.168.0.5',port:8000,fingerprint:FP,token:'t'.repeat(64),deviceId:'c'.repeat(32)};
const flush=async()=>{for(let i=0;i<20;i++)await Promise.resolve();};

function world({answers=[{host:'192.168.0.7',port:8000,name:'PC'}],proves=host=>host==='192.168.0.7',blocked=false}={}){
  const log={verified:[],saved:[],discoveries:0,cancelled:0};let now=1000,finish=null;
  const state={blocked,now:()=>now};
  const search=createMovedPcSearch({
    discover:(onHost,scope)=>{log.discoveries++;scope.onCancel(()=>{log.cancelled++;});
      return new Promise(resolve=>{finish=()=>resolve(true);for(const host of answers)onHost(host);});},
    verify:async host=>{log.verified.push(host.host+':'+host.port);return proves(host.host);},
    save:(old,host)=>log.saved.push([old.fingerprint,host.host,host.port]),
    now:()=>now,blocked:()=>state.blocked});
  return {search,log,state,advance:ms=>{now+=ms;},finish:()=>finish()};
}

test('a PC found at a new address that proves its fingerprint gets that address, and everyone waiting is told',async()=>{
  const w=world(),told=[];
  assert.equal(w.search.find(entry,()=>told.push('a')),true);
  assert.equal(w.search.find(entry,()=>told.push('b')),true,'a second request for the same PC joins the search');
  await flush();w.finish();await flush();
  assert.deepEqual(w.log.verified,['192.168.0.7:8000']);
  assert.deepEqual(w.log.saved,[[FP,'192.168.0.7',8000]]);
  assert.deepEqual(told,['a','b']);
  assert.equal(w.search.busy(),false);
});

test('another PC never takes its place, and the saved addresses are not asked again',async()=>{
  const w=world({answers:[{host:'192.168.0.5',port:8000,name:'old'},{host:'192.168.0.9',port:8000,name:'other'}],proves:()=>false}),told=[];
  w.search.find(entry,()=>told.push('x'));await flush();w.finish();await flush();
  assert.deepEqual(w.log.verified,['192.168.0.9:8000'],'the saved address is skipped');
  assert.deepEqual(w.log.saved,[]);assert.deepEqual(told,[]);
});

test('one search at a time, for the same PC only',async()=>{
  const w=world();
  assert.equal(w.search.find(entry,()=>{}),true);
  assert.equal(w.search.find({...entry,fingerprint:'b'.repeat(64)},()=>{}),false,'another PC waits');
  await flush();w.finish();await flush();
  assert.equal(w.search.find({...entry,fingerprint:'b'.repeat(64)},()=>{}),true,'and may search once the first ended');
});

test('a search that did not find the PC is not repeated for a minute; a found PC clears the wait',async()=>{
  const w=world({proves:()=>false});
  w.search.find(entry,()=>{});await flush();w.finish();await flush();
  assert.equal(w.search.find(entry,()=>{}),false,'right after a miss');
  w.advance(MOVED_RETRY_MS-1);assert.equal(w.search.find(entry,()=>{}),false,'still within the minute');
  w.advance(1);assert.equal(w.search.find(entry,()=>{}),true,'after the minute');
  assert.equal(MOVED_RETRY_MS,60000);
});

test('never while blocked (a stream, a hidden app, another search) and a stop ends the search without a wait',async()=>{
  const w=world({blocked:true});
  assert.equal(w.search.find(entry,()=>{}),false);assert.equal(w.log.discoveries,0);
  w.state.blocked=false;assert.equal(w.search.find(entry,()=>{}),true);
  w.search.stop();assert.equal(w.log.cancelled,1);assert.equal(w.search.busy(),false);
  await flush();w.finish();await flush();
  assert.deepEqual(w.log.saved,[],'a stopped search keeps nothing');
  assert.equal(w.search.find(entry,()=>{}),true,'a stopped search is not a miss');
  for(const bad of [null,{},{...entry,fingerprint:'x'}])assert.equal(createMovedPcSearch({discover:()=>{},verify:()=>{},save(){}}).find(bad,()=>{}),false);
  assert.equal(createMovedPcSearch({discover:()=>{},verify:()=>{},save(){}}).find(entry,'x'),false);
});

test('a discovery that cannot start gives no search',async()=>{
  const search=createMovedPcSearch({discover:()=>Promise.resolve(false),verify:async()=>true,save(){}});
  assert.equal(search.find(entry,()=>{}),true);await flush();
  assert.equal(search.busy(),false,'nothing left running');
});
