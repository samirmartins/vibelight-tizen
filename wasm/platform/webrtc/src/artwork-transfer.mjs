export const maxArtworkBytes=8*1024*1024;
// Append only matched, ordered chunks. No partial image is ever returned to the UI.
export function collectArtwork(operation,message) {
  if(message.requestId!==operation.requestId)return null;
  if(!Number.isInteger(message.totalBytes)||message.totalBytes<0||message.totalBytes>maxArtworkBytes||
      message.offset!==operation.offset||typeof message.last!=='boolean'||typeof message.available!=='boolean'||
      typeof message.data!=='string'||message.data.length>65536||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(message.data))
    throw new Error('Invalid artwork chunk');
  if(!message.available){
    if(message.totalBytes||message.offset||message.data||!message.last)throw new Error('Invalid unavailable artwork');
    return {type:'app-artwork',appId:message.appId,available:false};
  }
  if(!['image/png','image/jpeg','image/webp'].includes(message.mimeType)||!message.totalBytes)
    throw new Error('Unsupported artwork format');
  if(operation.total!==undefined&&(operation.total!==message.totalBytes||operation.mime!==message.mimeType))
    throw new Error('Artwork changed during transfer');
  const bytes=message.data.length*3/4-(message.data.endsWith('==')?2:message.data.endsWith('=')?1:0);
  if(!bytes||message.offset+bytes>message.totalBytes||
      message.last!==(message.offset+bytes===message.totalBytes)||(!message.last&&message.data.includes('=')))
    throw new Error('Invalid artwork length');
  operation.total=message.totalBytes;operation.mime=message.mimeType;
  operation.offset+=bytes;operation.parts.push(message.data);
  return message.last?{type:'app-artwork',appId:message.appId,available:true,mimeType:operation.mime,data:operation.parts.join('')}:null;
}
