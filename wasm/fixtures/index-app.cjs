'use strict';
// The production wasm/platform/index.js loaded whole into a VM with the TV runtime stubbed. A test replaces the
// collaborators it controls (document, Navigation, timers, host objects...) on the returned context after the load,
// so it runs the real functions instead of cutting their source text out of the file.
const fs = require('fs'), vm = require('vm');
const source = fs.readFileSync('wasm/platform/index.js', 'utf8');

// `scripts` are loaded before index.js in page order; `stubs` are visible while loading and applied again afterwards,
// so a test's collaborator wins over a function of the same name that index.js declares.
module.exports = function loadIndexApp(stubs = {}, scripts = []) {
  const context = {
    console: {log() {}, warn() {}, error() {}}, Promise,
    tizen: {application: {getAppInfo: () => ({id: 'fixture', name: 'fixture', version: '0.0.0'})},
      systeminfo: {getCapability: () => '9.0'}},
    webapis: {productinfo: {getModel: () => 'fixture', getRealModel: () => 'Fixture', getModelCode: () => 'FIXTURE',
      isUdPanelSupported: () => false, is8KPanelSupported: () => false}, avinfo: {isHdrTvSupport: () => false}},
    screen: {width: 1920, height: 1080}, addEventListener() {}
  };
  context.window = context;
  Object.assign(context, stubs);
  vm.createContext(context);
  for (const script of scripts) vm.runInContext(fs.readFileSync(script, 'utf8'), context, {filename: script});
  vm.runInContext(source, context, {filename: 'wasm/platform/index.js'});
  return Object.assign(context, stubs);
};
