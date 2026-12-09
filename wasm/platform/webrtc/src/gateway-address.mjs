// Authority parsing uses the browser's WHATWG IPv6 parser. No DNS or network work.
const hostnamePattern=/^(([a-zA-Z0-9]|[a-zA-Z0-9][a-zA-Z0-9-]*[a-zA-Z0-9])\.)*([A-Za-z0-9]|[A-Za-z0-9][A-Za-z0-9-]*[A-Za-z0-9])$/;
export function privateIpv4(host){
  const parts=host.split('.');
  if(parts.length!==4||parts.some(p=>!/^(0|[1-9][0-9]{0,2})$/.test(p)||Number(p)>255))return false;
  const [a,b,c]=parts.map(Number);
  return a===10||a===127||(a===172&&b>=16&&b<=31)||(a===192&&b===168)||
    (a===169&&b===254&&c>0&&c<255);
}
export function endpoint(host,port=8000){
  if(typeof host!=='string'||!host.length||host.length>253||!/^[-a-zA-Z0-9.:\[\]]+$/.test(host)||
    !Number.isInteger(port)||port<1||port>65535)throw Error('Invalid gateway address');
  if(host.includes(':')){
    if(host.startsWith('[')&&host.endsWith(']'))host=host.slice(1,-1);
    const url=new URL('ws://['+host+']/');host=url.hostname.slice(1,-1);
  }else{
    if(!hostnamePattern.test(host)||host.split('.').some(label=>label.length>63)||
      new URL('ws://'+host+'/').hostname!==host.toLowerCase())throw Error('Invalid gateway address');
  }
  return {host,port};
}
export function localIpv6(host){
  if(host==='::1')return true;
  const first=parseInt(host.split(':')[0],16);
  if((first&0xfe00)===0xfc00||(first&0xffc0)===0xfe80)return true;
  const mapped=/^::ffff:([a-f0-9]{1,4}):([a-f0-9]{1,4})$/.exec(host);
  if(!mapped)return false;
  const a=parseInt(mapped[1],16),b=parseInt(mapped[2],16);
  return privateIpv4([a>>8,a&255,b>>8,b&255].join('.'));
}
export function formatEndpoint(host,port=8000){
  const target=endpoint(host,port);
  return (target.host.includes(':')?'['+target.host+']':target.host)+(port===8000?'':':'+port);
}
export function parseGatewayAddress(value){
  const text=String(value??'').trim();if(!text)return null;
  try{
    if(text.startsWith('[')){
      const match=/^\[([^\]]+)\](?::([0-9]{1,5}))?$/.exec(text);
      return match?endpoint(match[1],match[2]===undefined?8000:Number(match[2])):null;
    }
    if((text.match(/:/g)||[]).length>1)return endpoint(text);
    const match=/^([^:]+)(?::([0-9]{1,5}))?$/.exec(text);
    return match?endpoint(match[1],match[2]===undefined?8000:Number(match[2])):null;
  }catch(_){return null;}
}
