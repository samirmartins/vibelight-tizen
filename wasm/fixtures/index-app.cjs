'use strict';
// The production wasm/platform/index.js loaded whole into a VM with the TV runtime stubbed. A test replaces the
// collaborators it controls (document, Navigation, timers, host objects...) on the returned context after the load,
// so it runs the real functions instead of cutting their source text out of the file.
const fs = require('fs'), vm = require('vm');
const source = fs.readFileSync('wasm/platform/index.js', 'utf8');

// `scripts` are loaded before index.js in page order; `stubs` are visible while loading and applied again afterwards,
// so a test's collaborator wins over a function of the same name that index.js declares. `build` fills the two
// placeholders the release build replaces (type and commit), as the build does.
module.exports = function loadIndexApp(stubs = {}, scripts = [], build = {}) {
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
  let text = source;
  if (build.type !== undefined) text = text.replace("'__BUILD_TYPE__'", JSON.stringify(build.type));
  if (build.commit !== undefined) text = text.replace("'__BUILD_COMMIT__'", JSON.stringify(build.commit));
  vm.runInContext(text, context, {filename: 'wasm/platform/index.js'});
  return Object.assign(context, stubs);
};
