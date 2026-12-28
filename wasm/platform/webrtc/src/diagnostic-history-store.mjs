// Persistence of finished sessions in the WASM history (v2 envelope, ten records, TV-local) and a one-time import
// of the records the earlier WebRTC format kept under its own key. Nothing runs until a session finishes or the
// history is opened.
import {reportFromRecord,streamText} from './diagnostic-report.mjs';

const OLD_KEY='vibelight.webrtc.diagnostics.v1';
const LIMIT=10;

function legacyRecord(old){
  const context=old.context,settings=context.settings??{},stream=streamText(settings);
  const recordedMs=Math.max(0,context.recordedMs),durationMs=Math.max(recordedMs,context.durationMs);
  return {version:2,id:'webrtc-'+old.id.slice(0,64),createdAt:old.savedAt,durationMs,recordedMs,legacy:true,
    game:String(context.title??'').slice(0,120),title:`Diagnosis · ${context.version} ${context.variant}`,
    config:{},metrics:{},rows:[['Transmission',stream||'No data'],['Events','Saved before the WASM report format']],details:[],
    legacyConfig:stream,device:`build ${String(context.build??'').slice(0,12)}`,finding:'',peak:'',foot:''};
}

// Returns true when records were imported. A failure to read or write leaves the old key where it was.
export function migrateWebRtcRecords(storage,history){
  try{
    const raw=storage.getItem(OLD_KEY);
    if(raw===null||raw===undefined||raw.length>4*1024*1024)return false;
    const parsed=JSON.parse(raw);
    if(parsed?.version!==1||!Array.isArray(parsed.records))return false;
    const imported=parsed.records.filter(r=>r&&typeof r.id==='string'&&r.id.length>=1&&Number.isFinite(r.savedAt)&&r.context&&typeof r.context==='object')
      .map(legacyRecord).filter(history.valid);
    if(imported.length!==parsed.records.length)return false; // preserve malformed old data
    const current=history.create(storage).list();
    if(!current.ok)return false;
    const have=new Set(current.records.map(r=>r.id));
    const merged=[...current.records,...imported.sort((a,b)=>b.createdAt-a.createdAt).filter(r=>{
      if(have.has(r.id))return false;have.add(r.id);return true;
    })].sort((a,b)=>b.createdAt-a.createdAt).slice(0,LIMIT);
    storage.setItem(history.key,JSON.stringify({version:2,records:merged}));
    storage.removeItem(OLD_KEY);
    return true;
  }catch(_){return false;}
}

export class WasmHistoryStore {
  constructor({storage,history,tv='TV',tizen=''}={}){Object.assign(this,{storage,history,tv,tizen});}
  add(record){
    migrateWebRtcRecords(this.storage,this.history);
    const report=reportFromRecord(record,{tv:this.tv,tizen:this.tizen});
    const result=this.history.create(this.storage).save(report);
    return {record:report,saved:result.ok===true};
  }
}
