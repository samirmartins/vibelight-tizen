'use strict';
const assert = require('assert');
const loadIndexApp = require('./fixtures/index-app.cjs');

function makeNode(id = '', tag = 'DIV') {
  const classes = new Set();
  const attrs = {};
  const data = {};
  const listeners = {};
  const node = {
    id, tagName: tag, nodeType: 1, value: '192.0.2.10', checked: true, disabled: false, open: false,
    innerHTML: '', textContent: '', className: '', style: {}, children: [], options: [],
    dataset: data,
    MaterialSwitch: {
      on() { node.checked = true; }, off() { node.checked = false; },
      enable() { node.disabled = false; }, disable() { node.disabled = true; }
    },
    MaterialSlider: { change() {} },
    MaterialSnackbar: { showSnackbar(o) { node._lastSnack = o; } },
    classList: {
      add(...cs) { cs.forEach(c => classes.add(c)); },
      remove(...cs) { cs.forEach(c => classes.delete(c)); },
      toggle(c, f) { if (f === undefined) { if (classes.has(c)) classes.delete(c); else classes.add(c); } else if (f) classes.add(c); else classes.delete(c); },
      contains(c) { return classes.has(c); }
    },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
    removeAttribute(k) { delete attrs[k]; },
    addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
    removeEventListener(ev, fn) { listeners[ev] = (listeners[ev] || []).filter(x => x !== fn); },
    dispatchEvent(ev) { (listeners[ev.type] || []).forEach(fn => fn(ev)); },
    appendChild(c) { c.parentNode = node; node.children.push(c); return c; },
    removeChild(c) { const i = node.children.indexOf(c); if (i >= 0) node.children.splice(i, 1); },
    insertBefore(c) { node.children.unshift(c); return c; },
    remove() {},
    showModal() { node.open = true; },
    close() { node.open = false; },
    focus() {}, blur() {}, click() {},
    querySelector(sel) { return makeNode(sel); },
    querySelectorAll() { return []; },
    closest() { return null; }
  };
  return node;
}

