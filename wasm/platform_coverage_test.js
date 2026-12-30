'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function loadPlatform(relPaths, extraGlobals = {}) {
  const ctx = {
    console, setTimeout, clearTimeout, Promise, Object, Array, Number, String, Boolean, Math, JSON, Date, Error, Map, Set,
    ...extraGlobals
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  for (const rel of relPaths) {
    const full = path.resolve(__dirname, 'platform', rel);
    vm.runInContext(fs.readFileSync(full, 'utf8'), ctx, { filename: full });
  }
  return ctx;
}

// 1. HighRefreshMenu (100% of high-refresh-menu.js)
{
  function makeNode(tag) {
    const attrs = {};
    const classes = new Set();
    const node = {
      tagName: tag.toUpperCase(),
      className: '',
      textContent: '',
      children: [],
      classList: {
        add(c) { classes.add(c); },
        contains(c) { return classes.has(c) || node.className.split(/\s+/).includes(c); }
      },
      setAttribute(k, v) { attrs[k] = String(v); },
      getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
      appendChild(child) { child.parentNode = node; node.children.push(child); return child; },
      removeChild(child) { const i = node.children.indexOf(child); if (i >= 0) node.children.splice(i, 1); }
    };
    return node;
  }
  const doc = { createElement(tag) { const n = makeNode(tag); n.ownerDocument = doc; return n; } };
  const ctx = loadPlatform(['high-refresh.js', 'high-refresh-menu.js']);
  const menu = makeNode('ul');
  const item60 = doc.createElement('li');
  item60.setAttribute('data-value', '60');
  item60.textContent = '60 FPS';
  menu.appendChild(item60);
  const button = doc.createElement('button');
  let cur = '60', resetCount = 0;

  // 120 Hz panel with stored=120 -> adds 120 option and selects it
  ctx.HighRefreshMenu.sync({
    document: doc, menu, button, x100: 12000, stored: '120',
    value: () => cur, choose: v => { cur = v; }, onReset: () => { resetCount++; }
  });
  assert.strictEqual(cur, '120');
  assert.strictEqual(menu.children.length, 2);
  assert.strictEqual(button.children.length, 2);

  // 60 Hz panel -> removes 120 option and resets to 60
  ctx.HighRefreshMenu.sync({
    document: doc, menu, button, x100: 6000, stored: '120',
    value: () => cur, choose: v => { cur = v; }, onReset: () => { resetCount++; }
  });
  assert.strictEqual(cur, '60');
  assert.strictEqual(resetCount, 1);
  assert.strictEqual(menu.children.length, 1);
  assert.strictEqual(button.textContent, '60 FPS');

  // Guard paths (null options / missing button / exception safety)
  ctx.HighRefreshMenu.sync(null);
  ctx.HighRefreshMenu.render(null, null);
  ctx.HighRefreshMenu.sync({ document: doc, menu, button, x100: 12000, value() { throw new Error('boom'); } });
}

// 2. common.js (DOMContentLoaded, createWASMModule, attachDefaultListeners, handleMessage, updateStatus)
{
  const listeners = {};
  const listenerHandlers = {};
  const statusField = { innerHTML: '' };
  const appendedScripts = [];
  let loaded = false, attached = false, customMsg = null, defaultMsg = null;
  const ctx = loadPlatform(['common.js'], {
    defaultMessageTypes: { ping: payload => { defaultMsg = payload; } },
    document: {
      addEventListener(ev, fn) { listeners[ev] = fn; },
      getElementById(id) {
        if (id === 'listener') return { addEventListener(ev, fn) { listenerHandlers[ev] = fn; } };
        if (id === 'statusField') return statusField;
        return null;
      },
      createElement(tag) { return { tagName: tag, src: '' }; },
      body: { appendChild(el) { appendedScripts.push(el); } }
    },
    moduleDidLoad() { loaded = true; },
    attachListeners() { attached = true; },
    handleMessage(ev) { customMsg = ev.data; }
  });

  listeners.DOMContentLoaded();
  assert.strictEqual(attached, true);
  assert.strictEqual(appendedScripts[0].src, 'moonlight-wasm.js');
  assert.strictEqual(statusField.innerHTML, 'Page loaded.');
  ctx.Module.onRuntimeInitialized();
  assert.strictEqual(loaded, true);
  assert.strictEqual(statusField.innerHTML, 'RUNNING');
  ctx.Module.onAbort();
  ctx.Module.onExit(0);

  listenerHandlers.message({ data: 'ping:hello' });
  assert.strictEqual(defaultMsg, 'hello');
  listenerHandlers.message({ data: 'other:world' });
  assert.strictEqual(customMsg, 'other:world');
  ctx.window.handleMessage = undefined;
  listenerHandlers.message({ data: { obj: true } });
  ctx.common.updateStatus();
  assert.strictEqual(statusField.innerHTML, 'RUNNING');
}

