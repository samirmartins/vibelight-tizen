// The PC gateway's error sentences are shown on the TV as they arrive: each one needs a row in the TV's menu table.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read=path=>fs.readFileSync(new URL(path,import.meta.url),'utf8');
const rows=new Map(read('../platform/menu-translations.js').split('\n').map(line=>line.trim().replace(/,$/,''))
  .filter(line=>line.startsWith('["')&&line.endsWith('"]')).map(line=>JSON.parse(line)).map(row=>[row[0],row]));
const gateway=['main.cpp','gateway/ApplicationCatalog.cpp','gateway/SessionMessages.cpp',
  'gateway/PeerSignaling.cpp','gateway/SessionMedia.cpp']
  .map(file=>read('../../webrtc-gateway/src/'+file)).join('\n');

// Sentences the gateway writes into a message itself, plus the ones it throws on the way to starting or ending a session.
function sentences(){
  const found=new Set();
  for(const call of gateway.matchAll(/(?:makeError|sendSessionStatus|sendHostSessionStatus)\((?:"(?:[^"\\]|\\.)*"|[^;"])*\)\s*[;)]/g))
    for(const literal of call[0].matchAll(/"((?:[^"\\]|\\.)*)"/g))if(literal[1].includes(' '))found.add(literal[1]);
  for(const thrown of ['A WebRTC session is already active','Moonlight WebRTC Gateway is not paired with Sunshine','Invalid Sunshine application ID',
    'Selected Sunshine application no longer exists','Sunshine /applist no longer contains the requested app ID',
    'Sunshine still reports a running application after cancellation']){
    assert.ok(gateway.includes('"'+thrown+'"'),'still thrown by the gateway: '+thrown);found.add(thrown);
  }
  return [...found];
}

test('every error sentence the gateway sends is in the TV table, in Portuguese and Spanish',()=>{
  const all=sentences();
  assert.ok(all.length>15,'the gateway sentences were not found');
  const missing=all.filter(text=>{const row=rows.get(text);return !row||!row[1]||!row[2]||row[1]===text||row[2]===text;});
  assert.deepEqual(missing,[]);
});

// Deeper failures of a game start travel as the exception text; a changing part is written {0} in the TV table.
function internalSentences(){
  const found=new Set();
  const source=file=>read('../../webrtc-gateway/src/'+file);
  for(const file of ['gateway/GatewayProtocol.cpp','moonlight/control/SunshineHttpClient.cpp','moonlight/control/MoonlightSession.cpp',
    'moonlight/control/SunshineLaunchQuery.cpp','moonlight/control/MoonlightStreamConfiguration.cpp','moonlight/input/MoonlightInputBridgeV2.cpp',
    'webrtc/WebRtcMediaSender.cpp']){
    // Adjacent literals are one sentence in C++; the first argument of ProtocolError is a code, not text.
    for(const thrown of source(file).matchAll(/throw\s+[\w:]*(?:Error|_error|invalid_argument|logic_error|exception)\s*[({]\s*(?:"[\w-]+",\s*)?((?:"(?:[^"\\]|\\.)*"\s*)+)(\+[^;]*)?/g)){
      let text=[...thrown[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(part=>part[1]).join('');
      if(thrown[2])text+=thrown[2].includes('")"')?'{0})':'{0}';
      if(text.includes(' '))found.add(text);
    }
  }
  for(const settings of source('session/StreamSettings.cpp').matchAll(/return "((?:[^"\\]|\\.)* (?:[^"\\]|\\.)*)";/g))found.add(settings[1]);
  return [...found];
}

test('technical errors of a game start are translated on the TV as well',()=>{
  const all=internalSentences();
  assert.ok(all.length>30,'the internal errors were not found: '+all.length);
  assert.deepEqual(all.filter(text=>{const row=rows.get(text);return !row||!row[1]||!row[2]||row[1]===text||row[2]===text;}),[]);
});
