'use strict';
const assert=require('assert'),vm=require('vm'),loadIndexApp=require('./fixtures/index-app.cjs');
function make(mode) {
 const requests=[],writes=[];let tx;
 const db={transaction(){
  if(mode==='throw')throw Error('unavailable');
  tx={objectStore(){return {get(){const r={};requests.push(r);return r;},put(value,key){writes.push({key,value});return {};}};}};return tx;
 }};
 const c=loadIndexApp({console:{log(){},error(){},warn(){}},navigator:{},self:{indexedDB:{open(){const r={};requests.push(r);return r;}}},Set,Promise});
 c.fixtureDb=db;if(mode!=='open')vm.runInContext('db = fixtureDb',c);
 return {c,requests,writes,tx:()=>tx};
}
// Only an unversioned 50 ms default is migrated. An explicit 50 ms choice survives.
for(const [revision,jitter,expected] of [[null,null,'100'],[null,'50','100'],[2,'50','50'],[2,'80','80'],
 ['error','50','100'],[2,'error','100']]) {
 const values={audioJitterDefaultRevision:revision,audioJitterMs:jitter},writes=[],slider=[];
 const app=loadIndexApp({
  getData(key,cb){
   if(!Object.hasOwn(values,key))return;
   const value=values[key];
   cb(value==='error'?{status:'error'}:value===null?{status:'missing'}:{status:'ok',value});
  },
  storeData:(key,value)=>writes.push([key,value]),
  $:selector=>selector==='#jitterSlider'?[{MaterialSlider:{change:v=>slider.push(v)}}]:{html(){}}
 });
 app.loadUserDataCb();
 assert.deepStrictEqual(slider,[expected]);
 const updates=[];
 if(revision!=='error'&&jitter!=='error'){
  if(jitter!==expected)updates.push(['audioJitterMs',expected]);
  updates.push(['audioJitterDefaultRevision',2]);
 }
 assert.deepStrictEqual(writes,updates);
}
for(const mode of ['abort','invalid','missing']) {
 const f=make('ok'),key='framePacingExperimental',reads=[],writes=[];
 f.c.getPreferenceData(key,(_,result)=>reads.push(result));
 const request=f.requests[0];
 if(mode==='abort')f.tx().onabort({});
 else{request.result=mode==='invalid'?'{}':undefined;request.onsuccess();f.tx().oncomplete();}
 assert.strictEqual(reads[0].status,mode==='missing'?'missing':'error');
 if(mode!=='missing'){
  assert.strictEqual(reads[0].code,mode==='invalid'?'shape':'read');
  f.c.storeData(key,true,result=>writes.push(result));
  assert.strictEqual(writes[0].code,'read-pending');
  assert.strictEqual(f.writes.length,0);
  f.c.getPreferenceData(key,previous=>assert.strictEqual(previous[key],false));
  f.requests[1].result='false';f.requests[1].onsuccess();f.tx().oncomplete();
 }
 f.c.storeData(key,false,()=>{});
 assert.deepStrictEqual(f.writes,[{key,value:'false'}],'missing or successfully retried reads allow explicit changes');
}
for(const mode of ['throw','error','abort','parse','missing','ok','duplicate','open']) {
 const f=make(mode),results=[];
 assert.doesNotThrow(()=>f.c.getData('cert',r=>results.push(r)));
 if(mode==='open'){f.requests[0].onerror({});}
 else if(mode!=='throw') {
  const r=f.requests[0];
  if(mode==='error'||mode==='abort') f.tx()['on'+mode]({});
  else {r.result=mode==='missing'?undefined:mode==='parse'?'{':JSON.stringify({cert:'fixture'});r.onsuccess({});
   if(f.tx().oncomplete)f.tx().oncomplete({});
   if(mode==='duplicate'){r.onsuccess({});f.tx().onerror({});}}
 }
 assert.equal(results.length,1,mode+' completes once');
 assert.equal(results[0].status,mode==='missing'?'missing':['ok','duplicate'].includes(mode)?'ok':'error',mode);
}
{
 const f=make('ok'),r=[];f.c.storeData('cert',{cert:'fixture'},v=>r.push(v));
 assert.equal(r.length,0,'write is not confirmed before transaction commit');
 f.tx().onabort({});f.tx().oncomplete({});assert.equal(r.length,1);assert.equal(r[0].status,'error');
}
console.log('storage_recovery_test: open/transaction/abort/parse/missing/success and single completion OK');

(async()=>{
 for(const broken of ['cert','uniqueid','hosts','write',null]) {
  const calls=[],saved={cert:{cert:'fixture-cert',privateKey:'fixture-key'},uniqueid:'fixture-id',hosts:{}};
  const original={original:true};
  const c=loadIndexApp({Promise,hosts:original,console,Set,Object,clearTimeout(){},setTimeout(){return 1;},startupScanTimer:0,
   storageInitializationError(){calls.push('error');},uniqueid(){calls.push('uniqueid');return 'new-id';},
   getData(key,cb){cb(key===broken?{status:'error',code:'read'}:broken==='write'?{status:'missing'}:{status:'ok',value:saved[key]});},
   storeData(key,value,cb){calls.push('write:'+key);cb({status:broken==='write'?'error':'ok'});},
   sendMessage(kind,args){calls.push(kind);return Promise.resolve(kind==='makeCert'?saved.cert:undefined);},
   restoreUiAfterWasmLoad(){calls.push('ready');},startPollingHosts(){},ConsoleLibrary:{ready(){}},addHostToGrid(){},NvHTTP:function(){},snackbarLog(){},startSubnetScanner(){}
  });
  await c.loadHTTPCerts();
  if(broken){assert(calls.includes('error'));assert(!calls.includes('httpInit'));assert(!calls.includes('ready'));assert.strictEqual(c.hosts,original);
   if(broken!=='write'){assert(!calls.includes('uniqueid'));assert(!calls.includes('makeCert'));assert(!calls.some(x=>x.startsWith('write:')));}
   // A recovered read retries without generating identity or losing existing hosts.
   c.getData=(key,cb)=>cb({status:'ok',value:saved[key]});c.storeData=(key,value,cb)=>cb({status:'ok'});
   await c.loadHTTPCerts();assert(calls.includes('ready'));assert.equal(c.myUniqueid,'fixture-id');
  } else {assert(calls.includes('httpInit'));assert(!calls.includes('makeCert'));assert(!calls.includes('uniqueid'));}
 }
 console.log('storage_recovery_test: saved identity/hosts survive failed initialization, writes and retry OK');
})().catch(e=>{console.error(e);process.exitCode=1;});
