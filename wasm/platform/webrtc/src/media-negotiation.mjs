// Validate the actual SDP selection, not just the browser's optimistic capability list.
function section(sdp,kind) {
  const sections=sdp.split(/\r\n(?=m=)/),matches=sections.filter(s=>s.startsWith('m='+kind+' '));
  if(matches.length!==1)throw new Error('Missing or duplicate '+kind+' track');
  const lines=matches[0].split('\r\n'),header=lines[0].split(' ');
  if(header[1]==='0'||lines.includes('a=inactive'))throw new Error('TV rejected '+kind);
  return {lines,payloads:header.slice(3)};
}
function codec(section,name) {
  const mappings=section.lines.map(line=>/^a=rtpmap:(\d+) (\S+)$/i.exec(line)).filter(Boolean)
    .filter(match=>section.payloads.includes(match[1])&&match[2].toLowerCase()===name.toLowerCase());
  if(!mappings.length)throw new Error('TV did not negotiate '+name);
  if(new Set(mappings.map(match=>match[1])).size!==mappings.length)throw new Error('Duplicate codec mapping');
  // Below 4K the gateway offers H.264 High and a Constrained Baseline fallback; the first one listed is the one used.
  const id=section.payloads.find(payload=>mappings.some(match=>match[1]===payload)),prefix='a=fmtp:'+id+' ';
  const formats=section.lines.filter(line=>line.startsWith(prefix));
  if(formats.length>1)throw new Error('Duplicate codec parameters');
  const params=new Map();
  for(const pair of (formats[0]?.slice(prefix.length)??'').split(';').filter(Boolean)) {
    const [key,...rest]=pair.trim().split('=');
    if(params.has(key))throw new Error('Duplicate codec parameter');
    params.set(key,rest.join('='));
  }
  return {id,params};
}
export function verifyMediaSdp(sdp,settings,{offer=false}={}) {
  if(typeof sdp!=='string'||sdp.length>262144||!sdp.endsWith('\r\n'))throw new Error('Invalid media description');
  const video=section(sdp,'video'),audio=section(sdp,'audio');
  const selected=codec(video,({h264:'H264',hevc:'H265',av1:'AV1'})[settings.codec]+'/90000');
  if(settings.codec==='av1'&&selected.params.has('profile')&&selected.params.get('profile')!=='0')
    throw new Error('TV rejected AV1 Main profile');
  if(settings.hdr&&settings.codec==='hevc'&&(selected.params.get('profile-id')!=='2'||selected.params.get('tier-flag')!=='0'))
    throw new Error('TV did not negotiate HEVC Main10');
  if(settings.codec==='h264'&&settings.width===3840){
    const profile=selected.params.get('profile-level-id')??'';
    if(!/^6400[0-9a-f]{2}$/i.test(profile)||parseInt(profile.slice(4),16)<(settings.fps===30?51:52)||selected.params.get('packetization-mode')!=='1')
      throw new Error('TV did not accept the selected H.264 4K profile/level');
  }
  if(offer) {
    const {width:w,height:h,fps}=settings;
    const images=video.lines.filter(line=>line.startsWith('a=imageattr:'+selected.id+' '));
    const range=images.length===1&&/^a=imageattr:(\d+) send \[x=\[(\d+):(\d+)\],y=\[(\d+):(\d+)\],fps=\[(\d+):(\d+)\]\]$/.exec(images[0]);
    const validMin=(min,max)=>+min===max||(settings.captureBounds===true&&+min>0&&+min<max);
    if(!range||range[1]!==selected.id||!validMin(range[2],w)||+range[3]!==w||
        !validMin(range[4],h)||+range[5]!==h||+range[6]!==fps||+range[7]!==fps)
      throw new Error('Missing Samsung video mode definition');
  }
  if(settings.audioChannels===2) {
    const selected=codec(audio,'opus/48000/2');
    // stereo=1 requests reception of stereo; sprop-stereo alone is not equivalent.
    if(selected.params.get('stereo')!=='1')throw new Error('TV did not accept stereo audio');
    if(offer){
      const ptime=audio.lines.filter(line=>line.startsWith('a=ptime:')).map(line=>line.slice(8));
      if(ptime.length>1)throw new Error('Duplicate audio packetization time');
      if(ptime.length===1&&Number(ptime[0])!==10)
        throw new Error('Stereo audio packetization time differs from the requested 10 ms');
      const maxptime=audio.lines.find(line=>line.startsWith('a=maxptime:'));
      if(maxptime&&Number(maxptime.slice(11))<10)
        throw new Error('Stereo audio maxptime is shorter than the requested 10 ms');
    }
  } else {
    const n=settings.audioChannels,selected=codec(audio,`multiopus/48000/${n}`);
    const high=settings.bitrateKbps>=15000;
    const values={num_streams:String(high?n:n===6?4:5),coupled_streams:String(high?0:n===6?2:3),
      channel_mapping:n===6?'0,1,2,3,4,5':'0,1,2,3,4,5,6,7'};
    for(const [key,value] of Object.entries(values))if(selected.params.get(key)!==value)
      throw new Error('TV did not accept the selected surround layout');
  }
}

// libwebrtc includes a multiopus decoder that is deliberately not advertised by
// createAnswer/getCapabilities. Request only the validated offered layout, then
// require setLocalDescription and its normalized result to accept it. A runtime
// without that decoder must fail explicitly; this never substitutes stereo.
export function requestSurroundAnswer(answer,offer,settings) {
  verifyMediaSdp(offer,settings,{offer:true});
  const incoming=section(offer,'audio');
  const selected=codec(incoming,`multiopus/48000/${settings.audioChannels}`);
  const remoteMid=incoming.lines.find(line=>line.startsWith('a=mid:'))?.slice(6);
  if(!remoteMid||!/^[A-Za-z0-9_-]{1,32}$/.test(remoteMid))throw new Error('Invalid audio track identity');
  let replaced=false;
  answer=answer.replace(/(^|\r\n)(m=audio [\s\S]*?)(?=\r\nm=|$)/,(_,prefix,value)=>{
    const lines=value.split('\r\n').filter(line=>!/^a=(rtpmap:|fmtp:|rtcp-fb:|sendrecv$|sendonly$|recvonly$|inactive$)/.test(line));
    if(!lines.includes('a=mid:'+remoteMid))throw new Error('Audio track identity changed');
    lines[0]=`m=audio 9 UDP/TLS/RTP/SAVPF ${selected.id}`;
    while(lines[lines.length-1]==='')lines.pop();
    lines.push('a=recvonly',`a=rtpmap:${selected.id} multiopus/48000/${settings.audioChannels}`,
      `a=fmtp:${selected.id} `+[...selected.params].map(([key,value])=>key+'='+value).join(';'));
    replaced=true;return prefix+lines.join('\r\n')+(value.endsWith('\r\n')?'\r\n':'');
  });
  if(!replaced)throw new Error('Missing audio answer');
  const group=/^a=group:BUNDLE([^\r\n]*)/m.exec(answer);
  if(group&&!group[1].trim().split(/\s+/).includes(remoteMid))
    answer=answer.replace(group[0],group[0]+' '+remoteMid);
  return answer;
}