// 3. remote_controller.js (all keys including editable/form focus, volume, channels, red WASM vs WebRTC, yellow)
{
  const calls = [];
  let activeEl = null;
  let rtcActive = false;
  const tvKey = {
    KEY_UP: 38, KEY_DOWN: 40, KEY_LEFT: 37, KEY_RIGHT: 39,
    KEY_ENTER: 13, KEY_REMOTE_ENTER: 65376, KEY_RETURN: 10009,
    KEY_VOLUME_UP: 447, KEY_VOLUME_DOWN: 448, KEY_VOLUME_MUTE: 449,
    KEY_CHANNEL_UP: 427, KEY_CHANNEL_DOWN: 428, KEY_RED: 403, KEY_YELLOW: 405
  };
  const ctx = loadPlatform(['remote_controller.js'], {
    tvKey,
    isInGame: true,
    document: { get activeElement() { return activeEl; } },
    Navigation: {
      up: () => calls.push('up'), down: () => calls.push('down'),
      left: () => calls.push('left'), right: () => calls.push('right'),
      accept: () => calls.push('accept'), back: () => calls.push('back'),
      press: () => calls.push('press'), switch: () => calls.push('switch')
    },
    tizen: {
      tvaudiocontrol: {
        setVolumeUp: () => calls.push('volUp'),
        setVolumeDown: () => calls.push('volDown'),
        setMute: () => calls.push('mute')
      }
    },
    Module: { stopStream: () => calls.push('wasmStop'), toggleStats: () => calls.push('stats') },
    WebRtcBridge: { streamActive: () => rtcActive, stopWebRtcStream: () => calls.push('rtcStop'), toggleStreamStats:()=>calls.push('rtcStats') }
  });

  function send(keyCode) {
    let prevented = false;
    ctx.remoteControllerHandler({ keyCode, cancelable: true, preventDefault() { prevented = true; } });
    return prevented;
  }
  assert.strictEqual(send(tvKey.KEY_UP), true);
  assert.strictEqual(send(tvKey.KEY_DOWN), true);
  assert.strictEqual(send(tvKey.KEY_LEFT), true);
  assert.strictEqual(send(tvKey.KEY_RIGHT), true);
  assert.strictEqual(send(tvKey.KEY_ENTER), true);
  assert.strictEqual(send(tvKey.KEY_REMOTE_ENTER), true);
  send(tvKey.KEY_RETURN);
  send(tvKey.KEY_VOLUME_UP);
  send(tvKey.KEY_VOLUME_DOWN);
  send(tvKey.KEY_VOLUME_MUTE);
  send(tvKey.KEY_CHANNEL_UP);
  send(tvKey.KEY_CHANNEL_DOWN);
  send(tvKey.KEY_RED);
  send(tvKey.KEY_YELLOW);
  assert.ok(calls.includes('stats'));
  rtcActive = true;
  send(tvKey.KEY_RED);
  send(tvKey.KEY_YELLOW);
  assert.ok(calls.includes('rtcStats'));
  assert.equal(calls.filter(call=>call==='stats').length,1,'WebRTC statistics never call the WASM module');
  send(99999);

  // Editable / form field focus branches
  activeEl = { isContentEditable: true };
  assert.strictEqual(send(tvKey.KEY_UP), false);
  assert.strictEqual(send(tvKey.KEY_ENTER), false);
  activeEl = { tagName: 'TEXTAREA' };
  assert.strictEqual(send(tvKey.KEY_ENTER), false);
  activeEl = { tagName: 'INPUT', type: 'checkbox' };
  assert.strictEqual(send(tvKey.KEY_ENTER), true);
  activeEl = { tagName: 'INPUT', type: 'text' };
  assert.strictEqual(send(tvKey.KEY_ENTER), false);

  assert.ok(calls.includes('wasmStop') && calls.includes('rtcStop') && calls.includes('stats'));
  assert.ok(calls.includes('volUp') && calls.includes('volDown') && calls.includes('mute'));
  assert.ok(calls.includes('press') && calls.includes('switch'));
}

