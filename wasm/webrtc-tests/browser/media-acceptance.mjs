// Drives a real Chromium (remote debugging on VL_CHROME_PORT) through the page that runs the TV's engine against the gateway:
// picture and sound must really arrive. Needs a running gateway (VL_GATEWAY_PORT) and the browser; skips otherwise.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';

const here=path.dirname(fileURLToPath(import.meta.url)),wasm=path.resolve(here,'../..');
const gatewayPort=Number(process.env.VL_GATEWAY_PORT||0),chromePort=Number(process.env.VL_CHROME_PORT||0);
const skip=(!gatewayPort||!chromePort)&&'needs a gateway and a Chromium with remote debugging (build-tools/webrtc-fixture/gateway-acceptance.sh)';

function serve(){
  const files={'/':['media-page.html','text/html'],'/page.js':['media-page.js','text/javascript'],'/bundle.js':['../../platform/webrtc/webrtc-runtime.bundle.js','text/javascript']};
  const server=http.createServer((req,res)=>{
    const entry=files[req.url.split('?')[0]];
    if(!entry){res.writeHead(404).end();return;}
    res.writeHead(200,{'content-type':entry[1]}).end(fs.readFileSync(path.join(here,entry[0])));
  });
  return new Promise(resolve=>server.listen(0,'127.0.0.1',()=>resolve(server)));
}

// The smallest CDP client that does the job: open a page, evaluate, read the result.
async function cdp(){
  const target=await (await fetch(`http://127.0.0.1:${chromePort}/json/new?about:blank`,{method:'PUT'})).json();
  const socket=new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok,bad)=>{socket.onopen=ok;socket.onerror=bad;});
  let id=0;const waiting=new Map();
  socket.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&waiting.has(m.id)){waiting.get(m.id)(m);waiting.delete(m.id);}};
  const send=(method,params={})=>new Promise(resolve=>{const n=++id;waiting.set(n,resolve);socket.send(JSON.stringify({id:n,method,params}));});
  return {send,close:async()=>{socket.close();await fetch(`http://127.0.0.1:${chromePort}/json/close/${target.id}`).catch(()=>{});}};
}

test('a real browser pairs with the gateway and receives its picture and sound',{skip,timeout:120000},async()=>{
  const server=await serve(),port=server.address().port,page=await cdp();
  try{
    await page.send('Page.enable');
    await page.send('Page.navigate',{url:`http://127.0.0.1:${port}/?port=${gatewayPort}`});
    let result=null;
    for(let i=0;i<110&&!result;i++){
      await new Promise(r=>setTimeout(r,1000));
      const r=await page.send('Runtime.evaluate',{expression:'JSON.stringify(window.__result||null)',returnByValue:true});
      result=JSON.parse(r.result?.result?.value||'null');
    }
    assert.ok(result,'the page never reported');
    assert.equal(result.failure,undefined,JSON.stringify(result));
    assert.ok(result.log.some(l=>l.endsWith('video:playing')),'the video started playing: '+JSON.stringify(result));
    assert.ok(result.log.some(l=>l.endsWith('gateway:offer')),'the gateway offered media');
    assert.deepEqual(result.errors,[],JSON.stringify(result));
    assert.ok(result.tracks.some(t=>t.startsWith('video:'))&&result.tracks.some(t=>t.startsWith('audio:')),'both tracks arrived: '+result.tracks);
    assert.ok(result.videoWidth>0&&result.videoHeight>0,'the video has a size: '+JSON.stringify(result));
    assert.ok(result.framesDecoded>0&&result.videoPackets>0,'frames were decoded: '+JSON.stringify(result));
    assert.ok(result.audioPackets>0,'sound packets arrived: '+JSON.stringify(result));
  }finally{await page.close();server.close();}
});
