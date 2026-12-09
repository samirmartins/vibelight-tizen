// Menu-only release notice, adapted from WASM 4.0.4 release-update.js (GPL-3.0).
// Only public release metadata is requested. No download, installer or telemetry.
const MAX_BYTES=262144,INTERVAL=60000;
const version=value=>typeof value==='string'&&/^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/.test(value)
  ?value.split('.').map(Number):null;
function newer(a,b){for(let i=0;i<3;i++)if(a[i]!==b[i])return a[i]>b[i];return false;}
export function releaseIdentity(info){
  if(info?.product!=='vibelight-webrtc'||info.applicationId!=='VibeLightR.WebRTC'||!['Normal','ForceGM','GameMode'].includes(info.variant))return null;
  const installed=version(info.version),repository=info.update?.repository,tagPrefix=info.update?.tagPrefix;
  // The candidate label names this product's files: VibeLight-WebRTC-<label>-<version>.wgt and .exe (0.1.0 and 0.1.1
  // also published -ForceGM.wgt). GameMode is the only widget since 0.1.2; Normal and ForceGM are the two before it.
  const assetLabel=info.update?.candidateLabel;
  if(typeof assetLabel!=='string'||!/^[A-Za-z0-9]{1,32}$/.test(assetLabel))return null;
  if(!installed||typeof repository!=='string'||! /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(repository)||
      repository.toLowerCase()==='samirmartins/vibelight-tizen'||tagPrefix!=='v')return null;
  return {installed,repository,tagPrefix,assetLabel,endpoint:'https://api.github.com/repos/'+repository+'/releases/latest',
    variant:info.variant,root:'https://github.com/'+repository,key:'vibelight.webrtc.release-notice.v1.'+repository.toLowerCase()+'.'+info.variant};
}
function ownUrl(value,identity,suffix){
  try{
    const url=new URL(value),prefix='/'+identity.repository+'/';
    return url.origin==='https://github.com'&&!url.username&&!url.password&&!url.search&&!url.hash&&
      url.pathname.slice(0,prefix.length).toLowerCase()===prefix.toLowerCase()&&url.pathname.slice(prefix.length)===suffix;
  }catch(_){return false;}
}
export function releaseForProduct(data,info){
  try{
    const identity=releaseIdentity(info);
    if(!identity||!data||data.draft!==false||data.prerelease!==false||typeof data.tag_name!=='string'||!data.tag_name.startsWith(identity.tagPrefix))return null;
    const label=data.tag_name.slice(identity.tagPrefix.length),latest=version(label);
    if(!latest||!newer(latest,identity.installed)||!ownUrl(data.html_url,identity,'releases/tag/'+data.tag_name)||
      !Array.isArray(data.assets)||data.assets.length>128)return null;
    const assets=data.assets.filter(asset=>asset?.state==='uploaded'&&Number.isSafeInteger(asset.size)&&asset.size>0&&
      typeof asset.name==='string'&&ownUrl(asset.browser_download_url,identity,'releases/download/'+data.tag_name+'/'+asset.name));
    const stem='VibeLight-WebRTC-'+identity.assetLabel+'-'+label;
    // Since 0.1.2 every widget updates to the single WGT; a ForceGM widget also takes a ForceGM file. The PC gateway is shared.
    const tv=assets.some(asset=>asset.name===stem+'.wgt'||identity.variant==='ForceGM'&&asset.name===stem+'-ForceGM.wgt');
    const pc=assets.some(asset=>asset.name===stem+'.exe');
    return tv&&pc?{version:label,url:identity.root+'/releases/tag/'+data.tag_name}:null;
  }catch(_){return null;}
}
export class ReleaseUpdate {
  constructor({info=()=>globalThis.vibelightInfo,storage=null,requestFactory=()=>new XMLHttpRequest(),
    canCheck=()=>false,canShow=canCheck,onRelease=()=>false,onCancel=()=>{},now=()=>Date.now()}={}){
    Object.assign(this,{info,storage,requestFactory,canCheck,canShow,onRelease,onCancel,now});
    this.request=null;this.epoch=0;this.lastCheck=-Infinity;this.seen=new Map();this.canceling=false;
  }
  detach(xhr){xhr.onload=xhr.onerror=xhr.ontimeout=xhr.onprogress=xhr.onabort=null;}
  cancel(){
    ++this.epoch;const xhr=this.request;this.request=null;
    if(xhr){this.detach(xhr);try{xhr.abort();}catch(_){}}
    this.canceling=true;try{this.onCancel();}catch(_){}finally{this.canceling=false;}
  }
  check(){
    if(this.request||this.canceling)return false;
    let info,identity,xhr;
    try{
      info=this.info();identity=releaseIdentity(info);
      if(!identity||!this.canCheck()||this.now()-this.lastCheck<INTERVAL)return false;
      this.lastCheck=this.now();xhr=this.requestFactory();this.request=xhr;
      const epoch=++this.epoch;
      const current=()=>this.request===xhr&&epoch===this.epoch;
      const finish=()=>{if(!current())return false;this.request=null;this.detach(xhr);return true;};
      xhr.open('GET',identity.endpoint,true);xhr.timeout=5000;xhr.withCredentials=false;
      xhr.onerror=xhr.ontimeout=xhr.onabort=()=>finish();
      xhr.onprogress=event=>{if(current()&&event.loaded>MAX_BYTES)this.cancel();};
      xhr.onload=()=>{
        if(!current())return;
        const status=xhr.status,text=xhr.responseText;finish();
        if(status!==200||!this.canShow()||typeof text!=='string'||text.length>MAX_BYTES)return;
        let data;try{data=JSON.parse(text);}catch(_){return;}
        const release=releaseForProduct(data,info);if(!release)return;
        const latest=version(release.version);let previous=null;
        try{previous=version(this.storage?.getItem(identity.key));}catch(_){}
        const session=this.seen.get(identity.key);
        if(previous&&!newer(latest,previous)||session&&!newer(latest,session))return;
        try{if(this.onRelease(release)!==true)return;}catch(_){return;}
        this.seen.set(identity.key,latest);
        try{this.storage?.setItem(identity.key,release.version);}catch(_){}
      };
      xhr.send();return true;
    }catch(_){if(xhr){this.detach(xhr);try{xhr.abort();}catch(_){}}this.request=null;return false;}
  }
}