// 4. WebRtcSession (problemWith all 6 fields + settings fallback + busy/disconnected/start/stop/error/terminated)
async function testWebRtcSession() {
  const ctx = loadPlatform(['webrtc-session.js']);
  const defaults = { width: 1920, height: 1080, fps: 60, codec: 'h264', bitrateKbps: 20000, hdr: false, audioChannels: 2 };
  const preferences = {
    defaults,
    streamRequest(appId, s) {
      if (![720, 1080, 1440, 2160].includes(s.height)) throw new Error('res');
      if (![30, 60].includes(s.fps)) throw new Error('fps');
      if (!['h264', 'hevc', 'av1'].includes(s.codec)) throw new Error('codec');
      if (s.bitrateKbps < 500 || s.bitrateKbps > 200000) throw new Error('bitrate');
      if (![2, 6, 8].includes(s.audioChannels)) throw new Error('audio');
      if (s.hdr && s.codec === 'h264') throw new Error('hdr');
    }
  };
  const base = { resolution: '1920:1080', frameRate: '60', codec: 'H264', bitrate: '20', audio: 'Stereo', hdr: false };
  assert.strictEqual(ctx.WebRtcSession.problemWith(base, preferences), null);
  assert.strictEqual(ctx.WebRtcSession.problemWith({ ...base, resolution: '100:100' }, preferences), 'resolution');
  assert.strictEqual(ctx.WebRtcSession.problemWith({ ...base, frameRate: '120' }, preferences), 'frame rate');
  assert.strictEqual(ctx.WebRtcSession.problemWith({ ...base, codec: 'VP9' }, preferences), 'video codec');
  assert.strictEqual(ctx.WebRtcSession.problemWith({ ...base, bitrate: '0' }, preferences), 'bitrate');
  assert.strictEqual(ctx.WebRtcSession.problemWith({ ...base, hdr: true }, preferences), 'HDR');
  assert.strictEqual(ctx.WebRtcSession.problemWith({ ...base, resolution: '1:1', frameRate: '99' }, preferences), 'settings');

  const states = [], errors = [], ended = [];
  let controllerCb = null, lastController = null;
  const runtime = {
    Preferences: preferences,
    SessionController: {
      SessionController: class {
        constructor(gw, media, input, onState, clock, refresh) {
          this.state='idle';
          controllerCb = state=>{this.state=state;onState(state);};
          lastController = this;
          this.refreshRate = refresh.rateX100();
        }
        start() { return Promise.resolve(); }
        disconnect() { return false; }
        dispose() {}
      }
    }
  };
  const video = { hidden: true, srcObject: {}, pause() {} };
  ctx.window._mlDisplayRefreshX100 = 5994;
  const session = ctx.WebRtcSession.create({
    runtime, video, storage: {},
    onState: s => states.push(s),
    onError: (m, p) => errors.push([m, p]),
    onEnded: r => ended.push(r),
    inputFactory: () => ({ stop() {} }),
    mediaFactory: () => ({})
  });

  // Invalid settings
  const rBad = await session.start({ gateway: () => ({ ready: true }), close() {} }, '1', { ...base, frameRate: '120' });
  assert.strictEqual(rBad.status, 'failed');
  assert.strictEqual(rBad.problem, 'frame rate');

  // Disconnected host
  const rDisc = await session.start({ gateway: () => ({ ready: false }), close() {} }, '1', base);
  assert.strictEqual(rDisc.status, 'failed');

  // Successful start -> busy check -> streaming -> stop
  const rOk = await session.start({ gateway: () => ({ ready: true }), close() {} }, '1', base);
  assert.strictEqual(rOk.status, 'started');
  assert.strictEqual(session.active(), true);
  assert.strictEqual(lastController.refreshRate, 5994);
  const rBusy = await session.start({ gateway: () => ({ ready: true }), close() {} }, '1', base);
  assert.strictEqual(rBusy.status, 'busy');
  controllerCb('streaming');
  assert.strictEqual(video.hidden, false);
  lastController.onTerminated();
  controllerCb('idle');
  await new Promise(r => setTimeout(r, 10));
  assert.strictEqual(session.active(), false);
  assert.strictEqual(video.hidden, true);
  assert.strictEqual(ended[0], 'terminated');

  // Start rejection path
  runtime.SessionController.SessionController = class {
    constructor() {}
    start() { return Promise.reject(new Error('offer failed')); }
    disconnect() { return false; }
    dispose() {}
  };
  const rFail = await session.start({ gateway: () => ({ ready: true }), close() {} }, '1', base);
  assert.strictEqual(rFail.status, 'failed');
  assert.strictEqual(rFail.message, 'offer failed');
}

