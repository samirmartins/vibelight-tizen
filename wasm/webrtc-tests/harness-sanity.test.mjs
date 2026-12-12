// Gate of the oracle: the TV's real pairing and connection code works against the phone-side host, nothing mocked.
import test from 'node:test';
import assert from 'node:assert/strict';
import {PairingController} from '../platform/webrtc/src/pairing-controller.mjs';
import {GatewayClient} from '../platform/webrtc/src/gateway-client.mjs';
import {NativeWebSocketNetwork} from '../platform/webrtc/src/native-websocket.mjs';
import {TrustStore} from '../platform/webrtc/src/trust-store.mjs';
import {harnessAvailable,startHarness} from './helpers/harness.mjs';

class Storage{constructor(){this.value=null;}getItem(){return this.value;}setItem(_,value){this.value=value;}}

test('the real TV client pairs with the harness host and connects with what it was given',{skip:!harnessAvailable&&'needs the android-host/core harness'},async()=>{
  const host=await startHarness();
  try{
    await host.send('open-pairing');await host.send('auto approve');
    const store=new TrustStore(new Storage());
    const pairing=new PairingController(new NativeWebSocketNetwork(),store,()=>true);
    const candidate=await pairing.probe('127.0.0.1',host.port);
    const trusted=await pairing.confirm();
    assert.deepEqual(store.load(candidate.fingerprint),trusted);
    const gateway=new GatewayClient(new NativeWebSocketNetwork());
    const status=await gateway.connect(trusted);
    assert.equal(status.deviceKind,'android');
    const apps=await gateway.listApps();
    assert.deepEqual(apps.apps.map(a=>a.id),['1','com.game']);
    gateway.close();
  }finally{await host.stop();}
});
