'use strict';
// The production wasm/platform/index.js loaded whole into a VM with the TV runtime stubbed. A test replaces the
// collaborators it controls (document, Navigation, timers, host objects...) on the returned context after the load,
// so it runs the real functions instead of cutting their source text out of the file.
const assert = require('assert'), fs = require('fs'), vm = require('vm');
const source = fs.readFileSync('wasm/platform/index.js', 'utf8');

function loadRuntime() {
  return {
    console: {log() {}, warn() {}, error() {}}, Promise,
    tizen: {application: {getAppInfo: () => ({id: 'fixture', name: 'fixture', version: '0.0.0'})},
      systeminfo: {getCapability: () => '9.0'}},
    webapis: {productinfo: {getModel: () => 'fixture', getRealModel: () => 'Fixture', getModelCode: () => 'FIXTURE',
      isUdPanelSupported: () => false, is8KPanelSupported: () => false}, avinfo: {isHdrTvSupport: () => false}},
    screen: {width: 1920, height: 1080}, addEventListener() {}
  };
}

// `scripts` are loaded before index.js in page order; `stubs` are visible while loading and applied again afterwards,
// so a test's collaborator wins over a function of the same name that index.js declares. `build` fills the two
// placeholders the release build replaces (type and commit), as the build does.
function loadIndexApp(stubs = {}, scripts = [], build = {}) {
  const context = loadRuntime();
  context.window = context;
  Object.assign(context, stubs);
  vm.createContext(context);
  vm.runInContext(fs.readFileSync('wasm/platform/bitrate-presets.js','utf8'),context);
  vm.runInContext(fs.readFileSync('wasm/platform/stream-configuration.js','utf8'),context);
  for (const script of scripts) vm.runInContext(fs.readFileSync(script, 'utf8'), context, {filename: script});
  let text = source;
  if (build.type !== undefined) text = text.replace("'__BUILD_TYPE__'", JSON.stringify(build.type));
  if (build.commit !== undefined) text = text.replace("'__BUILD_COMMIT__'", JSON.stringify(build.commit));
  vm.runInContext(text, context, {filename: 'wasm/platform/index.js'});
  return Object.assign(context, stubs);
}

// For a test whose own harness already built a context full of collaborators: run the whole index.js into it, keep
// everything the harness had set, and take from index.js only the functions the test names in `use`.
const loaded = new WeakMap();
loadIndexApp.into = function loadIndexInto(context, use = [], script = source) {
  const cached = loaded.get(context);
  if (cached) assert(cached.script === script, 'use a fresh app context for a different revision');
  let all = cached && cached.all;
  const before = Object.assign({}, context), runtime = loadRuntime();
  if (!all) {
    // The load needs the whole TV runtime; the harness's own values are restored afterwards.
    for (const name of ['tizen', 'webapis', 'screen', 'addEventListener']) context[name] = runtime[name];
    context.window = context;
    vm.runInContext(fs.readFileSync('wasm/platform/bitrate-presets.js','utf8'),context);
    vm.runInContext(fs.readFileSync('wasm/platform/stream-configuration.js','utf8'),context);
    vm.runInContext(script, context, {filename: 'wasm/platform/index.js'});
    all = Object.assign({}, context);
    for (const name of use) all[name] = vm.runInContext(name, context);
    for (const name of ['tizen', 'webapis', 'screen', 'addEventListener', 'window']) if (!(name in before)) delete context[name];
    Object.assign(context, before);
    loaded.set(context, {script, all});
  }
  const fresh = {};
  for (const name of use) {
    // Reading an undeclared name throws; a declared one (even a `var` without a value) does not.
    assert(name in all, name + ' is not declared by index.js');
    fresh[name] = all[name];
  }
  return Object.assign(context, fresh);
};

// Anything-goes stand-in for jQuery and DOM objects whose calls a test does not care about.
loadIndexApp.chain = function chain() {
  const stand = new Proxy(function() {}, {get: (target, name) => name === 'then' || typeof name === 'symbol' ? undefined : stand, apply: () => stand});
  return stand;
};

// The real "Restore defaults" of the settings: returns the switch each selector ended in and what was stored.
loadIndexApp.restoreDefaults = function restoreDefaults(extra = {}) {
  const switches = {}, stored = {}, chain = loadIndexApp.chain();
  const app = loadIndexApp(Object.assign({
    $: () => chain, localStorage: {},
    document: {querySelector: selector => ({MaterialSwitch: {on() { switches[selector] = true; }, off() { switches[selector] = false; }, disable() {}}}),
      getElementById: () => chain},
    storeData(key, value) { stored[key] = value; }
  }, extra));
  app.restoreDefaultsSettingsValues();
  return {app, switches, stored};
};

// The real attachListeners (the click and input wiring of the settings and PC list) against stand-ins: returns the
// handler each "selector event" got, so a test can fire it.
loadIndexApp.attachListeners = function attachListeners(extra = {}) {
  const handlers = {}, chain = loadIndexApp.chain();
  const jq = selector => {
    const q = new Proxy(function() {}, {get: (target, name) => name === 'on' ? (event, fn) => { handlers[selector + ' ' + event] = fn; return q; } :
      name === 'then' || typeof name === 'symbol' ? undefined : chain, apply: () => q});
    return q;
  };
  const app = loadIndexApp(Object.assign({
    $: jq, document: {getElementById: () => chain, querySelector: () => ({style: {}, showModal() {}, close() {}})}, localStorage: {},
    Navigation: {push() {}, pop() {}, switch() {}}, Views: {NavigationGuideDialog: {}},
    SessionDiagnostics: chain, DiagnosticView: chain, MenuI18n: chain, ControllerMappingMenu: chain, componentHandler: chain,
    Controller: chain, LibraryNavigation: chain, WakeHost: chain, GuideHelp: {open() {}},
    loadHTTPCerts() {}, moduleDidLoad() {}, changeUiModeForWasmLoad() {}, initIpAddressFields() {}, filterUnsupportedResolutions() {}
  }, extra));
  app.attachListeners();
  return {app, handlers};
};

// The real preference loader answering one saved value: returns the state the named switch was put in.
loadIndexApp.loadPreference = function loadPreference(key, selector, saved, extra = {}) {
  let state;
  const chain = loadIndexApp.chain();
  const app = loadIndexApp(Object.assign({
    $: () => chain,
    getPreferenceData(name, callback) { if (name === key) callback({[key]: saved}); },
    document: {querySelector(requested) {
      assert.strictEqual(requested, selector);
      return {MaterialSwitch: {on() { state = true; }, off() { state = false; }}};
    }, getElementById: () => chain}
  }, extra));
  app.loadUserDataCb();
  return state;
};
module.exports = loadIndexApp;