function fixture() {
  const nodes = new Map();
  function getNode(key) {
    if (!nodes.has(key)) nodes.set(key, makeNode(key));
    return nodes.get(key);
  }

  const dataStore = {
    '#selectResolution': { value: '1920:1080' },
    '#selectFramerate': { value: '60' },
    '#selectCodec': { value: 'H264' },
    '#selectAudio': { value: 'Stereo' },
    '#bitrateSlider': { val: '30' },
    '#jitterSlider': { val: '100' }
  };

  const jqHandlers = new Map();
  function makeJq(sel) {
    const key = typeof sel === 'string' ? sel : (sel && sel.id ? '#' + sel.id : '');
    const n = getNode(key || 'anon');
    const q = {
      0: n, length: 1,
      data(k, v) {
        if (v !== undefined) { (dataStore[key] = dataStore[key] || {})[k] = v; return q; }
        return (dataStore[key] && dataStore[key][k]) || (k === 'value' ? '1920:1080' : '');
      },
      val(v) {
        if (v !== undefined) { (dataStore[key] = dataStore[key] || {}).val = String(v); return q; }
        return (dataStore[key] && dataStore[key].val) || '30';
      },
      is(s) { return s === ':checked' ? true : false; },
      prop(name) { return key === '#ipAddressFieldModeSwitch' && name === 'checked' ? false : q; },
      text(v) { return v !== undefined ? q : (n._txt || n.textContent || '1080p'); },
      html() { return q; },
      css() { return q; },
      attr() { return q; },
      addClass() { return q; },
      removeClass() { return q; },
      toggleClass() { return q; },
      hasClass() { return false; },
      show() { return q; },
      hide() { return q; },
      empty() { return q; },
      append() { return q; },
      appendTo() { return q; },
      prepend() { return q; },
      before() { return q; },
      after() { return q; },
      remove() { return q; },
      on(ev, fn) {
        if (typeof fn === 'function') {
          const k = key + '|' + ev;
          jqHandlers.set(k, fn);
        }
        return q;
      },
      off() { return q; },
      one(ev, fn) { if (typeof fn === 'function') jqHandlers.set(key + '|' + ev, fn); return q; },
      click(fn) { if (typeof fn === 'function') jqHandlers.set(key + '|click', fn); return q; },
      focus() { return q; },
      resize() { return q; },
      trigger(ev) {
        const fn = jqHandlers.get(key + '|' + ev);
        if (fn) { fn({ target: n, currentTarget: n, preventDefault() {}, stopPropagation() {} }); }
        return q;
      },
      children() { return q; },
      not() { return q; },
      find() { return q; },
      clone() { return q; },
      filter() { return q; },
      first() { return q; },
      eq() { return q; },
      get() { return n; },
      closest() { return q; },
      each(fn) {
        if (typeof fn === 'function') {
          const items = key.includes('videoResolutionMenu')
            ? [{ _val: '1920:1080', _txt: '1080p' }, { _val: '3840:2160', _txt: '4K' }]
            : key.includes('audioConfigMenu')
            ? [{ _val: 'Stereo', _txt: 'Stereo' }]
            : key.includes('videoCodecMenu')
            ? [{ _val: 'HEVC', _txt: 'HEVC' }, { _val: 'H264', _txt: 'H264' }]
            : [n];
          items.forEach((it, idx) => {
            if (it._val) { dataStore['#' + (it.id || it._val)] = { value: it._val }; it.id = it._val; }
            fn.call(it, idx, it);
          });
        }
        return q;
      },
      parent() { return q; }
    };
    return q;
  }

  const stored = {};
  const navLog = [], keyboard = [], opened = [];
  function remoteControllerHandler() {}
  const app = loadIndexApp({
    $: makeJq,
    remoteControllerHandler,
    platformOnLoad(handler) { assert.strictEqual(handler.onKeydownListener, remoteControllerHandler); opened.push('keys'); },
    location: { reload() { opened.push('reload'); } },
    GuideHelp: { open() { opened.push('guide'); } },
    ControllerMappingMenu: { open() { opened.push('mapping'); } },
    localStorage: { getItem: k => stored[k] || null, setItem: (k, v) => { stored[k] = String(v); }, removeItem: k => { delete stored[k]; } },
    document: {
      getElementById: id => getNode('#' + id),
      querySelector: sel => getNode(sel),
      querySelectorAll: sel => sel.includes('settings-category') ? [getNode('.settings-category')] : [],
      createElement: tag => makeNode('', tag.toUpperCase()),
      activeElement: makeNode('active'),
      body: makeNode('body', 'BODY')
    },
    Navigation: {
      start() { navLog.push('start'); }, stop() { navLog.push('stop'); },
      push(v) { navLog.push('push'); }, pop() { navLog.push('pop'); },
      change() { navLog.push('change'); }, switch() { navLog.push('switch'); },
      isCurrent: () => false
    },
    Views: {
      Hosts: { view: { index: 0, reset() { this.index = 0; } } }, Apps: {}, Settings: {}, AddHostDialog: {}, PairingDialog: {},
      HostMenuDialog: {}, HostDetailsDialog: {}, DeleteHostDialog: {}, DeleteAllHostsDialog: {},
      DeleteAllProfilesDialog: {}, RestoreDefaultsDialog: {}, WarningDialog: {}, RestartAppDialog: {},
      RequiredRestartAppDialog: {}, ExitAppDialog: {}, NavigationGuideDialog: {}, QuitAppDialog: {},
      DualPairingDialog: {}
    },
    ConsoleLibrary: {
      back() { opened.push('back'); }, hide() {}, showHomeButton() {}, ready() {}, suspend() {}, open: () => Promise.resolve(),
      visible: () => false, setHost() {}, refresh() {}, onHostRemoved() {}, settings() {}, close() {}
    },
    MenuDialogs: { prepare() {}, open() {}, close() {} },
    MenuI18n: { openSettings() { opened.push('language'); }, text: s => s, apply() {}, refresh() {} },
    VibeLightThemes: { openLayoutSettings() { opened.push('layout'); }, openSettings() { opened.push('theme'); }, apply() {}, reset() {} },
    StreamProfiles: { forgetHost() {}, clearAll() {}, effective: () => null, list: () => [], count: () => ({ hosts: 1, games: 2 }) },
    StreamOverlay: { hide() {}, show() {}, close() {} },
    SessionDiagnostics: loadIndexApp.chain(),
    DiagnosticView: { refresh() {} },
    WakeHost: loadIndexApp.chain(),
    Controller: { startWatching() {}, stopWatching() {} },
    LibraryNavigation: { reset() {} },
    HighRefresh: { RATE: '120', supported: x => x >= 11000, recover: (s, v) => ({ value: v || '60', recovered: false }), clear() {} },
    HighRefreshMenu: { sync() {}, render() {} },
    WebRtcBridge: {
      enabled: () => false, decorateHostCard() {}, renderStoredWebRtcHosts() {},
      extraHostMenuActions: () => [], onWasmHostRemoved() {}, onAllHostsRemoved() {},
      applySettingsModeBadges() {}, streamActive: () => false
    },
    TransportRouter: { current: () => 'wasm', modeForHost: () => 'wasm' },
    componentHandler: { upgradeElement() {}, upgradeDom() {} },
    tizen: {
      application: {
        getAppInfo: () => ({ id: 'VibeLightT.VibeLight', name: 'VibeLight', version: '5.0.2' }),
        getCurrentApplication: () => ({ exit() {} })
      },
      systeminfo: { getCapability: () => '9.0' }
    },
    Module: {
      sendKeyboardEvent(...args) { keyboard.push(args); },
      stopStream() {}, toggleStats() {}, wakeOnLan() {},
      pair: () => Promise.resolve(true)
    },
    setTimeout: fn => 1,
    clearTimeout() {},
    closeActiveVisibleMenu() {},
    stopSubnetScanner() {},
    stopAudioScheduler() {},
    startAudioScheduler() {},
    stopPerformanceStatsPolling() {},
    startPerformanceStatsPolling() {},
    startDisplayRefreshEstimator() {},
    stopDisplayRefreshEstimator() {},
    startGamepadPolling() {},
    stopGamepadPolling() {},
    updateGamepads() {},
    setMouseEmulation() {},
    StreamStartup: { hide() {}, show() {}, active: () => false, stage() {}, cover() {} },
    StreamSession: { reset() {}, active: () => false },
    normalizeWakeMac: s => s,
    validWakeMac: () => true,
    MenuTools: { isMacAddress: () => true, normalizeMac: s => s },
    storeData(k, v, cb) { stored[k] = v; if (cb) cb(true); }
  });
  return {app, getNode, dataStore, makeJq, jqHandlers, keyboard, opened};
}
const {app, getNode, dataStore, makeJq, jqHandlers, keyboard, opened} = fixture();

