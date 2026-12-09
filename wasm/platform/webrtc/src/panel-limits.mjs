// What the TV panel can show, ported from WASM 4.0.7 platform/index.js (the maxSupportedWidth block, GPL-3.0).
// 8K panels allow 7680, 4K panels 3840, a panel that reports 1440p allows 2560, anything else 1920.
//
// Local difference: without Samsung's product API (a browser, a test) nothing is known, so there is no limit (null).
export function panelLimits(scope=globalThis){
  const info=scope.webapis&&scope.webapis.productinfo;
  if(!info)return {maxWidth:null,maxHeight:null,is4kPanel:false,is8kPanel:false};
  let is4kPanel=false,is8kPanel=false;
  try{
    is4kPanel=typeof info.isUdPanelSupported==='function'&&!!info.isUdPanelSupported();
    is8kPanel=typeof info.is8KPanelSupported==='function'&&!!info.is8KPanelSupported();
  }catch(e){/* Unknown panel: the smallest limit below applies. */}
  let maxWidth=1920,maxHeight=1080;
  try{
    if(is8kPanel){maxWidth=7680;maxHeight=4320;}
    else if(is4kPanel){maxWidth=3840;maxHeight=2160;}
    else if(scope.screen&&(scope.screen.width>=2560||scope.screen.height>=1440)){maxWidth=2560;maxHeight=1440;}
  }catch(e){/* Keep the 1080p limit. */}
  return {maxWidth,maxHeight,is4kPanel,is8kPanel};
}
