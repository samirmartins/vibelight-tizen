// Opt-in session diagnostics. Nothing is sampled until activate() is called, and
// the sampler is injected: this module never calls getStats, timers or logging.
const key='vibelight.webrtc.diagnostics.v1';
export const MAX_DIAGNOSTICS=10;
const MAX_JSON=524288;
const hexId=value=>typeof value==='string'&&/^[0-9a-f]{32}$/.test(value);

function scalar(value){
  return typeof value==='string'||typeof value==='number'||typeof value==='boolean'||value===null;
}
function validSettings(value){
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length>64)return false;
  return Object.values(value).every(scalar);
}
function validGroups(groups){
  if(!groups||typeof groups!=='object'||Array.isArray(groups))return false;
  const names=Object.keys(groups);
  if(names.length>32)return false;
  return names.every(name=>{
    const group=groups[name];
    if(!group||typeof group!=='object'||Array.isArray(group)||Object.keys(group).length>64)return false;
    return Object.values(group).every(field=>{
      if(!field||typeof field!=='object'||Array.isArray(field))return false;
      const keys=Object.keys(field);
      if(keys.length>8||!('value' in field))return false;
      return keys.every(property=>property==='coverage'||property==='unit'
        ?typeof field[property]==='string'&&field[property].length<=64
        :property==='value'?scalar(field.value)&&(typeof field.value!=='number'||Number.isFinite(field.value))
        :false);
    });
  });
}
export function validDiagnostic(value){
  if(!value||typeof value!=='object'||Array.isArray(value))return false;
  if(!hexId(value.id)||!Number.isInteger(value.savedAt)||value.savedAt<0)return false;
  const context=value.context;
  if(!context||typeof context!=='object'||Array.isArray(context))return false;
  if(!['version','build','variant','title'].every(name=>typeof context[name]==='string'&&context[name].length<=512))return false;
  if(context.facts!==undefined&&(typeof context.facts!=='string'||context.facts.length>512))return false;
  if(context.engine!==undefined&&(typeof context.engine!=='string'||context.engine.length>512))return false;
  if(typeof context.appId!=='string'||context.appId.length>256)return false;
  if(!Number.isInteger(context.durationMs)||context.durationMs<0)return false;
  if(!Number.isInteger(context.recordedMs)||context.recordedMs<0)return false;
  if(!validSettings(context.settings)||!validGroups(value.groups))return false;
  if(value.notes!==undefined&&(!Array.isArray(value.notes)||value.notes.length>32||
      !value.notes.every(note=>typeof note==='string'&&note.length<=512)))return false;
  try{return JSON.stringify(value).length<=MAX_JSON;}catch(_){return false;}
}
export function diagnosticId(crypto=globalThis.crypto){
  const bytes=new Uint8Array(16);
  if(crypto?.getRandomValues)try{crypto.getRandomValues(bytes);}catch(_){/* Fallback below. */}
  for(let index=0;index<bytes.length;index++)if(!bytes[index])bytes[index]=Math.floor(Math.random()*256)||1;
  return Array.from(bytes,byte=>byte.toString(16).padStart(2,'0')).join('');
}
export class DiagnosticsStore {
  constructor(storage){this.storage=storage;this.records=[];this.unsaved=[];this.refresh();}
  // Reads happen at menu operations/session completion, never on a timer. Only
  // unsaved additions may be merged; old persisted snapshots must not return.
  refresh(){
    try{
      const raw=this.storage?.getItem(key);let records=[];
      if(raw){
        if(typeof raw!=='string'||raw.length>MAX_JSON*2)throw new Error('Oversized diagnostics');
        const parsed=JSON.parse(raw);
        if(parsed?.version!==1||!Array.isArray(parsed.records))throw new Error('Invalid diagnostics');
        records=parsed.records.filter(validDiagnostic).slice(0,MAX_DIAGNOSTICS);
      }
      const pending=new Set(this.unsaved.map(record=>record.id));
      this.records=[...this.unsaved,...records.filter(record=>!pending.has(record.id))].slice(0,MAX_DIAGNOSTICS);
      this.readError=false;return true;
    }catch(_){this.readError=true;return false;}
  }
  save(records){
    if(records===undefined){if(!this.refresh())return false;records=this.records;}
    try{this.storage.setItem(key,JSON.stringify({version:1,records}));this.records=records;this.unsaved=[];return true;}
    catch(_){return false;}
  }
  list(){this.refresh();return [...this.records];}
  get(id){this.refresh();return this.records.find(record=>record.id===id)??null;}
  add(record){
    if(!validDiagnostic(record))throw new Error('Invalid diagnostic record');
    const readable=this.refresh();
    this.records=[record,...this.records.filter(item=>item.id!==record.id)].slice(0,MAX_DIAGNOSTICS);
    const saved=readable&&this.save(this.records);
    this.unsaved=saved?[]:[record,...this.unsaved.filter(item=>item.id!==record.id)].slice(0,MAX_DIAGNOSTICS);
    return {record,saved};
  }
  remove(id){
    if(!hexId(id)||!this.refresh())return false;
    const next=this.records.filter(record=>record.id!==id);
    if(next.length===this.records.length)return false;
    if(!this.save(next))return false;
    this.records=next;this.unsaved=[];return true;
  }
  compare(firstId,secondId){
    this.refresh();
    const first=this.records.find(record=>record.id===firstId),second=this.records.find(record=>record.id===secondId);
    if(!first||!second||firstId===secondId)return null;
    const fields=[];
    for(const name of new Set([...Object.keys(first.groups),...Object.keys(second.groups)])){
      const left=first.groups[name]??{},right=second.groups[name]??{};
      for(const field of new Set([...Object.keys(left),...Object.keys(right)])){
        const a=left[field],b=right[field];
        if(!a||!b){fields.push({group:name,field,status:'missing'});continue;}
        if(a.unit!==b.unit){fields.push({group:name,field,status:'unit-mismatch',a:a.unit??null,b:b.unit??null});continue;}
        const values={a:a.value,b:b.value};
        if(a.coverage!==b.coverage){fields.push({group:name,field,status:'coverage-mismatch',...values});continue;}
        if(a.value===null||b.value===null){fields.push({group:name,field,status:'unavailable',...values});continue;}
        if(typeof a.value==='number'&&typeof b.value==='number')
          fields.push({group:name,field,status:'delta',delta:b.value-a.value,unit:a.unit??null,...values});
        else fields.push({group:name,field,status:'changed',changed:a.value!==b.value,...values});
      }
    }
    const context=[];
    for(const name of ['version','build','variant','title','appId','durationMs','recordedMs']){
      if(first.context[name]!==second.context[name])context.push({field:name,a:first.context[name],b:second.context[name]});
    }
    for(const name of new Set([...Object.keys(first.context.settings),...Object.keys(second.context.settings)])){
      const a=first.context.settings[name],b=second.context.settings[name];
      if(a!==b)context.push({field:'settings.'+name,a:a??null,b:b??null});
    }
    return {a:firstId,b:secondId,fields,context};
  }
}
export class DiagnosticsSession {
  constructor({store,context,sampler=null,clock=globalThis,now=()=>clock.now?.()??Date.now(),crypto=globalThis.crypto}={}){
    Object.assign(this,{store,context,sampler,clock,now,crypto});
    this.active=false;this.startedAt=0;this.last=null;
  }
  isActive(){return this.active;}
  activate(){
    if(this.active)return false;
    this.active=true;this.startedAt=this.now();
    // OFF sessions never construct/start a sampler; activation is the only path.
    this.sampler?.start?.();
    return true;
  }
  finish(){
    if(!this.active)return null;
    this.active=false;
    const summary=this.sampler?.stop?.()??null;
    if(!summary||!summary.groups)return null;
    const now=Math.floor(this.now());
    const record={
      id:diagnosticId(this.crypto),savedAt:now,
      context:{...this.context,recordedMs:Math.max(0,now-Math.floor(this.startedAt))},
      groups:summary.groups,
      ...(Array.isArray(summary.notes)?{notes:summary.notes.slice(0,32)}:{}),
    };
    const result=this.store.add(record);this.last=result.record;return result;
  }
}
