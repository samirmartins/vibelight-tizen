import {privateIpv4} from './gateway-address.mjs';
let platformApi=null;
export function isBackKey(event){return event.key==='Escape'||event.key==='GoBack'||event.key==='BrowserBack'||event.key==='10009'||event.keyCode===10009;}

// Exit only this application. No extra privilege, window.close fallback or other-app control.
export function exitCurrentApplication(beforeExit=()=>{},scope=globalThis){
  const api=scope.tizen?.application;
  if(typeof api?.getCurrentApplication!=='function')throw new Error('TV application API is unavailable');
  const app=api.getCurrentApplication();
  if(typeof app?.exit!=='function')throw new Error('TV application exit is unavailable');
  beforeExit();app.exit();
}

// Load Samsung's on-device API only for explicit menu discovery/Wake, never from the internet.
async function loadNetworkApi(scope){
  if(!scope.webapis?.network){
    if(!scope.tizen||!scope.document)throw new Error('TV network API is unavailable');
    if(!platformApi)platformApi=new Promise((resolve,reject)=>{
      const script=scope.document.createElement('script');script.src='$WEBAPIS/webapis/webapis.js';
      const timer=scope.setTimeout(()=>{script.remove();reject(new Error('TV network API timed out'));},3000);
      script.onload=()=>{scope.clearTimeout(timer);resolve();};
      script.onerror=()=>{scope.clearTimeout(timer);script.remove();reject(new Error('TV network API unavailable'));};
      scope.document.head.append(script);
    });
    try{await platformApi;}catch(error){platformApi=null;throw error;}
  }
  return scope.webapis?.network;
}

function usableNetwork(ip,mask){
  return typeof ip==='string'&&privateIpv4(ip)&&!ip.startsWith('127.')&&
    typeof mask==='string'&&/^\d{1,3}(\.\d{1,3}){3}$/.test(mask)&&mask!=='0.0.0.0';
}

export async function tvNetworkInfo(scope=globalThis){
  let ip,mask;
  try{
    const api=await loadNetworkApi(scope);
    ip=api?.getIp();mask=api?.getSubnetMask();
    if(usableNetwork(ip,mask))return {ip,mask};
  }catch(_){/* Try the WRT interface data when the Samsung API cannot read the mask. */}
  const system=scope.tizen?.systeminfo;
  if(typeof system?.getPropertyValue!=='function')throw new Error('TV network API is unavailable');
  const lookup=kind=>new Promise(resolve=>{
    const done=value=>{scope.clearTimeout(timer);resolve(value);};
    const timer=scope.setTimeout(()=>done(null),1000);
    try{system.getPropertyValue(kind,done,()=>done(null));}catch(_){done(null);}
  });
  const links=(await Promise.all([lookup('ETHERNET_NETWORK'),lookup('WIFI_NETWORK')]))
    .filter(link=>usableNetwork(link?.ipAddress,link?.subnetMask));
  const knownIp=typeof ip==='string'&&privateIpv4(ip)&&!ip.startsWith('127.');
  const chosen=links.find(link=>link.ipAddress===ip)??(!knownIp&&links.length===1?links[0]:null);
  if(!chosen)throw new Error('TV network information is unavailable');
  return {ip:chosen.ipAddress,mask:chosen.subnetMask};
}
