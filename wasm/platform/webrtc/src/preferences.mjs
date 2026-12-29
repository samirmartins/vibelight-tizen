import presetBitrate from '../../bitrate-presets.js';
// HEVC is the default since 0.1.2 (user decision 26/11/2026; WASM keeps H.264): better picture for the same bits, and
// Samsung documents it for WebRTC game streaming. Saved preferences keep their codec.
export const defaults = Object.freeze({width:1920,height:1080,fps:60,codec:'hevc',
  bitrateKbps:30000,hdr:false,audioChannels:2,rumble:true,mouseByStart:false,diagnostics:false,
  fullRange:false,playHostAudio:false,optimizeGames:true,
  ipAddressFieldMode:false,sortAppsDescending:false,disableWarnings:false,frameDetails:false});
const key = 'vibelight.webrtc.preferences.v1';
const supportedKeys=[...Object.keys(defaults),'refreshRateX100','captureBounds'];
const supported=value=>value&&Object.keys(value).every(name=>supportedKeys.includes(name));
function valid(value) {
  return value && [[854,480],[1280,720],[1920,1080],[2560,1440],[3840,2160]]
    .some(([w,h]) => value.width === w && value.height === h) && [30,60].includes(value.fps) &&
    ['h264','hevc','av1'].includes(value.codec) && Number.isInteger(value.bitrateKbps) &&
    value.bitrateKbps >= 500 && value.bitrateKbps <= 200000 && [2,6,8].includes(value.audioChannels) &&
    ['hdr','rumble','mouseByStart','diagnostics','fullRange','playHostAudio','optimizeGames',
      'ipAddressFieldMode','sortAppsDescending','disableWarnings','frameDetails'].every(name => typeof value[name] === 'boolean');
}
// 0.1.2 default bitrates (WASM table) replaced these (width:height:fps -> old kbps). A record without the marker below that
// still holds an old default is moved to the new one, once; it is stored with the marker, so a later choice stays.
const OLD_DEFAULT_KBPS={'2560:1440:30':30000,'2560:1440:60':40000,'3840:2160:30':40000,'3840:2160:60':50000};
const BITRATE_DEFAULTS=2;
export class Preferences {
  constructor(storage) { this.storage = storage; }
  load() {
    try { const record = JSON.parse(this.storage.getItem(key));
      if (record?.version === 1 && record.value && typeof record.value === 'object' && !Array.isArray(record.value)) {
        // Only keys introduced after the first schema get a legacy default. A
        // stored record missing a core key stays invalid instead of being repaired.
        const value={fullRange:false,playHostAudio:false,optimizeGames:true,
          ipAddressFieldMode:false,sortAppsDescending:false,disableWarnings:false,frameDetails:false,...record.value};
        if(valid(value)){
          const old=OLD_DEFAULT_KBPS[`${value.width}:${value.height}:${value.fps}`];
          if(record.bitrateDefaults===BITRATE_DEFAULTS||old!==value.bitrateKbps)return value;
          const moved={...value,bitrateKbps:Math.round(presetBitrate(`${value.width}:${value.height}`,value.fps)*1000)};
          try{this.storage.setItem(key,JSON.stringify({version:1,bitrateDefaults:BITRATE_DEFAULTS,value:moved}));}catch(_){/* Shown moved anyway. */}
          return moved;
        }
      }
    } catch (_) { /* Invalid/unavailable storage uses this app's defaults. */ }
    return {...defaults};
  }
  save(value) {
    if (!valid(value)||!supported(value)) throw new Error('Invalid or unsupported preferences');
    this.storage.setItem(key,JSON.stringify({version:1,bitrateDefaults:BITRATE_DEFAULTS,value:{...value}}));
  }
}
export function streamRequest(appId,value) {
  if (typeof appId !== 'string' || !appId.length || appId.length > 256 || !valid(value)||!supported(value))
    throw new Error('Invalid stream request');
  const rate=value.refreshRateX100;
  if(rate!==undefined&&(!Number.isInteger(rate)||rate<2000||rate>24000))throw new Error('Invalid stream request');
  return {version:1,type:'start-session',appId,optimizeGames:value.optimizeGames,
    video:{width:value.width,height:value.height,
    ...(value.captureBounds===true?{captureBounds:true}:{}),
    fps:value.fps,codec:value.codec,bitrateKbps:value.bitrateKbps,hdr:value.hdr,fullRange:value.fullRange,
    ...(rate===undefined?{}:{refreshRateX100:rate})},
    audio:{channels:value.audioChannels,playHostAudio:value.playHostAudio}};
}
