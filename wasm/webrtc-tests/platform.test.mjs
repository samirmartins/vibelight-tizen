import test from 'node:test';
import assert from 'node:assert/strict';
import {isBackKey,exitCurrentApplication} from '../platform/webrtc/src/tv-platform.mjs';

test('TV Return and Escape use one shared back policy, not gamepad or text Backspace',()=>{
  for(const event of [{key:'Escape'},{key:'GoBack'},{key:'BrowserBack'},{key:'10009'},{key:'Unidentified',keyCode:10009}])
    assert.equal(isBackKey(event),true);
  for(const event of [{key:'Backspace'},{key:'Enter'},{key:'b'},{key:'Exit',keyCode:10182}])
    assert.equal(isBackKey(event),false);
});
test('native exit validates API before cleanup and only exits the current app',()=>{
  const calls=[],app={exit(){assert.equal(this,app);calls.push('exit');}},api={getCurrentApplication(){assert.equal(this,api);calls.push('current');return app;}};
  exitCurrentApplication(()=>calls.push('cleanup'),{tizen:{application:api}});
  assert.deepEqual(calls,['current','cleanup','exit']);
});
test('missing or denied native API preserves the caller before cleanup, without browser fallback',()=>{
  let cleaned=0,closed=0;
  for(const scope of [{},{tizen:{application:{}}},{tizen:{application:{getCurrentApplication:()=>({})}}},
      {tizen:{application:{getCurrentApplication(){throw Error('private details');}}}}]){
    scope.close=()=>closed++;
    assert.throws(()=>exitCurrentApplication(()=>cleaned++,scope));
  }
  assert.equal(cleaned,0);assert.equal(closed,0);
});
test('native exit failure propagates so the menu can recover after cleanup',()=>{
  let cleaned=0;
  assert.throws(()=>exitCurrentApplication(()=>cleaned++,{tizen:{application:{getCurrentApplication:()=>({exit(){throw Error('denied');}})}}}));
  assert.equal(cleaned,1);
});
