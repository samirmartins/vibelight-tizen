// Bridge between the saved Settings of this client, a resolved streaming profile and the stream request.
// The profile model is the WASM 4.0.7 one (stream-profiles.mjs); this file only translates field names
// and formats the start message the way index.js of the release does (streamProfileSuffix).
import {describeProfile} from './stream-profile-editor.mjs';

const AUDIO_BY_CHANNELS={2:'Stereo',6:'51Surround',8:'71Surround'};
const CHANNELS_BY_AUDIO={Stereo:2,'51Surround':6,'71Surround':8};

// The Settings values in the shape the profile model resolves against (currentStreamSettings in the release).
export function globalValues(settings){
  return {resolution:`${settings.width}:${settings.height}`,frameRate:String(settings.fps),
    bitrate:settings.bitrateKbps/1000,codec:String(settings.codec).toUpperCase(),hdr:settings.hdr===true,
    audio:AUDIO_BY_CHANNELS[settings.audioChannels]??'Stereo'};
}

// The saved settings with the profile's values on top. Without a profile the same settings are returned,
// so a stream starts exactly as it did before profiles existed.
export function applyProfile(settings,effective){
  if(!effective||effective.source==='none')return settings;
  const values=effective.values,[width,height]=values.resolution.split(':').map(Number);
  return {...settings,width,height,fps:Number(values.frameRate),bitrateKbps:Math.round(values.bitrate*1000),
    codec:String(values.codec).toLowerCase(),hdr:values.hdr===true,audioChannels:CHANNELS_BY_AUDIO[values.audio]??settings.audioChannels};
}

const NOTICES={
  'resolution-over-panel-limit':'This TV cannot show the profile resolution; using the Settings resolution.',
  'hdr-needs-hevc-or-av1':'HDR is off in this profile: it needs HEVC or AV1.'
};
// " · Game profile: 720p · 25 Mbps" after the start message; the origin is the most specific layer.
export function profileSuffix(effective,words=text=>text){
  const parts=describeProfile(effective,words);
  let text=' · '+words(effective.source==='game'?'Game profile':'PC profile')+(parts.length?': '+parts.join(' · '):'');
  for(const note of effective.notes??[])text+=' · '+words(NOTICES[note]??NOTICES['hdr-needs-hevc-or-av1']);
  return text;
}
