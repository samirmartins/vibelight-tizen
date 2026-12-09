// A paired PC that stopped answering at its saved address may have a new IP from the router. It is looked for on the
// local network (menus only, never during a stream) and the new address is kept only after the PC proves, with its
// pinned fingerprint, that it is the same PC: another PC never takes its place. One search at a time; a second request
// for the same PC joins it. After a search that did not find the PC (most likely it is off) the next one waits a minute.
// Ported from VibeLight WASM v4.0.8 (308d014) wasm/static/js/mdns-browser/main.js findMovedPc (GPL-3.0). Changes: ES
// module with the network search, the check of a candidate, the saving and the clock passed in; the candidates come from
// the gateway discovery and the proof is a connection with the pinned fingerprint and the saved token.
export const MOVED_RETRY_MS=60000;

function scope(){
  const listeners=[];
  return {active:true,onCancel(fn){listeners.push(fn);},cancel(){if(!this.active)return;this.active=false;for(const fn of listeners)try{fn();}catch(_){/* Cancelling is best effort. */}}};
}

// discover(onHost, scope) searches the network and resolves true once finished (false when it could not start);
// verify(host, entry) resolves true when that address answers as the saved PC (pinned fingerprint); save(entry, host) keeps it.
// blocked() is true while a stream runs, the app is hidden or another search is running.
export function createMovedPcSearch({discover,verify,save,now=()=>Date.now(),blocked=()=>false}){
  let current=null;const misses=new Map();
  const finish=(search,found)=>{
    if(current!==search)return;
    current=null;
    if(found)misses.delete(search.uid);else misses.set(search.uid,now());
    search.scope.cancel();
    if(found)for(const callback of search.callbacks)try{callback(search.entry);}catch(_){/* A listener must not stop the others. */}
  };
  return {
    busy:()=>current!==null,
    find(entry,onFound){
      if(!entry||typeof entry.fingerprint!=='string'||!/^[0-9a-f]{64}$/.test(entry.fingerprint)||typeof onFound!=='function')return false;
      if(current){
        if(current.uid!==entry.fingerprint)return false;
        current.callbacks.push(onFound);return true;
      }
      if(blocked())return false;
      const missed=misses.get(entry.fingerprint);
      if(missed!==undefined&&now()-missed<MOVED_RETRY_MS)return false;
      const known=new Set([entry.host+':'+entry.port]);
      const search={uid:entry.fingerprint,entry,callbacks:[onFound],scope:scope(),checks:Promise.resolve()};
      current=search;
      const live=()=>current===search&&search.scope.active;
      const check=host=>{
        if(!live()||!host||known.has(host.host+':'+host.port))return;
        search.checks=search.checks.then(async()=>{
          if(!live())return;
          let proved=false;try{proved=await verify(host,entry);}catch(_){proved=false;}
          if(!live()||!proved)return;
          save(entry,host);finish(search,true);
        });
      };
      let started;try{started=Promise.resolve(discover(check,search.scope));}catch(_){started=Promise.reject(new Error('discovery failed'));}
      started.then(ran=>{
        if(ran===false){if(current===search){current=null;search.scope.cancel();}return;}
        return search.checks.then(()=>finish(search,false));
      },()=>{if(current===search){current=null;search.scope.cancel();}});
      return true;
    },
    // A stream, a new search or hiding the app stops a running search without the one-minute wait.
    stop(){const search=current;if(!search)return;current=null;search.scope.cancel();}
  };
}
