// The bridge between the saved Settings, a resolved streaming profile and the stream request of this client.
import test from 'node:test';
import assert from 'node:assert/strict';
import {defaults,streamRequest} from '../platform/webrtc/src/preferences.mjs';
import {createStreamProfiles} from '../platform/webrtc/src/stream-profiles.mjs';
import {globalValues,applyProfile,profileSuffix} from '../platform/webrtc/src/stream-profile-settings.mjs';

const storage=()=>{const data=new Map();return {getItem:key=>data.has(key)?data.get(key):null,setItem:(key,value)=>data.set(key,String(value))};};

test('the Settings values are read in the shape the profile model uses',()=>{
  assert.deepEqual(globalValues({...defaults}),{resolution:'1920:1080',frameRate:'60',bitrate:30,codec:'HEVC',hdr:false,audio:'Stereo'});
  assert.deepEqual(globalValues({...defaults,width:3840,height:2160,fps:30,bitrateKbps:80500,codec:'av1',hdr:true,audioChannels:8}),
    {resolution:'3840:2160',frameRate:'30',bitrate:80.5,codec:'AV1',hdr:true,audio:'71Surround'});
  assert.equal(globalValues({...defaults,audioChannels:6}).audio,'51Surround');
});

test('without a profile the stream settings stay exactly the saved ones',()=>{
  const profiles=createStreamProfiles(storage()),prefs={...defaults,refreshRateX100:5994};
  const effective=profiles.effective('pc-a','7',globalValues(prefs));
  assert.equal(effective.source,'none');
  assert.deepEqual(applyProfile(prefs,effective),prefs);
});

test('a game profile wins over a PC profile field by field and reaches a valid stream request',()=>{
  const profiles=createStreamProfiles(storage());
  assert.equal(profiles.setHost('pc-a',{resolution:'1280:720',bitrate:15,audio:'51Surround'}),true);
  assert.equal(profiles.setGame('pc-a','7',{bitrate:25,codec:'HEVC',hdr:true,frameRate:'30'}),true);
  const prefs={...defaults,refreshRateX100:5994};
  const effective=profiles.effective('pc-a','7',globalValues(prefs));
  const settings=applyProfile(prefs,effective);
  assert.deepEqual([settings.width,settings.height,settings.fps,settings.bitrateKbps,settings.codec,settings.hdr,settings.audioChannels],
    [1280,720,30,25000,'hevc',true,6]);
  assert.equal(settings.refreshRateX100,5994,'the measured display rate is not a profile field');
  assert.equal(settings.rumble,prefs.rumble);
  const request=streamRequest('7',settings);
  assert.deepEqual([request.video.width,request.video.codec,request.video.bitrateKbps,request.audio.channels],[1280,'hevc',25000,6]);
  const other=profiles.effective('pc-a','8',globalValues(prefs));
  assert.deepEqual([other.source,applyProfile(prefs,other).bitrateKbps],['host',15000],'another game gets only the PC profile');
});

test('half-bitrate steps and HDR over H.264 follow the release rules',()=>{
  const profiles=createStreamProfiles(storage());
  profiles.setHost('pc-a',{bitrate:12.5});
  const prefs={...defaults,codec:'h264',hdr:true};
  const effective=profiles.effective('pc-a','1',globalValues(prefs));
  const settings=applyProfile(prefs,effective);
  assert.equal(settings.bitrateKbps,12500);
  assert.equal(settings.hdr,false,'HDR with H.264 starts without HDR');
  assert.deepEqual(effective.notes,['hdr-needs-hevc-or-av1']);
});

test('the start message names the origin, the fields and the notes like the release',()=>{
  const profiles=createStreamProfiles(storage());
  profiles.setGame('pc-a','7',{resolution:'1280:720',bitrate:25});
  const prefs={...defaults,codec:'h264',hdr:true};
  const effective=profiles.effective('pc-a','7',globalValues(prefs));
  assert.equal(profileSuffix(effective),' · Game profile: 720p · 25 Mbps · HDR is off in this profile: it needs HEVC or AV1.');
  profiles.clearGame('pc-a','7');profiles.setHost('pc-a',{codec:'HEVC',audio:'71Surround'});
  assert.equal(profileSuffix(profiles.effective('pc-a','7',globalValues(defaults))),' · PC profile: HEVC · 7.1 Surround Sound');
  assert.equal(profileSuffix(effective,text=>'<'+text+'>'),' · <Game profile>: <720p> · <25 Mbps> · <HDR is off in this profile: it needs HEVC or AV1.>');
});