// 5. WebRtcHost edge branches (missing credential, scope cancelled, connect failure, cacheOnly getBoxArt, sendWOL, quitApp)
async function testWebRtcHost() {
  const ctx = loadPlatform(['webrtc-host.js']);
  const mem = new Map();
  const storage = { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)) };
  const fp = 'a'.repeat(64);
  let cred = null, connectImpl = null;
  const runtime = {
    NativeWebSocket: { NativeWebSocketNetwork: class {} },
    GatewayClient: {
      GatewayClient: class {
        connect() { return connectImpl(); }
        close() {}
        listApps() { return Promise.resolve({ sourceId: 's1', apps: [{ id: 'app.a', title: 'App A', running: true }, { id: '', title: 'Bad' }] }); }
        endHostGame() { return Promise.resolve(); }
        artwork() { return Promise.resolve({ available: true, mimeType: 'image/png', data: 'AAAA' }); }
      }
    }
  };
  const host = ctx.WebRtcHost.create({
    runtime, storage,
    trust: { load: () => cred },
    entry: { id: 'dual-1', hostname: 'PC', deviceKind: 'pc', webrtc: { fingerprint: fp, address: '192.168.1.9', port: 8000 } }
  });

  await assert.rejects(() => host.connect(), /no longer holds the credential/);
  await assert.rejects(() => host.getAppListWithCacheFlush(), /Not connected/);
  await assert.rejects(() => host.quitApp(), /Not connected/);
  await assert.rejects(() => host.sendWOL(), /Wake-on-LAN is not available/);

  cred = { host: '192.168.1.9', port: 8000, fingerprint: fp, token: 'b'.repeat(64) };
  connectImpl = () => Promise.reject(Object.assign(new Error('offline'), { code: 'gateway-unreachable' }));
  await assert.rejects(() => host.connect(), err => err.unreachable === true);

  connectImpl = () => Promise.resolve();
  await assert.rejects(() => host.connect({ active: false }), /Menu request cancelled/);

  assert.strictEqual(await host.connect({ active: true }), '192.168.1.9');
  const apps = await host.getAppListWithCacheFlush();
  assert.strictEqual(apps.length, 1);
  assert.strictEqual(host.currentGame, apps[0].id);
  assert.strictEqual((await host.getAppById(apps[0].id)).title, 'App A');
  assert.strictEqual(await host.getBoxArt(apps[0].id), 'data:image/png;base64,AAAA');
  await assert.rejects(() => host.getBoxArt(apps[0].id, null, true), /No cover available/);
  await host.refreshServerInfo();
  await host.quitApp();
  assert.strictEqual(host.currentGame, 0);
  host.close();
}

