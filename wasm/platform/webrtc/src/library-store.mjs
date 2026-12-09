import {isHex} from './trust-store.mjs';
const key='vibelight.webrtc.library.v1',focusKey=key+'.focus';
export function cleanApps(value){
  if(!Array.isArray(value)||value.length>4096)throw new Error('Invalid or oversized library');
  const seen=new Set();
  return value.map(app=>{
    if(!app||typeof app.id!=='string'||!app.id.length||app.id.length>256||seen.has(app.id)||
        typeof app.title!=='string'||app.title.length>1024)throw new Error('Invalid library entry');
    seen.add(app.id);return {id:app.id,title:app.title,running:app.running===true,artworkAvailable:app.artworkAvailable===true};
  });
}
// Adapted from the default's compact focus and per-host favorites/recent policies.
export class LibraryStore {
  constructor(storage){
    this.storage=storage;this.records=new Map();this.preferred='';
    try{
      const raw=storage.getItem(key);if(raw?.length>2097152)throw new Error('Oversized library cache');
      const root=JSON.parse(raw);
      if(root?.version===1&&Array.isArray(root.records)&&root.records.length<=16){
        for(const item of root.records){
          if(!isHex(item.fingerprint,64)||typeof item.sourceId!=='string'||item.sourceId.length>256)continue;
          const apps=cleanApps(item.apps),ids=new Set(apps.map(app=>app.id));
          this.records.set(this.key(item.fingerprint,item.sourceId),{fingerprint:item.fingerprint,sourceId:item.sourceId,
            apps,favorites:(Array.isArray(item.favorites)?item.favorites:[]).filter(id=>ids.has(id)),
            recent:(Array.isArray(item.recent)?item.recent:[]).filter(id=>ids.has(id)).slice(0,20),
            focus:ids.has(item.focus)?item.focus:null});
        }
        if(isHex(root.preferred,64))this.preferred=root.preferred;
      }
      const focus=JSON.parse(storage.getItem(focusKey));
      const record=Array.isArray(focus)?this.records.get(focus[0]):null;
      if(record&&record.apps.some(app=>app.id===focus[1]))record.focus=focus[1];
    }catch(_){/* Cache failure never replaces trusted credentials or prevents manual Play. */}
  }
  key(fingerprint,sourceId){return JSON.stringify([fingerprint,sourceId]);}
  latest(fingerprint){return [...this.records.values()].reverse().find(record=>record.fingerprint===fingerprint)??null;}
  update(fingerprint,sourceId,apps){
    if(!isHex(fingerprint,64)||typeof sourceId!=='string'||!sourceId.length||sourceId.length>256)throw new Error('Invalid library identity');
    const items=cleanApps(apps),key=this.key(fingerprint,sourceId),ids=new Set(items.map(app=>app.id));
    const old=this.records.get(key);
    const record={fingerprint,sourceId,apps:items,favorites:(old?.favorites??[]).filter(id=>ids.has(id)),
      recent:(old?.recent??[]).filter(id=>ids.has(id)),focus:ids.has(old?.focus)?old.focus:items[0]?.id??null};
    this.records.delete(key);this.records.set(key,record);
    while(this.records.size>16)this.records.delete(this.records.keys().next().value);
    this.preferred=fingerprint;this.save();return record;
  }
  save(){
    try{this.storage.setItem(key,JSON.stringify({version:1,preferred:this.preferred,records:[...this.records.values()]}));
      this.storage.removeItem(focusKey);return true;}catch(_){return false;}
  }
  select(record,id){
    if(!record.apps.some(app=>app.id===id))return;
    record.focus=id;
    try{this.storage.setItem(focusKey,JSON.stringify([this.key(record.fingerprint,record.sourceId),id]));}catch(_){/* Memory focus still works. */}
  }
  favorite(record,id){
    if(!record.apps.some(app=>app.id===id))return false;
    record.favorites=record.favorites.includes(id)?record.favorites.filter(value=>value!==id):[...record.favorites,id];
    return this.save();
  }
  played(record,id){record.recent=[id,...record.recent.filter(value=>value!==id)].slice(0,20);this.save();}
  list(record,filter='all',descending=false){
    if(!record)return [];
    return record.apps.filter(app=>filter==='all'||(filter==='favorites'?record.favorites:record.recent).includes(app.id))
      .sort((a,b)=>{
        if(filter==='recent')return record.recent.indexOf(a.id)-record.recent.indexOf(b.id);
        // The running game first, then the favorites, then by title (WASM 4.0.7 ConsoleLibrary.list).
        const rank=app=>app.running===true?0:record.favorites.includes(app.id)?1:2;
        if(rank(a)!==rank(b))return rank(a)-rank(b);
        const order=a.title.localeCompare(b.title,undefined,{numeric:true,sensitivity:'base'});
        return descending?-order:order;
      });
  }
}