// 1. Address / Port parsing & validation
assert.strictEqual(app.isValidPort(47989), true);
assert.strictEqual(app.isValidPort(0), false);
assert.strictEqual(app.isValidPort(70000), false);
assert.strictEqual(app.isValidHostAddress('192.0.2.10'), true);
assert.strictEqual(app.isValidHostAddress('gaming-pc.local'), true);
assert.strictEqual(app.isValidHostAddress(''), false);
assert.strictEqual(app.isPotentialAddressWithOptionalPort('192.0.2.10:47989'), true);
assert.strictEqual(app.isPotentialAddressWithOptionalPort('[fd12:3456::1]:47989'), true);
assert.strictEqual(typeof app.isPotentialAddressWithOptionalPort(''), 'boolean');
assert.deepEqual(app.parseHostAndPortInput('192.0.2.10:47989'), { valid: true, addr: '192.0.2.10', port: 47989 });
assert.deepEqual(app.parseHostAndPortInput('[fd12:3456::1]:48000'), { valid: true, addr: 'fd12:3456::1', port: 48000 });
assert.deepEqual(app.parseHostAndPortInput('[fd12:3456::1]'), { valid: true, addr: 'fd12:3456::1', port: 47989 });
assert.deepEqual(app.parseHostAndPortInput('192.0.2.10'), { valid: true, addr: '192.0.2.10', port: 47989 });
assert.strictEqual(app.parseHostAndPortInput('').valid, false);
assert.strictEqual(app.parseHostAndPortInput('[]').valid, false);
assert.strictEqual(app.parseHostAndPortInput('bad host name').valid, false);
assert.strictEqual(app.parseHostAndPortInput('192.0.2.10:abc').valid, false);
assert.strictEqual(app.parseHostAndPortInput('192.0.2.10:99999').valid, false);
assert.strictEqual(app.parseHostAndPortInput('[fd12:3456::1]:99999').valid, false);
app.updateIpAddressInputValidationState();

// 2. Bitrate presets & all settings savers/warnings
for (const res of ['854:480', '1280:720', '1920:1080', '2560:1440', '3840:2160']) {
  for (const fps of ['30', '60', '120']) {
    dataStore['#selectResolution'] = { value: res };
    dataStore['#selectFramerate'] = { value: fps };
    app.standardBitratePresets();
  }
}
app.saveResolution();
app.saveFramerate();
app.warnResolutionFramerate();
app.saveBitrate();
app.warnBitrate();
app.saveIpAddressFieldMode();
app.handleIpAddressFieldMode();
app.populateSelectFields(getNode('#ipPart1'), 0, 255, 192);
app.initIpAddressFields();
app.filterUnsupportedResolutions();
app.saveSortAppsList();
app.saveOptimizeGames();
app.saveRumbleFeedback();
app.saveMouseEmulation();
app.renderAudioConfiguration(getNode('#selectAudio'), 'Stereo');
app.renderAudioConfiguration(getNode('#selectAudio'), '51Surround');
app.renderAudioConfiguration(getNode('#selectAudio'), '71Surround');
app.saveAudioConfiguration();
app.warnAudioConfiguration();
app.saveAudioJitter();
app.savePlayHostAudio();
app.saveVideoCodec();
app.updateVideoCodec('codecHevc', 'HEVC');
app.warnVideoCodec();
app.saveHdrMode();
app.restoreFramerate('60');
app.restoreFramerate('120');
app.applyHighRefresh(12000);
app.applyHighRefresh(6000);
assert.ok(app.currentStreamSettings());

