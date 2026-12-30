'use strict';
const assert = require('assert');
const fs = require('fs');
const read = path => fs.readFileSync(path, 'utf8');
const core = 'build-tools/webrtc-fixture';
for (const name of ['harness.sh','tv-tests.sh','gateway-acceptance.sh','test.sh'])
  assert(fs.existsSync(core+'/'+name), 'Missing independent WebRTC test tool: '+name);
assert(!fs.existsSync('android-host/app/src/main/AndroidManifest.xml'));
assert(!read('build-tools/run-tests.sh').includes('android-host/'));
assert(read('build-tools/run-tests.sh').includes('run-webrtc-tests.sh'));
assert(read('wasm/index.html').includes('platform/webrtc-bridge.js'));
assert(read('wasm/index.html').includes('platform/webrtc-session.js'));
assert(read('res/config.xml').includes('VibeLightT.VibeLight'));
for(const path of ['console-library','stream-overlay','stream-profile-menu','stream-startup','webrtc-session','menu-translations']) {
  assert(!/android|\bphone\b/i.test(read('wasm/platform/'+path+'.js').replace(/Scan to open the guide on your phone\./g,'')),path+' contains obsolete phone UI');
}
console.log('pc_distribution_test: standalone WebRTC fixture and PC widget PASS');
