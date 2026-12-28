import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';

test('the distributed bundle initializes an older window without globalThis before networking is constructed',()=>{
  const source=fs.readFileSync(new URL('../platform/webrtc/webrtc-runtime.bundle.js',import.meta.url),'utf8');
  const env={globalThis:undefined,URL,TextEncoder,WebSocket:class {}};
  env.window=env; env.self=env;
  vm.createContext(env);
  vm.runInContext(source,env);
  assert.equal(typeof env.globalThis,'object');
  assert.doesNotThrow(()=>new env.VibeLightWebRtc.NativeWebSocket.NativeWebSocketNetwork());
});
