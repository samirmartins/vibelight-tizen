// Facts about the media path that decide which latency mechanism really acted on this TV. They are collected
// once per session (nothing is polled) and written into the diagnosis record next to the measurements.
const EXTENSION='http://www.webrtc.org/experiments/rtp-hdrext/playout-delay';

// The engine version and the Tizen version from the user agent. Samsung TV agents carry the engine either as
// Chrome/NN or as a bare NN.x.y.z token before the Tizen build.
export function engineSummary(userAgent){
  if(typeof userAgent!=='string'||!userAgent)return {engine:'engine unknown',tizen:null};
  const tizen=/Tizen[ /](\d+(?:\.\d+)?)/.exec(userAgent)?.[1]??null;
  const chrome=/Chrom(?:e|ium)\/(\d+)/.exec(userAgent)?.[1]??/\b(\d{2,3})\.\d+\.\d+\.\d+\/\d/.exec(userAgent)?.[1]??null;
  return {engine:chrome?'Chromium '+chrome:'engine unknown',tizen};
}

// True when the answer maps the playout-delay header extension in its video section.
export function playoutExtensionNegotiated(sdp){
  if(typeof sdp!=='string')return false;
  const video=/m=video [\s\S]*?(?=\r?\nm=|$)/.exec(sdp)?.[0]??'';
  return new RegExp('^a=extmap:\\d+(?:/\\w+)? '+EXTENSION.replace(/[.\/]/g,'\\$&')+'\\s*$','m').test(video);
}

// The exact message the gateway sends (see makeMediaFacts); anything else is ignored.
export function validMediaFacts(message){
  return !!message&&typeof message==='object'&&!Array.isArray(message)&&message.version===1&&message.type==='media-facts'&&
    typeof message.playoutDelayNegotiated==='boolean'&&['marked','refused','not-applied'].includes(message.networkPriority)&&
    Object.keys(message).length===4;
}

// The PC's per-frame encode time over a window (gateway host-stats, every 2 s while streaming, 0.1.2).
const ms=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=1000;
export function validHostStats(message){
  return !!message&&typeof message==='object'&&!Array.isArray(message)&&message.version===1&&message.type==='host-stats'&&
    Number.isInteger(message.frames)&&message.frames>0&&message.frames<=200000&&ms(message.processingMeanMs)&&
    ms(message.processingMaxMs)&&message.processingMaxMs>=message.processingMeanMs&&Object.keys(message).length===5;
}

const yesNo=(value,unknown='unknown')=>value===true?'yes':value===false?'no':unknown;

// One line for the diagnosis record.
export function describeMediaFacts({userAgent,hints,extension,gateway}){
  const {engine,tizen}=engineSummary(userAgent);
  const gatewayFacts=validMediaFacts(gateway)?gateway:null;
  return [engine,tizen?'Tizen '+tizen:null,
    `playout hint video ${yesNo(hints?.video)}, audio ${yesNo(hints?.audio)}`,
    `extension negotiated ${yesNo(extension===true)}`,
    `gateway sent it ${yesNo(gatewayFacts?.playoutDelayNegotiated)}`,
    `network priority ${gatewayFacts?.networkPriority??'unknown'}`].filter(Boolean).join(' · ');
}
