import {defaults} from './preferences.mjs';
import {verifyMediaSdp,requestSurroundAnswer} from './media-negotiation.mjs';
import {playoutExtensionNegotiated} from './media-facts.mjs';
// A receiver hint, not an adaptive jitter ceiling. Zero asks the browser for
// the lowest playout delay it is willing to honor; a browser may clamp or ignore it.
export const LOW_LATENCY_PLAYOUT_HINT=0;
// No video floor either: the gateway's playout delay (min 0, max 50 ms) selects the browser's low-latency renderer,
// and a floor above zero would switch it off (0.1.2). Audio keeps the lowest hint too.
export const VIDEO_PLAYOUT_FLOOR_MS=0;
export function applyLowLatencyPlayout(receiver,floorMs=LOW_LATENCY_PLAYOUT_HINT){
  if(!receiver)return false;
  let applied=false;
  try{
    if('jitterBufferTarget' in receiver){receiver.jitterBufferTarget=floorMs;applied=true;}
  }catch(_){/* Unsupported or read-only on this engine. */}
  try{
    // Legacy Chrome name uses seconds; zero has the same meaning in both units.
    if('playoutDelayHint' in receiver){receiver.playoutDelayHint=floorMs/1000;applied=true;}
  }catch(_){/* Unsupported or read-only on this engine. */}
  return applied;
}
function configureReceivers(peer){
  let applied=false;
  try{for(const receiver of peer?.getReceivers?.()??[])if(applyLowLatencyPlayout(receiver,receiver.track?.kind==='video'?VIDEO_PLAYOUT_FLOOR_MS:LOW_LATENCY_PLAYOUT_HINT))applied=true;}catch(_){/* Optional API. */}
  return applied;
}
// Media uses the browser directly: no WASM decoder, AudioWorklet or second pacer.
export class WebRtcMedia {
  constructor(video,send,onChannels,Peer=globalThis.RTCPeerConnection,Stream=globalThis.MediaStream) {
    this.video=video;this.send=send;this.onChannels=onChannels;this.Peer=Peer;this.Stream=Stream;
    this.peer=null;this.generation=0;this.candidates=[];this.remote=false;this.sessionId=0;
    this.onFailure=()=>{};
    this.onReady=()=>{};
    // Called once when the gateway started in H.264 because the PC does not advertise HEVC.
    this.onCodecFallback=()=>{};
    this.onConnectionLost=reason=>this.onFailure(reason);
    this.settings={...defaults};
    this.facts={hints:null,extension:false};
  }
  prepare(settings){this.settings={...settings};}
  // Which playout mechanisms this engine accepted in the current or the last session (nothing is polled).
  mediaFacts(){return {hints:this.facts.hints?{...this.facts.hints}:null,extension:this.facts.extension};}
  noteHint(receiver,kind){
    const applied=applyLowLatencyPlayout(receiver,kind==='video'?VIDEO_PLAYOUT_FLOOR_MS:LOW_LATENCY_PLAYOUT_HINT);
    this.facts.hints={video:false,audio:false,...this.facts.hints};
    if(kind==='video'||kind==='audio')this.facts.hints[kind]=this.facts.hints[kind]||applied;
    return applied;
  }
  async offer(message,active=()=>true) {
    if (this.sessionId===message.sessionId && this.peer) throw new Error('Duplicate media offer');
    this.close();
    // The facts of the session that just ended stay readable after close(): the diagnosis is written then.
    this.facts={hints:null,extension:false};
    const generation=this.generation,sessionId=message.sessionId;
    if (!Number.isSafeInteger(sessionId)||sessionId<=0||typeof message.sdp!=='string'||
        message.sdp.length>262144||
        !/a=imageattr:\d+ send \[x=\[\d+:\d+\],y=\[\d+:\d+\],fps=\[\d+:\d+\]\]/.test(message.sdp))
      throw new Error('Missing Samsung video mode definition');
    // The gateway starts an SDR HEVC request in H.264 when the PC does not advertise HEVC (0.1.2); take that offer.
    if(this.settings.codec==='hevc'&&!this.settings.hdr&&!/^a=rtpmap:\d+ H265\/90000\r?$/mi.test(message.sdp)&&
        /^a=rtpmap:\d+ H264\/90000\r?$/mi.test(message.sdp)){
      this.settings={...this.settings,codec:'h264'};
      try{this.onCodecFallback('h264');}catch(_){/* A notice never stops the stream. */}
    }
    verifyMediaSdp(message.sdp,this.settings,{offer:true});
    const peer=new this.Peer({iceServers:[]}),stream=new this.Stream();
    this.peer=peer;this.stream=stream;this.sessionId=sessionId;
    const current=()=>this.peer===peer&&generation===this.generation&&active();
    peer.onicecandidate=event=>{
      if(current()&&event.candidate) this.send({version:1,type:'candidate',sessionId,
        candidate:event.candidate.candidate,mid:event.candidate.sdpMid}).catch(()=>{});
    };
    peer.ontrack=event=>{
      if(!current()){event.track.stop();return;}
      this.noteHint(event.receiver,event.track?.kind);
      if(!['video','audio'].includes(event.track.kind)||stream.getTracks().some(t=>t.kind===event.track.kind)) {
        this.onFailure('Unexpected media track');this.close();return;
      }
      stream.addTrack(event.track);
      if(stream.getVideoTracks().length&&stream.getAudioTracks().length) {
        this.video.srcObject=stream;Promise.resolve(this.video.play()).then(()=>{
          if(current())this.onReady();
        }).catch(()=>{
          if(current())this.onFailure('Video playback could not start');
        });
      }
    };
    peer.ondatachannel=event=>{if(current()){
      try{this.onChannels(event.channel);}catch(_){event.channel.close();this.onFailure('Controller setup failed');}
    }else event.channel.close();};
    peer.onconnectionstatechange=()=>{
      if(current()&&['disconnected','failed','closed'].includes(peer.connectionState))this.onConnectionLost('Media connection failed');
    };
    peer.oniceconnectionstatechange=()=>{
      if(current()&&['disconnected','failed'].includes(peer.iceConnectionState))this.onConnectionLost('Media connection failed');
    };
    await peer.setRemoteDescription({type:'offer',sdp:message.sdp});
    if(!current())return;
    this.remote=true;
    for(const candidate of this.candidates.splice(0))await peer.addIceCandidate(candidate);
    if(!current())return;
    const answer=await peer.createAnswer();if(!current())return;
    // Ask the native receiver explicitly, and verify the normalized accepted SDP.
    if(this.settings.audioChannels===2)answer.sdp=requestStereo(answer.sdp);
    else answer.sdp=requestSurroundAnswer(answer.sdp,message.sdp,this.settings);
    verifyMediaSdp(answer.sdp,this.settings);
    this.facts.extension=playoutExtensionNegotiated(answer.sdp);
    await peer.setLocalDescription(answer);
    if(current()){
      verifyMediaSdp(peer.localDescription.sdp,this.settings);
      configureReceivers(peer);
      await this.send({version:1,type:'answer',sessionId,sdp:peer.localDescription.sdp});
    }
  }
  async candidate(message) {
    if(message.sessionId!==this.sessionId||!this.peer)return;
    const candidate={candidate:message.candidate,sdpMid:message.mid};
    if(this.remote)await this.peer.addIceCandidate(candidate);
    else if(this.candidates.length<128)this.candidates.push(candidate);
    else throw new Error('Too many pending ICE candidates');
  }
  close() {
    ++this.generation;const peer=this.peer;this.peer=null;
    if(peer){peer.ontrack=peer.onicecandidate=peer.ondatachannel=peer.onconnectionstatechange=peer.oniceconnectionstatechange=null;
      for(const track of this.stream?.getTracks()??[]){track.enabled=false;track.stop();}peer.close();}
    this.video.pause();this.video.srcObject=null;this.stream=null;this.sessionId=0;
    this.remote=false;this.candidates.length=0;
  }
}
function requestStereo(sdp) {
  return sdp.replace(/m=audio [\s\S]*?(?=\r\nm=|$)/g,section=>{
    const map=/^a=rtpmap:(\d+) opus\/48000\/2\r?$/mi.exec(section);if(!map)return section;
    const expression=new RegExp('(^a=fmtp:'+map[1]+' )([^\\r\\n]*)','m');
    if(!expression.test(section))return section;
    return section.replace(expression,(_,prefix,params)=>prefix+params.split(';').filter(p=>!/^stereo=/.test(p.trim())).concat('stereo=1').join(';'));
  });
}
