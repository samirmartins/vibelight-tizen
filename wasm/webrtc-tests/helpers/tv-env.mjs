// The TV's own scripts (classic scripts with globals, as index.html loads them) run in a VM with the real engine bundle,
// the real WebSocket and a memory localStorage. Only the DOM is a stand-in, and only the parts a test asks for.
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {webcrypto} from 'node:crypto';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const read=name=>fs.readFileSync(path.join(root,name),'utf8');

export class MemoryStorage{
  constructor(initial={}){this.map=new Map(Object.entries(initial));}
  getItem(key){return this.map.has(key)?this.map.get(key):null;}
  setItem(key,value){this.map.set(key,String(value));}
  removeItem(key){this.map.delete(key);}
}

// scripts: file names under wasm/ in load order. globals: extra names the scripts expect.
export function loadTv({scripts=[],globals={},storage=new MemoryStorage()}={}){
  const context={console,setTimeout,clearTimeout,setInterval,clearInterval,queueMicrotask,performance,URL,TextEncoder,TextDecoder,
    WebSocket:globalThis.WebSocket,crypto:webcrypto,localStorage:storage,
    // What a browser's window has and the gameplay input expects: frames and a gamepad list (no pad is plugged in).
    requestAnimationFrame:callback=>setTimeout(()=>callback(performance.now()),16),cancelAnimationFrame:id=>clearTimeout(id),
    navigator:{getGamepads:()=>[]},...globals};
  context.window=context;
  vm.createContext(context);
  vm.runInContext(read('platform/webrtc/webrtc-runtime.bundle.js'),context,{filename:'webrtc-runtime.bundle.js'});
  if (scripts.includes('platform/webrtc-bridge.js')) {
    const settings = 'platform/stream-configuration.js';
    vm.runInContext(read(settings), context, {filename:settings});
  }
  for(const script of scripts)vm.runInContext(read(script),context,{filename:script});
  return {context,storage};
}
