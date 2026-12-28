'use strict';
const fs=require('fs'),assert=require('assert');
for(const [source,target] of [
  ['LICENSE','wasm/static/res/vibelight-license.txt'],
  ['THIRD_PARTY_NOTICES_WEBRTC.md','wasm/static/res/vibelight-third-party-notices.txt']
]){
  assert(fs.existsSync(target),target+' must be installed as a TV resource');
  assert(fs.readFileSync(target).equals(fs.readFileSync(source)),target+' must match the canonical notice');
}
console.log('packaged_notices_test: canonical license and attribution included in TV resources PASS');
