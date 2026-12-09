// TV remote control keys, ported from WASM 4.0.7: the key table (res/platform.js), the keys the app asks the TV for
// (initSamsungKeys) and what each key does (platform/remote_controller.js), GPL-3.0.
//
// Local differences: an ES module whose collaborators are passed in (navigation, the TV audio control, the stream
// actions, the "is a text field focused" test) instead of classic-script globals.

// Dictionary of key codes (Samsung: https://developer.samsung.com/smarttv/develop/guides/user-interaction/remote-control.html).
export const TV_KEY=Object.freeze({
  KEY_0:48,KEY_1:49,KEY_2:50,KEY_3:51,KEY_4:52,KEY_5:53,KEY_6:54,KEY_7:55,KEY_8:56,KEY_9:57,KEY_MINUS:189,
  KEY_LEFT:37,KEY_UP:38,KEY_RIGHT:39,KEY_DOWN:40,KEY_ENTER:13,KEY_REMOTE_ENTER:32,KEY_RETURN:10009,KEY_MENU:18,
  KEY_TOOLS:10135,KEY_INFO:457,KEY_SOURCE:10072,KEY_EXIT:10182,KEY_CAPTION:10221,KEY_MANUAL:10146,KEY_3D:10199,
  KEY_EXTRA:10253,KEY_PICTURE_SIZE:10140,KEY_SOCCER:10228,KEY_TELETEXT:10200,KEY_MTS:10195,KEY_SEARCH:10225,
  KEY_GUIDE:458,KEY_RED:403,KEY_GREEN:404,KEY_YELLOW:405,KEY_BLUE:406,KEY_PLAY_PAUSE:10252,KEY_REWIND:412,
  KEY_FAST_FORWARD:417,KEY_PLAY:415,KEY_PAUSE:19,KEY_STOP:413,KEY_RECORD:416,KEY_TRACK_PREVIOUS:10232,
  KEY_TRACK_NEXT:10233,KEY_VOLUME_UP:447,KEY_VOLUME_DOWN:448,KEY_VOLUME_MUTE:449,KEY_CHANNEL_UP:427,
  KEY_CHANNEL_DOWN:428,KEY_CHANNEL_LIST:10073,KEY_PREVIOUS_CHANNEL:10190,
});

// The TV only delivers these to an app that registered them (F5 SmartHub and F8-F10 volume stay with the TV).
export const REGISTERED_KEYS=Object.freeze(['ColorF0Red','ColorF1Green','ColorF2Yellow','ColorF3Blue','Source',
  'ChannelList','ChannelDown','ChannelUp']);

export function registerTvKeys(scope=globalThis){
  const device=scope.tizen&&scope.tizen.tvinputdevice;
  if(!device||typeof device.registerKey!=='function')return 0;
  let registered=0;
  for(const name of REGISTERED_KEYS){
    try{device.registerKey(name);registered++;}catch(e){/* A key this TV does not have. */}
  }
  return registered;
}

export function remoteControllerHandler(event,{navigation,audio,stream,isInGame=()=>false,editable=()=>false}){
  switch(event.keyCode){
    case TV_KEY.KEY_UP:navigation.up();break;
    case TV_KEY.KEY_DOWN:navigation.down();break;
    case TV_KEY.KEY_LEFT:navigation.left();break;
    case TV_KEY.KEY_RIGHT:navigation.right();break;
    case TV_KEY.KEY_ENTER:
    case TV_KEY.KEY_REMOTE_ENTER:
      // Select the current item. The app has acted, so the browser must not also click
      // whatever holds focus after the handler (double activation).
      navigation.accept();
      if(event.cancelable&&!editable())event.preventDefault();
      break;
    case TV_KEY.KEY_RETURN:navigation.back();break;
    case TV_KEY.KEY_VOLUME_UP:audio.setVolumeUp();break;
    case TV_KEY.KEY_VOLUME_DOWN:audio.setVolumeDown();break;
    case TV_KEY.KEY_VOLUME_MUTE:audio.setMute();break;
    case TV_KEY.KEY_CHANNEL_UP:navigation.press();break;
    case TV_KEY.KEY_CHANNEL_DOWN:navigation.switch();break;
    case TV_KEY.KEY_RED:
      // Terminate the connection
      if(isInGame()===true)stream.stopStream();
      break;
    case TV_KEY.KEY_YELLOW:
      // Toggle the performance statistics overlay
      if(isInGame()===true)stream.toggleStats();
      break;
    default:break;
  }
}