// 3. UI modes, host status, dialogs, notifications
assert.ok(app.getBuildVersion('5.0.2'));
app.appendWarningNotice('Low bitrate');
app.snackbarLog('Short msg');
app.snackbarLogLong('Long msg');
app.showHostsMode();
let exits = 0;
app.ConsoleLibrary.hide = () => exits++;
app.ConsoleLibrary.settings = () => app.ConsoleLibrary.hide();
app.showHosts();
assert.equal(exits,1,'Devices leaves the library once');
exits = 0;
app.showSettingsMode();
const oldRouter=app.TransportRouter,oldBridge=app.WebRtcBridge;
let settingsTransport;
app.TransportRouter={current:()=> 'webrtc'};
app.WebRtcBridge={applySettingsModeBadges:transport=>{settingsTransport=transport;}};
app.showSettings();
assert.equal(exits,1,'Settings leaves the library once');
assert.equal(settingsTransport,'webrtc','settings labels survive leaving the WebRTC Library');
if(oldRouter===undefined)delete app.TransportRouter;else app.TransportRouter=oldRouter;
if(oldBridge===undefined)delete app.WebRtcBridge;else app.WebRtcBridge=oldBridge;
app.resetSettingsView();
app.navigateSettingsView('basicSettings');
app.handleSettingsView('basicSettings');
app.handleSettingsView('audioSettings');
app.handleSettingsView('aboutSettings');
app.showAppsMode();
app.showStreamMode();
app.fullscreenWasmModule();
app.handleOnScreenOverlays();

const fakeHost = {
  serverUid: 'uid-cov-1', hostname: 'CovPC', address: '192.0.2.10',
  online: true, paired: true, currentGame: 0, macAddress: '12:34:56:78:9a:bc',
  httpPort: 47989, httpsPort: 47984,
  refreshServerInfo: () => Promise.resolve(),
  getAppListWithCacheFlush: () => Promise.resolve([]),
  pair: () => Promise.resolve(true),
  quitApp: () => Promise.resolve()
};
app.updateHostStatusIndicator(fakeHost);
fakeHost.online = false;
app.updateHostStatusIndicator(fakeHost);
fakeHost.online = true; fakeHost.paired = false;
app.updateHostStatusIndicator(fakeHost);
fakeHost.paired = true;
app.addHostToGrid(fakeHost, false);
app.updateMacAddress(fakeHost);
app.hostMenuActions(fakeHost);
app.hostMenuDialog(fakeHost);
app.hostDetailsDialog(fakeHost);
app.deleteHostDialog(fakeHost);
app.deleteAllHostsDialog();
app.deleteAllProfilesDialog();
app.restoreDefaultsDialog();
app.warningDialog('Title', 'Body');
assert(getNode('#warningDialog').open);
makeJq('#closeWarning').trigger('click');
assert(!getNode('#warningDialog').open);
app.restartAppDialog();
app.requiredRestartAppDialog();
app.exitAppDialog();
app.navigationGuideDialog(() => {});
app.addHostDialog();
app.pairingDialog(fakeHost, () => {}, () => {});
app.quitAppDialog();

// 4. Deep coverage: HDR with HEVC/AV1 + TV HDR support, initSamsungKeys, prepareStreamAudio, changeUiModeForWasmLoad, IndexedDB, dialog callbacks
app.webapis.avinfo.isHdrTvSupport = () => true;
dataStore['#selectCodec'] = { value: 'HEVC' };
app.saveHdrMode();
dataStore['#selectCodec'] = { value: 'AV1' };
app.saveHdrMode();
dataStore['#selectCodec'] = { value: 'H264' };
app.saveHdrMode();