Promise.all([testWebRtcSession(), testWebRtcHost()]).then(() => {
  // 6. Audio.js worklet activation (SharedArrayBuffer), fallback-to-ScriptProcessor + onaudioprocess, startAudioScheduler, retireAudioGeneration (pure test, zero edit to frozen audio.js)
  return (async () => {
    const workletNodes = [];
    const scriptNodes = [];
    let addModuleShouldFail = false;
    function makeAudioCtx() {
      return {
        state: 'suspended',
        sampleRate: 48000,
        destination: {},
        resume() { this.state = 'running'; return Promise.resolve(); },
        close() { this.state = 'closed'; return Promise.resolve(); },
        audioWorklet: {
          addModule() { return addModuleShouldFail ? Promise.reject(new Error('no worklet')) : Promise.resolve(); }
        },
        createScriptProcessor(size, ins, outs) {
          const sp = {
            bufferSize: size,
            onaudioprocess: null,
            connect() { sp._connected = true; },
            disconnect() { sp._disconnected = true; }
          };
          scriptNodes.push(sp);
          return sp;
        }
      };
    }
    class FakeAudioWorkletNode {
      constructor(ctx, name, opts) {
        this.name = name; this.opts = opts;
        this.port = { postMessage(m) { this._msgs = (this._msgs || []).concat([m]); }, onmessage: null };
        workletNodes.push(this);
      }
      connect() { this._connected = true; }
      disconnect() { this._disconnected = true; }
    }
    const sab = new SharedArrayBuffer(262144);
    const heap32 = new Int32Array(sab);
    const audCtx = loadPlatform(['audio.js'], {
      AudioContext: function() { return makeAudioCtx(); },
      AudioWorkletNode: FakeAudioWorkletNode,
      SharedArrayBuffer, Atomics,
      Float32Array, Int32Array, Int16Array, Uint32Array, ArrayBuffer,
      sendMessage: () => Promise.resolve(),
      snackbarLogLong: () => {},
      Module: {
        HEAPF32: new Float32Array(sab),
        HEAP32: heap32,
        HEAP16: new Int16Array(sab),
        HEAPU32: new Uint32Array(sab)
      }
    });
    // Set generation=1 at controlPtr=256 (_AUD_CTL_GENERATION=2, _AUD_CTL_GATE=17)
    const ctlBase = 256 / 4;
    Atomics.store(heap32, ctlBase + 2, 1); // generation = 1
    Atomics.store(heap32, ctlBase + 17, 0); // gate = 0
    audCtx.window._mlAudioCtx = makeAudioCtx();
    audCtx.configureAudioScheduler(50, 256, 4096, 4096, 2, 48000, 1);
    await new Promise(r => setTimeout(r, 20));
    assert(workletNodes.length >= 1, 'Expected AudioWorkletNode to be activated with SharedArrayBuffer');
    // Trigger worklet error -> failToFallback -> _audActivateFallback (with gate=0)
    workletNodes[0].port.onmessage({ data: { type: 'error' } });
    // Trigger _audActivateFallback with non-zero gate to cover refusal path
    Atomics.store(heap32, ctlBase + 17, 1);
    audCtx.configureAudioScheduler(50, 256, 4096, 4096, 2, 48000, 1);
    await new Promise(r => setTimeout(r, 20));
    // Retire generation + stop
    audCtx.retireAudioGeneration(1);
    audCtx.stopAudioScheduler(true);

    // Fallback when addModule fails -> ScriptProcessor + onaudioprocess
    addModuleShouldFail = true;
    Atomics.store(heap32, ctlBase + 2, 2);
    Atomics.store(heap32, ctlBase + 17, 0);
    audCtx.window._mlAudioCtx = makeAudioCtx();
    audCtx.configureAudioScheduler(50, 256, 4096, 4096, 2, 48000, 2);
    await new Promise(r => setTimeout(r, 20));
    if (scriptNodes.length && typeof scriptNodes[scriptNodes.length - 1].onaudioprocess === 'function') {
      const ch0 = new Float32Array(128), ch1 = new Float32Array(128);
      scriptNodes[scriptNodes.length - 1].onaudioprocess({
        outputBuffer: { numberOfChannels: 2, length: 128, getChannelData: i => (i === 0 ? ch0 : ch1) }
      });
    }
    audCtx.stopAudioScheduler(true);
    // No AudioContext path
    audCtx.window._mlAudioCtx = null;
    Atomics.store(heap32, ctlBase + 2, 3);
    Atomics.store(heap32, ctlBase + 17, 0);
    audCtx.configureAudioScheduler(50, 256, 4096, 4096, 2, 48000, 3);

    // 7. MenuI18n open/close/focusChoice/outside/MutationObserver/connectionDialog/start/stop
    const i18nStore = {};
    let pushedNavView = null;
    let docClickListener = null;
    let capturedObserverCb = null;
    const makeBtn = (id, lang) => {
      const attrs = { 'data-lang': lang, title: 'Settings', 'aria-label': 'Settings' };
      const classes = new Set();
      const b = {
        id, tagName: 'BUTTON', nodeType: 1, textContent: 'Settings', hidden: false,
        style: {}, children: [], childNodes: [],
        classList: {
          add(c) { classes.add(c); }, remove(c) { classes.delete(c); },
          toggle(c, f) { if (f) classes.add(c); else classes.delete(c); }
        },
        setAttribute(k, v) { attrs[k] = String(v); },
        getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
        hasAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k); },
        focus() { b._focused = true; },
        click() { b._clicked = true; },
        contains: () => false,
        closest: () => null,
        getClientRects: () => [],
        addEventListener(ev, fn) { b['_on_' + ev] = fn; },
        removeEventListener() {},
        querySelector: () => ({ src: '', textContent: '' }),
        querySelectorAll: () => []
      };
      return b;
    };
    const langBtns = [makeBtn('language-en', 'en'), makeBtn('language-pt-BR', 'pt-BR'), makeBtn('language-es', 'es')];
    const langMenu = makeBtn('languageMenu', '');
    langMenu.hidden = true;
    langMenu.querySelectorAll = () => langBtns;
    const langBtn = makeBtn('languageBtn', '');
    const langControl = makeBtn('languageControl', '');
    const settingsList = makeBtn('settings-list', '');
    const warningDlg = makeBtn('warningDialog', '');
    const loadingMsg = makeBtn('loadingSpinnerMessage', '');
    const i18nDoc = {
      hidden: false,
      documentElement: { lang: 'en', setAttribute() {} },
      body: { querySelectorAll: () => [], childNodes: [] },
      activeElement: langBtns[0],
      getElementById(id) {
        if (id === 'languageMenu') return langMenu;
        if (id === 'languageBtn') return langBtn;
        if (id === 'languageControl') return langControl;
        if (id === 'settings-list') return settingsList;
        if (id === 'warningDialog') return warningDlg;
        if (id === 'loadingSpinnerMessage') return loadingMsg;
        if (id === 'language-en') return langBtns[0];
        if (id === 'language-pt-BR') return langBtns[1];
        if (id === 'language-es') return langBtns[2];
        if (id === 'languageFlag') return { src: '' };
        if (id === 'languageName') return { textContent: '' };
        return null;
      },
      querySelectorAll: () => [],
      querySelector: () => null,
      addEventListener(ev, fn) {
        if (ev === 'click') docClickListener = fn;
        if (ev === 'DOMContentLoaded') i18nDoc._domReady = fn;
      },
      removeEventListener(ev, fn) { if (ev === 'click' && docClickListener === fn) docClickListener = null; }
    };
    const i18nCtx = loadPlatform(['menu-translations.js', 'menu-i18n.js'], {
      document: i18nDoc,
      navigator: { language: 'en-US' },
      isDialogOpen: false,
      isInGame: false,
      focusElement: () => {},
      ConsoleLibrary: { visible: () => false, focusNav() {} },
      VibeLightThemes: { refreshLabels() {} },
      ControllerIdentity: { refreshPlayers() {} },
      Views: {
        HostsNav: { view: { index: 0, func: () => ['themeBtn', 'languageBtn', 'settingsBtn'] } },
        SettingsNav: { view: { index: 0, func: () => ['goBackBtn', 'themeBtn', 'languageBtn'] } },
        AppsNav: {}
      },
      Navigation: {
        change() {},
        push(v) { pushedNavView = v; },
        pop() { pushedNavView = null; }
      },
      localStorage: { getItem: k => i18nStore[k] || null, setItem: (k, v) => { i18nStore[k] = String(v); } },
      MutationObserver: class {
        constructor(cb) { capturedObserverCb = cb; }
        observe() {}
        disconnect() {}
        takeRecords() { return []; }
      }
    });
    if (i18nDoc._domReady) i18nDoc._domReady();
    i18nCtx.MenuI18n.start();
    // Trigger MutationObserver callback with attributes, characterData, and childList records
    assert(typeof capturedObserverCb === 'function');
    const txtNode = { nodeType: 3, nodeValue: 'Settings', parentNode: warningDlg };
    capturedObserverCb([
      { type: 'attributes', target: langBtn, attributeName: 'title' },
      { type: 'characterData', target: txtNode },
      { type: 'childList', addedNodes: [warningDlg] }
    ]);
    // Open menu via languageBtn.onclick, navigate via pushed view, choose language, reopen via openSettings and close via outside click
    langBtn.onclick();
    assert(pushedNavView !== null, 'Expected MenuI18n open to push a navigation view');
    pushedNavView.enter();
    pushedNavView.down();
    pushedNavView.up();
    pushedNavView.switch();
    pushedNavView.accept();
    i18nCtx.MenuI18n.openSettings();
    if (docClickListener) docClickListener({ target: makeBtn('outside', '') });
    langBtns[1].onclick();
    i18nCtx.MenuI18n.connectionDialog();
    i18nCtx.MenuI18n.stop();

    // 8. Gamepad.js Controller polling, connect/disconnect, button/axis diffing (pure test, zero edit to frozen gamepad.js)
    const winListeners = {};
    const dispatched = [];
    let intervalFn = null;
    let fakePads = [{
      index: 0, connected: true,
      buttons: [{ value: 0, pressed: false }, { value: 0, pressed: false }],
      axes: [0, 0]
    }];
    const gpCtx = loadPlatform(['gamepad.js'], {
      navigator: { getGamepads: () => fakePads },
      LibraryNavigation: { disconnect() {}, reset() {} },
      CustomEvent: function(type, opts) { this.type = type; this.detail = opts && opts.detail; },
      setInterval: fn => { intervalFn = fn; return 42; },
      clearInterval: () => { intervalFn = null; },
      addEventListener(ev, fn) { (winListeners[ev] = winListeners[ev] || []).push(fn); },
      removeEventListener() {},
      dispatchEvent(ev) { dispatched.push(ev); }
    });
    const ctrl = vm.runInContext('Controller', gpCtx);
    ctrl.startWatching();
    assert(typeof intervalFn === 'function');
    // Change button 0 pressed + axis 0 value
    fakePads[0].buttons[0] = { value: 1, pressed: true };
    fakePads[0].axes[0] = 0.75;
    intervalFn();
    assert(dispatched.some(e => e.type === 'gamepadinputchanged' && e.detail.changes.length === 2));
    // Change button count (triggers layout reset branch)
    fakePads[0].buttons = [{ value: 0, pressed: false }];
    intervalFn();
    // Connect new pad via event + disconnect
    if (winListeners.gamepadconnected) winListeners.gamepadconnected.forEach(fn => fn({ gamepad: { index: 1, connected: true, buttons: [{ value: 0, pressed: false }], axes: [0] } }));
    if (winListeners.gamepaddisconnected) winListeners.gamepaddisconnected.forEach(fn => fn({ gamepad: { index: 1 } }));
    ctrl.stopWatching();

    // 9. menu-tools.js openUtilityDialog & closeUtilityDialog
    {
      const dlgNodes = {};
      const makeDlg = id => {
        const d = {
          id, open: false, disabled: false, value: '', textContent: '',
          parentElement: { style: { display: 'none' } },
          showModal() { d.open = true; },
          close() { d.open = false; },
          click() { d._clicked = true; }
        };
        dlgNodes[id] = d;
        return d;
      };
      makeDlg('diagnosisDialog');
      makeDlg('closeDiagBtn');
      let navCurrent = false;
      const mtCtx = loadPlatform(['menu-tools.js'], {
        isDialogOpen: false, isInGame: false,
        Views: { UtilityDialog: { controls: [], closeId: '' } },
        Navigation: { push() { navCurrent = true; }, pop() { navCurrent = false; }, isCurrent: () => navCurrent },
        MenuDialogs: { prepare() {} },
        document: { hidden: false, getElementById: id => dlgNodes[id] || null }
      });
      mtCtx.openUtilityDialog('diagnosisDialog', ['closeDiagBtn'], 'closeDiagBtn', 'openerBtn');
      assert.strictEqual(dlgNodes.diagnosisDialog.open, true);
      dlgNodes.diagnosisDialog.oncancel({ preventDefault() {} });
      assert.strictEqual(dlgNodes.closeDiagBtn._clicked, true);
      mtCtx.closeUtilityDialog('diagnosisDialog');
      assert.strictEqual(dlgNodes.diagnosisDialog.open, false);
    }

    // 10. controller-identity.js navGuideDialogText hint creation + visibilitychange
    {
      const byId = {};
      const makeEl = (tag, id) => {
        const attrs = {};
        const n = {
          tagName: tag.toUpperCase(), id: id || '', className: '', textContent: '', children: [],
          setAttribute(k, v) { attrs[k] = String(v); },
          getAttribute(k) { return attrs[k] || null; },
          appendChild(c) { n.children.push(c); if (c.id) byId[c.id] = c; return c; }
        };
        if (id) byId[id] = n;
        return n;
      };
      makeEl('ul', 'navGuideDialogText');
      makeEl('span', 'navGuideFamily');
      let visCb = null;
      const ciCtx = loadPlatform(['controller-rules.js','controller-identity.js'], {
        navigator: { getGamepads: () => [{ index: 0, connected: true, id: 'DualSense Wireless Controller (054c:0ce6)' }] },
        addEventListener() {},
        document: {
          hidden: false,
          getElementById: id => byId[id] || null,
          createElement: tag => makeEl(tag, ''),
          querySelectorAll: () => [],
          addEventListener(ev, fn) { if (ev === 'visibilitychange') visCb = fn; }
        }
      });
      if (visCb) visCb();
      ciCtx.ControllerIdentity.localizeGuide();
      assert(byId.navGuideInGameHint, 'Expected navGuideInGameHint created');
      assert.strictEqual(ciCtx.ControllerIdentity.familyName('unknown'), 'Gamepad');
    }

    // 11. messages.js sendMessage (sync resolve/reject + async resolve/reject), SessionDiagnostics, TransientMsg, Mouse emulation, fullscreen
    {
      const snacks = [];
      let diagSampled = '';
      let lastId = null;
      const msgCtx = loadPlatform(['messages.js'], {
        $: () => ({ addClass() {}, removeClass() {}, hide() {}, show() {}, css() {}, text() {}, focus() {}, on() {}, off() {} }),
        fullscreenWasmModule() {},
        SessionDiagnostics: { sample(s) { diagSampled = s; }, event() {}, connected() {} },
        snackbarLog: m => snacks.push(m),
        snackbarLogLong: m => snacks.push(m),
        showAppsMode() {},
        stopAudioScheduler() {},
        stopPerformanceStatsPolling() {},
        stopDisplayRefreshEstimator() {},
        stopGamepadPolling() {},
        StreamStartup: { hide() {}, stage() {}, finish() {} },
        startPerformanceStatsPolling() {},
        startDisplayRefreshEstimator() {},
        startGamepadPolling() {},
        StreamSession: { reset() {}, active: () => true }
      });
      vm.runInContext(`
        SyncFunctions.syncOk = function() { return { type: 'resolve', ret: 'ok' }; };
        SyncFunctions.syncFail = function() { return { type: 'reject', ret: 'nope' }; };
        AsyncFunctions.asyncOk = function(id) { globalThis._lastAsyncId = id; };
      `, msgCtx);
      assert.strictEqual(await msgCtx.sendMessage('syncOk', []), 'ok');
      await assert.rejects(() => msgCtx.sendMessage('syncFail', []), /nope/);
      const p = msgCtx.sendMessage('asyncOk', ['a']);
      if (typeof msgCtx.handlePromiseMessage === 'function') {
        msgCtx.handlePromiseMessage(msgCtx._lastAsyncId, 'resolve', 'pong');
        assert.strictEqual(await p, 'pong');
      }
      msgCtx.handleMessage('DiagStat: fps=60');
      msgCtx.handleMessage('TransientMsg: Hello TV');
      msgCtx.handleMessage('MouseEmulation: activated');
      msgCtx.handleMessage('MouseEmulation: deactivated');
      msgCtx.handleMessage('Connection Established');
      assert(snacks.length >= 1);
    }

    console.log('platform_coverage_test: HighRefreshMenu, common, remote_controller, WebRtcSession, WebRtcHost, audio, MenuI18n, Controller, MenuTools, ControllerIdentity, and messages PASS');
  })();
});
