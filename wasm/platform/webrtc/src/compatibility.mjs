// Small operations needed by the client on Chromium 69. No browser/WebRTC
// emulation and no global prototype patches; inputs to objectFromEntries are
// the app's own [key,value] iterables (mapping/tuning profiles).
export function hasOwn(value,key){return Object.prototype.hasOwnProperty.call(value,key);}
export function objectFromEntries(entries){
  const result={};
  for(const [key,value] of entries)Object.defineProperty(result,key,{value,writable:true,enumerable:true,configurable:true});
  return result;
}
export function installGlobalThis(scope=typeof self!=='undefined'?self:null){
  if(scope&&typeof scope.globalThis==='undefined')
    Object.defineProperty(scope,'globalThis',{value:scope,writable:true,configurable:true});
}