app.tizen.tvinputdevice = {
  getSupportedKeys: () => [
    { name: 'VolumeUp' }, { name: 'VolumeDown' }, { name: 'VolumeMute' },
    { name: 'ChannelUp' }, { name: 'ChannelDown' }, { name: 'ColorF0Red' }, { name: 'ColorF2Yellow' }
  ],
  registerKey() {}
};
app.initSamsungKeys();
app.changeUiModeForWasmLoad();
app.prepareStreamAudio();
app.sendEscapeKeyToHost();
assert.deepStrictEqual(keyboard, [[0x801B, 3, 0], [0x801B, 4, 0]], 'one Escape press and release');
app.restoreUiAfterWasmLoad();

assert(opened.includes('keys'), 'TV key handler is registered');

// A successful IndexedDB request only completes after the transaction commits.
function provideStorage(context, values) {
  const database = {
    transaction() {
      const transaction = {objectStore: () => ({
        get(key) {
          const request = {result: JSON.stringify(values[key])};
          queueMicrotask(() => {
            request.onsuccess();
            transaction.oncomplete();
          });
          return request;
        }
      })};
      return transaction;
    }
  };
  context.self = {indexedDB: {open() {
    const request = {result: database};
    queueMicrotask(() => request.onsuccess());
    return request;
  }}};
}

{
  const created = [];
  app.createObjectStore({objectStoreNames: {contains: () => false}, createObjectStore: name => created.push(name)});
  assert.strictEqual(created.length, 1);
  app.reportSaveResult('testKey', true);
  app.reportSaveResult('testKey', false);
  const saved = [];
  const once = app.storageOnce(value => saved.push(value));
  once(true); once(false);
  assert.deepStrictEqual(saved, [true], 'only the first save result is reported');
}

