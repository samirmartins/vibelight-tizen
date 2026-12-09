import {maxArtworkBytes} from './artwork-transfer.mjs';
export function artworkBlob(message){
  if(message.available!==true)return null;
  if(!['image/png','image/jpeg','image/webp'].includes(message.mimeType)||typeof message.data!=='string'||
      message.data.length>4*Math.ceil(maxArtworkBytes/3))throw new Error('Invalid cover');
  const parts=[];let bytes=0;
  for(let at=0;at<message.data.length;at+=65536){
    const text=atob(message.data.slice(at,at+65536)),part=new Uint8Array(text.length);
    for(let i=0;i<text.length;i++)part[i]=text.charCodeAt(i);
    parts.push(part);bytes+=part.length;
  }
  if(!bytes||bytes>maxArtworkBytes)throw new Error('Invalid cover size');
  return new Blob(parts,{type:message.mimeType});
}
// Compressed blobs only. No decoded image nodes, resizing or recompression.
export class CoverCache {
  constructor(indexedDB=globalThis.indexedDB,clock=globalThis){
    this.indexedDB=indexedDB;this.clock=clock;this.memory=new Map();this.bytes=0;
    this.opening=null;this.db=null;this.failed=false;this.closed=false;this.queue=Promise.resolve();
  }
  remember(key,blob){
    const old=this.memory.get(key);if(old){this.bytes-=old.size;this.memory.delete(key);}
    if(blob.size>4*1024*1024)return;
    while(this.memory.size&&(this.memory.size>=64||this.bytes+blob.size>4*1024*1024)){
      const first=this.memory.keys().next().value;this.bytes-=this.memory.get(first).size;this.memory.delete(first);
    }
    this.memory.set(key,blob);this.bytes+=blob.size;
  }
  open(){
    if(this.failed||this.closed||!this.indexedDB)return Promise.resolve(null);
    if(this.opening)return this.opening;
    this.opening=new Promise(resolve=>{
      let done=false;
      const finish=db=>{if(done){db?.close();return;}done=true;this.clock.clearTimeout(timer);
        if(!db)this.failed=true;else this.db=db;resolve(db);};
      const timer=this.clock.setTimeout(()=>finish(null),1500);
      try{
        const request=this.indexedDB.open('vibelight.webrtc.covers',1);
        request.onupgradeneeded=()=>request.result.createObjectStore('covers',{keyPath:'key'});
        request.onerror=request.onblocked=()=>finish(null);
        request.onsuccess=()=>{const db=request.result;db.onversionchange=()=>db.close();finish(this.closed?null:db);if(this.closed)db.close();};
      }catch(_){finish(null);}
    });return this.opening;
  }
  transaction(action){
    const operation=this.queue.then(async()=>{
      const db=await this.open();if(!db||this.closed)return null;
      return new Promise(resolve=>{
        let done=false,result=null,tx;
        const finish=value=>{if(done)return;done=true;this.clock.clearTimeout(timer);resolve(value);};
        const timer=this.clock.setTimeout(()=>{try{tx?.abort();}catch(_){}finish(null);},1500);
        try{tx=db.transaction('covers','readwrite');tx.oncomplete=()=>finish(result);tx.onabort=tx.onerror=()=>finish(null);
          action(tx.objectStore('covers'),value=>{result=value;});}catch(_){finish(null);}
      });
    });this.queue=operation.catch(()=>null);return this.queue;
  }
  async get(key){
    if(this.closed)return null;
    const cached=this.memory.get(key);if(cached){this.memory.delete(key);this.memory.set(key,cached);return cached;}
    const blob=await this.transaction((store,result)=>{
      const request=store.get(key);request.onsuccess=()=>{
        const entry=request.result;if(!(entry?.blob instanceof Blob)||entry.blob.size>maxArtworkBytes)return;
        store.put({...entry,used:Date.now()});result(entry.blob);
      };
    });if(blob&&!this.closed)this.remember(key,blob);return this.closed?null:blob;
  }
  async put(key,blob){
    if(this.closed||!(blob instanceof Blob)||blob.size>maxArtworkBytes)return;
    this.remember(key,blob);
    await this.transaction((store)=>{
      const request=store.getAll();request.onsuccess=()=>{
        const entries=request.result.filter(entry=>entry.key!==key&&entry.blob instanceof Blob).sort((a,b)=>a.used-b.used);
        let bytes=entries.reduce((sum,entry)=>sum+entry.blob.size,0);
        while(entries.length&&(entries.length>=64||bytes+blob.size>16*1024*1024)){
          const entry=entries.shift();bytes-=entry.blob.size;store.delete(entry.key);
        }
        store.put({key,blob,used:Date.now()});
      };
    });
  }
  async invalidate(prefix){
    for(const [key,blob] of this.memory)if(key.startsWith(prefix)){this.memory.delete(key);this.bytes-=blob.size;}
    await this.transaction(store=>{const request=store.getAllKeys();request.onsuccess=()=>{
      for(const key of request.result)if(key.startsWith(prefix))store.delete(key);
    };});
  }
  close(){this.closed=true;this.db?.close();this.memory.clear();this.bytes=0;}
}
