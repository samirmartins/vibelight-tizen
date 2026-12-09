// The subnet broadcast address the Wake packet is also sent to, ported from WASM 4.0.7 platform/menu-tools.js
// (getWakeBroadcastAddress, GPL-3.0). It is computed from the TV's own address and mask, never guessed from the
// PC address; an empty result keeps the global broadcast only, as on older TVs.
//
// Local differences: the address and mask are read by the caller (tvNetworkInfo loads Samsung's network API), and
// wakeSender joins that read to the helper's wake call.
function parse(value){
  const bytes=String(value).split('.');
  if(bytes.length!==4||!bytes.every(b=>/^\d{1,3}$/.test(b)&&Number(b)<=255))return null;
  return bytes.reduce((n,b)=>((n<<8)|Number(b))>>>0,0);
}

export function wakeBroadcastAddress(ipText,maskText){
  try{
    const ip=parse(ipText),mask=parse(maskText);
    if(ip===null||mask===null||!mask||!ip||mask===0xffffffff)return '';
    const inverse=(~mask)>>>0;
    if((inverse&(inverse+1))!==0||inverse<3)return '';
    const broadcast=(ip|inverse)>>>0;
    return [24,16,8,0].map(shift=>(broadcast>>>shift)&255).join('.');
  }catch(_){return '';}
}

// transport.wake(mac): reads the TV network once per send, then hands MAC and broadcast to the helper.
export function wakeSender(wake,networkInfo){
  return mac=>Promise.resolve().then(networkInfo).then(info=>wakeBroadcastAddress(info?.ip,info?.mask),()=>'')
    .then(broadcast=>wake(mac,broadcast));
}

// The Wake transport of the app: absent when the helper is not packaged in this build.
export function wakeTransport(scope,networkInfo){
  return typeof scope?.vibelightWake==='function'?{wake:wakeSender((mac,broadcast)=>scope.vibelightWake(mac,broadcast),()=>networkInfo(scope))}:null;
}