// 5. Deep async & dialog coverage: loadUserDataCb (3 passes), addHostDialog, pairingDialog, searchForPcsCard/cancelPcSearchCard, registerMenu
(async () => {
  app.pairingCert = 'FAKE-CERT';
  app.myUniqueid = '0123456789ABCDEF';
  app.platformVer = '5.5';
  app.maxSupportedWidth = 3840;
  app.sendMessage = () => Promise.resolve();
  app.beginBackgroundPollingOfHost = () => {};
  app.saveHosts = () => {};
  app.escapeHTML = s => String(s);
  app.focusElement = () => {};
  app.unmark = () => {};
  app.startSubnetScanner = () => Promise.resolve(1);

  app.NvHTTP = class {
    constructor(addr, uid, userAddr) {
      this.address = addr; this.userEnteredAddress = userAddr; this.hostname = 'PC-' + addr;
      this.serverUid = 'uid-' + addr; this.online = true; this.paired = false; this.currentGame = 0;
      this.httpPort = 47989;
    }
    refreshServerInfoAtAddress() { return app._nvRefreshFail ? Promise.reject(new Error('offline')) : Promise.resolve(); }
    pollServer(cb) { cb(this); }
    pair() { return app._nvPairFail ? Promise.reject(new Error('bad pin')) : Promise.resolve(); }
    refreshServerInfo() { return Promise.resolve(); }
  };

  async function loadPreferences(values, platformVer) {
    const f = fixture();
    f.app.platformVer = platformVer;
    f.app.maxSupportedWidth = 3840;
    provideStorage(f.app, values);
    f.app.loadUserData();
    await new Promise(resolve => setImmediate(resolve));
    return f.getNode;
  }
  const defaults = await loadPreferences({}, '5.5');
  assert.strictEqual(defaults('#gameModeBtn').checked, false);
  assert.strictEqual(defaults('#gameModeBtn').disabled, true);
  assert.strictEqual(defaults('#framePacingBtn').checked, true);
  const resetControl = makeNode('gameModeBtn'), chain = loadIndexApp.chain();
  const restored = loadIndexApp.restoreDefaults({platformVer: '5.5', document: {
    querySelector: selector => selector === '#gameModeBtn' ? resetControl : chain, getElementById: () => chain
  }});
  assert.strictEqual(restored.stored.gameMode, false);
  assert.strictEqual(resetControl.checked, false);
  assert.strictEqual(resetControl.disabled, true);
  assert.strictEqual((await loadPreferences(restored.stored, '5.5'))('#gameModeBtn').disabled, true);
  for (const platform of ['5.5', '6.0', '9.0']) {
    for (const gameMode of [undefined, false, true]) {
      const get = await loadPreferences(gameMode === undefined ? {} : {gameMode}, platform);
      const control = get('#gameModeBtn');
      assert.strictEqual(control.checked, platform !== '5.5' && !!gameMode, platform + ' saved ' + gameMode);
      assert.strictEqual(control.disabled, platform === '5.5', platform + ' saved ' + gameMode);
    }
  }

  const legacy = {
    resolution: '7680:4320', frameRate: '60', bitrate: '25',
    ipAddressFieldMode: false, sortAppsList: false, optimizeGames: false,
    rumbleFeedback: false, mouseEmulation: false, audioConfig: 'Stereo',
    audioJitterMs: '50', playHostAudio: false, videoCodec: 'HEVC',
    hdrMode: false, fullRange: false, gameMode: false,
    framePacingExperimental: false, disableWarnings: false,
    hosts: {
      'uid-restored': {
        hostname: 'RestoredPC', address: '192.0.2.50', userEnteredAddress: '192.0.2.50',
        serverUid: 'uid-restored', paired: true, macAddress: '00:00:00:00:00:00'
      }
    }
  };
  const off = await loadPreferences(legacy, '9.0');
  assert.strictEqual(off('#framePacingBtn').checked, false);
  assert.strictEqual(off('#gameModeBtn').checked, false);
  assert.strictEqual(off('#gameModeBtn').disabled, false);

  const on = await loadPreferences({
    resolution: '1920:1080', frameRate: '120', bitrate: '40',
    ipAddressFieldMode: true, sortAppsList: true, optimizeGames: true,
    rumbleFeedback: true, mouseEmulation: true, audioConfig: '51Surround',
    audioJitterDefaultRevision: 2, audioJitterMs: '80', playHostAudio: true,
    videoCodec: 'H264', hdrMode: true, fullRange: true, gameMode: true,
    framePacingExperimental: true, disableWarnings: true
  }, '9.0');
  assert.strictEqual(on('#framePacingBtn').checked, true);
  assert.strictEqual(on('#gameModeBtn').checked, true);
  assert.strictEqual(on('#gameModeBtn').disabled, false);

  // Exercise searchForPcsCard (complete + cancel)
  app.isInGame = false;
  app.searchForPcs = done => { setTimeout(() => done(2), 5); return true; };
  app.searchForPcsCard();
  await new Promise(r => setTimeout(r, 20));
  app.searchForPcs = done => true;
  app.searchForPcsCard();
  assert.strictEqual(app.cancelPcSearchCard(), true);

  // Exercise moduleDidLoad host restoration path
  provideStorage(app, {uniqueid: '0123456789ABCDEF', cert: {cert: 'CERT', privateKey: 'KEY'}, hosts: legacy.hosts});
  app.startPollingHosts = () => {};
  app.moduleDidLoad();
  await app.loadHTTPCerts.pending;
  assert(app.hosts['uid-restored'], 'module startup restores the saved host');

  // Exercise addHostDialog: cancel, invalid input, WASM-only success (new & existing host), WASM failure, and WebRTC dual route
  app.addHostDialog();
  const cancelAdd = jqHandlers.get('#cancelAddHost|click');
  const contAdd = () => jqHandlers.get('#continueAddHost|click')();
  assert(typeof cancelAdd === 'function' && typeof contAdd === 'function');
  cancelAdd();

  // Invalid input
  app.addHostDialog();
  dataStore['#ipAddressTextInput'] = { val: 'bad host name' };
  contAdd();

  // Valid WASM-only new host
  dataStore['#ipAddressTextInput'] = { val: '192.0.2.77:47989' };
  app._nvRefreshFail = false;
  app._nvPairFail = false;
  contAdd();
  await new Promise(r => setTimeout(r, 20));

  // Valid WASM-only existing host
  app.addHostDialog();
  app.hosts['uid-192.0.2.77'] = new app.NvHTTP('192.0.2.77', 'u', '192.0.2.77');
  app.hosts['uid-192.0.2.77'].paired = true;
  contAdd();
  await new Promise(r => setTimeout(r, 20));

  // WASM failure without WebRTC
  app.addHostDialog();
  app._nvRefreshFail = true;
  contAdd();
  await new Promise(r => setTimeout(r, 20));

  // WebRTC found -> routeAddHost
  app._nvRefreshFail = false;
  app.WebRtcBridge.enabled = () => true;
  app.WebRtcBridge.probeForAddHost = () => Promise.resolve({ name: 'PC', deviceKind: 'pc', fingerprint: 'a'.repeat(64) });
  app.WebRtcBridge.routeAddHost = opts => opts.startWasm();
  contAdd();
  await new Promise(r => setTimeout(r, 20));
  app.WebRtcBridge.enabled = () => false;

  // Exercise pairingDialog: no cert, offline, already paired, in-game, cancel, pair success, pair failure (idle + busy)
  const pHost = new app.NvHTTP('192.0.2.88', 'u', '192.0.2.88');
  app.pairingCert = null;
  app.pairingDialog(pHost, () => {}, () => {});
  app.pairingCert = 'FAKE-CERT';
  pHost.online = false;
  app.pairingDialog(pHost, () => {}, () => {});
  pHost.online = true; pHost.paired = true;
  app.pairingDialog(pHost, () => {}, () => {});
  pHost.paired = false; pHost.currentGame = 42;
  app.pairingDialog(pHost, () => {}, () => {});
  pHost.currentGame = 0;
  // Cancel mid-pairing
  pHost.pair = () => new Promise((_, rej) => setTimeout(() => rej(new Error('canceled')), 5));
  app.pairingDialog(pHost, () => {}, () => {});
  const cancelPair = jqHandlers.get('#cancelPairing|click');
  if (cancelPair) cancelPair();
  await new Promise(r => setTimeout(r, 15));
  // Pair failure (not canceled, idle & busy)
  pHost.pair = () => Promise.reject(new Error('pin mismatch'));
  app.pairingDialog(pHost, () => {}, () => {});
  await new Promise(r => setTimeout(r, 15));
  pHost.currentGame = 0;
  pHost.pair = () => { pHost.currentGame = 99; return Promise.reject(new Error('busy')); };
  app.pairingDialog(pHost, () => {}, () => {});
  await new Promise(r => setTimeout(r, 15));

  // Missing handlers must fail the test, especially on shared confirmation buttons.
  const fireJqClick = sel => {
    const fn = jqHandlers.get(sel + '|click');
    assert.strictEqual(typeof fn, 'function', 'missing click handler for ' + sel);
    fn.call(getNode(sel), { target: getNode(sel), preventDefault() {}, stopPropagation() {} });
  };
  app.restartApplication = () => opened.push('restart');
  const forgotten = [];
  app.StreamProfiles.forgetHost = id => forgotten.push(id);
  app.hosts['uid-cov-1'] = fakeHost;
  app.hostMenuDialog(fakeHost);
  app.hostDetailsDialog(fakeHost);
  app.deleteHostDialog(fakeHost);
  fireJqClick('#cancelDeleteHost');
  assert.strictEqual(app.hosts[fakeHost.serverUid], fakeHost);
  assert.deepStrictEqual(forgotten, []);
  app.deleteHostDialog(fakeHost);
  fireJqClick('#continueDeleteHost');
  assert.strictEqual(app.hosts[fakeHost.serverUid], undefined);
  assert.deepStrictEqual(forgotten, [fakeHost.serverUid]);
  assert.strictEqual(getNode('#snackbar')._lastSnack.message, fakeHost.hostname + ' has been deleted successfully.');
  app.hosts[fakeHost.serverUid] = fakeHost;
  app.deleteAllProfilesDialog();
  fireJqClick('#cancelDeleteHost');
  app.deleteAllProfilesDialog();
  fireJqClick('#continueDeleteHost');
  assert.strictEqual(app.hosts[fakeHost.serverUid], fakeHost, 'removing profiles keeps paired PCs');
  app.deleteAllHostsDialog();
  fireJqClick('#cancelDeleteHost');
  assert.strictEqual(app.hosts[fakeHost.serverUid], fakeHost);
  app.deleteAllHostsDialog();
  fireJqClick('#continueDeleteHost');
  assert.deepStrictEqual(Object.keys(app.hosts), []);
  app.restoreDefaultsDialog();
  fireJqClick('#cancelRestoreDefaults');
  app.restoreDefaultsDialog();
  fireJqClick('#continueRestoreDefaults');
  app.warningDialog('Warn', 'Message');
  fireJqClick('#closeWarning');
  app.restartAppDialog();
  fireJqClick('#cancelRestartApp');
  app.restartAppDialog();
  fireJqClick('#continueRestartApp');
  app.requiredRestartAppDialog();
  fireJqClick('#cancelRestartApp');
  app.requiredRestartAppDialog();
  fireJqClick('#continueRestartApp');
  assert.strictEqual(opened.filter(action => action === 'restart').length, 2);
  app.exitAppDialog();
  fireJqClick('#cancelExitApp');
  app.exitAppDialog();
  fireJqClick('#continueExitApp');
  app.api = fakeHost;
  await app.quitAppDialog();
  assert.strictEqual(getNode('#quitAppDialog').open, false, 'no running game to quit');
  let closed = 0;
  app.navigationGuideDialog(() => { closed++; });
  fireJqClick('#closeNavGuide');
  assert.strictEqual(closed, 1);

  // Exercise handleSettingsView across all categories
  for (const cat of ['basicSettings', 'hostSettings', 'inputSettings', 'audioSettings', 'advancedSettings', 'aboutSettings']) {
    app.handleSettingsView(cat);
  }

  // Exercise updateIpAddressInputValidationState (empty, valid, invalid)
  const ipIn = getNode('#ipAddressTextInput');
  const ipField = makeNode('mdl-textfield');
  ipIn.closest = () => ipField;
  ipIn.setCustomValidity = () => {};
  ipIn.value = '';
  app.updateIpAddressInputValidationState();
  ipIn.value = '192.0.2.10:47989';
  app.updateIpAddressInputValidationState();
  ipIn.value = 'bad host';
  app.updateIpAddressInputValidationState();

  // Exercise registerMenu click / select / outside-click via attachListeners
  const resMenuUl = makeNode('videoResolutionMenu', 'UL');
  resMenuUl.parentElement = makeNode('mdl-res-wrap');
  resMenuUl.MaterialMenu = { hide() {} };
  resMenuUl.contains = () => false;
  for (const id of ['#selectResolution', '#selectFramerate', '#selectBitrate', '#selectAudioJitter', '#selectAudio', '#selectCodec']) {
    const btn = getNode(id);
    const ul = id === '#selectResolution' ? resMenuUl : makeNode('menu-' + id, 'UL');
    ul.parentElement = ul.parentElement || makeNode('mdl-wrap-' + id);
    ul.MaterialMenu = ul.MaterialMenu || { hide() {} };
    ul.contains = () => false;
    btn.contains = () => false;
    btn.closest = sel => sel === '.setting-option' ? { querySelector: () => ul } : null;
  }
  app.document.addEventListener = (ev, fn) => { app._docListeners = app._docListeners || {}; app._docListeners[ev] = fn; };
  app.document.removeEventListener = () => {};
  app.Views.BasicSettings = { view: { index: 0, current: () => 'selectResolution', func: () => ['selectResolution', 'selectFramerate'] } };
  app.Views.AudioSettings = { view: { index: 0, current: () => 'selectAudio', func: () => ['selectAudio', 'selectAudioJitter'] } };
  app.Views.SelectResolutionMenu = { view: { index: 0, func: () => [getNode('#resItem')] } };
  app.Views.SelectFramerateMenu = { view: { index: 0, func: () => [] } };
  app.Views.SelectBitrateMenu = { view: { index: 0, func: () => [] } };
  app.Views.SelectAudioJitterMenu = { view: { index: 0, func: () => [] } };
  app.Views.SelectAudioMenu = { view: { index: 0, func: () => [] } };
  app.Views.SelectCodecMenu = { view: { index: 0, func: () => [] } };
  app.attachListeners();
  for (const [button, action] of [['controllerMappingBtn', 'mapping'], ['languageSettingsBtn', 'language'],
    ['themeSettingsBtn', 'theme'], ['layoutSettingsBtn', 'layout'], ['navigationGuideBtn', 'guide'],
    ['goBackBtn', 'back']]) {
    const before = opened.length;
    fireJqClick('#' + button);
    assert.deepStrictEqual(opened.slice(before), [action], button + ' invokes its own action once');
  }
  const resBtn = getNode('#selectResolution');
  // Open menu via button click
  resBtn.dispatchEvent({ type: 'click', target: resBtn, preventDefault() {}, stopImmediatePropagation() {} });
  // Select a different item
  const fakeLi = makeNode('li-4k', 'LI');
  fakeLi.hasAttribute = () => false;
  fakeLi.closest = () => fakeLi;
  dataStore['#li-4k'] = { value: '3840:2160' };
  resMenuUl.dispatchEvent({ type: 'click', target: fakeLi, preventDefault() {}, stopImmediatePropagation() {} });
  // Open again and close via button click (settingsOpen=true)
  resBtn.dispatchEvent({ type: 'click', target: resBtn, preventDefault() {}, stopImmediatePropagation() {} });
  resBtn.dispatchEvent({ type: 'click', target: resBtn, preventDefault() {}, stopImmediatePropagation() {} });
  // Open again and close via outside click
  resBtn.dispatchEvent({ type: 'click', target: resBtn, preventDefault() {}, stopImmediatePropagation() {} });
  if (app._docListeners && app._docListeners.click) {
    app._docListeners.click({ target: makeNode('elsewhere') });
  }

  console.log('index_coverage_test: exercised index.js settings, parsing, modes, hosts and dialogs PASS');
})();
