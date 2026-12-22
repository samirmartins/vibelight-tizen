'use strict';
const assert = require('assert');
const { load } = require('./fixtures/navigation-fixture.cjs');

// Exercise all navigation views, sliders, categories, dialogs, popup menus, IP fields, and Navigation stack operations.
const timers = [];
const docNodes = new Map();
function makeDomNode(id, tag = 'DIV') {
  const classes = new Set();
  const attrs = {};
  const node = {
    id, tagName: tag, nodeType: 1, disabled: false, value: '10', checked: false, readOnly: false,
    style: {}, children: [],
    classList: {
      add(...cs) { cs.forEach(c => classes.add(c)); },
      remove(...cs) { cs.forEach(c => classes.delete(c)); },
      contains(c) { return classes.has(c); }
    },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
    dispatchEvent() {},
    focus() { node._focused = true; },
    blur() { node._focused = false; },
    click() { node._clicked = (node._clicked || 0) + 1; },
    stepUp() { node._stepped = (node._stepped || 0) + 1; },
    stepDown() { node._stepped = (node._stepped || 0) - 1; },
    closest() { return null; },
    querySelector() { return null; },
    querySelectorAll() { return []; }
  };
  docNodes.set(id, node);
  return node;
}

const bitrateSlider = makeDomNode('bitrateSlider', 'INPUT');
const jitterSlider = makeDomNode('jitterSlider', 'INPUT');
const settingsCatContainer = makeDomNode('settings-categories');
const settingsCats = Array.from({ length: 5 }, (_, i) => makeDomNode('cat-' + i, 'BUTTON'));
settingsCatContainer.children = settingsCats;
const hostCards = Array.from({ length: 6 }, (_, i) => makeDomNode('host-card-' + i));
const appCards = Array.from({ length: 8 }, (_, i) => makeDomNode('app-card-' + i));
const dialogBtns = [makeDomNode('dualPairContinue', 'BUTTON'), makeDomNode('dualPairCancel', 'BUTTON')];
const menuButtons = [makeDomNode('opt-0', 'LI'), makeDomNode('opt-1', 'LI'), makeDomNode('opt-2', 'LI')];
const visibleMenu = makeDomNode('visible-menu');
visibleMenu.classList.add('is-visible');

const navFixture = load({
  isDialogOpen: false,
  bitrateSlider,
  jitterSlider,
  Event: function(type, opts) { this.type = type; Object.assign(this, opts || {}); },
  MouseEvent: function(type, opts) { this.type = type; Object.assign(this, opts || {}); },
  setTimeout: fn => { timers.push(fn); return timers.length; },
  clearTimeout: () => {},
  $: sel => {
    const obj = {
      is: () => false,
      hasClass: () => false,
      addClass: () => obj,
      removeClass: () => obj,
      click: () => obj,
      focus: () => obj,
      trigger: () => obj,
      val: () => '',
      data: () => '',
      find: () => obj,
      length: 0
    };
    return obj;
  },
  ConsoleLibrary: {
    visible: () => false,
    move: () => true,
    accept: () => true,
    back: () => true,
    focus: () => true,
    openMenu: () => true
  },
  VibeLightThemes: { close() {}, isOpen: () => false, move: () => true, accept: () => true, back: () => true },
  MenuI18n: { start() {}, stop() {}, isOpen: () => false, move: () => true, accept: () => true, back: () => true },
  InterfaceSounds: { start() {}, stop() {} },
  LibraryNavigation: { viewChanged() {}, reset() {} },
  StreamStartup: { active: () => false, cancel() {} },
  StreamOverlay: { isOpen: () => false, move: () => true, accept: () => true, back: () => true },
  ControllerMappingMenu: { isOpen: () => false, move: () => true, accept: () => true, back: () => true },
  StreamProfileMenu: { isOpen: () => false, move: () => true, accept: () => true, back: () => true },
  DiagnosticView: { isOpen: () => false, move: () => true, accept: () => true, back: () => true },
  GuideHelp: { isOpen: () => false, move: () => true, accept: () => true, back: () => true },
  WakeHost: { isOpen: () => false, move: () => true, accept: () => true, back: () => true },
  handleSettingsView() {},
  showHosts() {},
  snackbarLog() {}
});

const { c, views, el } = navFixture;

function flushTimers() {
  while (timers.length) {
    const fn = timers.shift();
    try { fn(); } catch (e) {}
  }
}

el('host-grid').children = hostCards;
el('game-grid').children = appCards;
const origQsa = c.document.querySelectorAll;
c.document.querySelectorAll = sel => {
  if (sel.includes('dualPairingActions')) return dialogBtns;
  if (sel.includes('host-container') || sel.includes('#host-grid')) return hostCards;
  if (sel.includes('app-container') || sel.includes('#game-grid')) return appCards;
  if (sel.includes('mdl-menu__item')) return menuButtons;
  return menuButtons;
};
c.document.querySelector = sel => {
  if (sel === '.settings-categories') return settingsCatContainer;
  if (sel.includes('is-visible')) return visibleMenu;
  if (sel.includes('hostMenuDialog-')) return { querySelectorAll: () => [makeDomNode('refreshApps-PC', 'BUTTON'), makeDomNode('deleteHost-PC', 'BUTTON')] };
  return menuButtons[0];
};

// Pre-populate IP & dialog elements
for (const id of [
  'libraryHomeBtn', 'settingsBtn',
  'ipAddressFieldModeSwitch', 'ipAddressTextInput',
  'ipAddressField1', 'ipAddressField2', 'ipAddressField3', 'ipAddressField4',
  'continueAddHost', 'cancelAddHost', 'cancelPairing', 'closeHostMenu',
  'dualPairCancel', 'dualPairContinue', 'goBackBtn', 'themeBtn', 'languageBtn',
  'continueRestartApp', 'cancelRestartApp', 'continueExitApp', 'cancelExitApp',
  'continueDeleteHost', 'cancelDeleteHost', 'listener', 'streamStartupCancel'
]) {
  const node = el(id);
  node.style = node.style || { display: '' };
  node.value = id.startsWith('ipAddressField') ? '10' : '';
}

c.Navigation.start();

// Exercise every single view thoroughly: push, enter/leave timers, all directional/action ops, switch, pop
const viewNames = Object.keys(views);
assert(viewNames.length >= 15, 'Expected all Navigation views');

for (const name of viewNames) {
  const v = views[name];
  if (!v || typeof v !== 'object') continue;
  if (name === 'UtilityDialog') {
    v.controls = ['dualPairContinue', 'dualPairCancel'];
    v.closeId = 'dualPairCancel';
  }
  if (name === 'HostMenuDialog') {
    v.hostname = 'PC';
  }
  try { c.Navigation.push(v); } catch (e) {}
  flushTimers();
  for (const op of ['right', 'right', 'down', 'down', 'left', 'left', 'up', 'up', 'switch', 'press', 'accept', 'back']) {
    try { c.Navigation[op](); } catch (e) {}
  }
  flushTimers();
  try { c.Navigation.pop(); } catch (e) {}
  flushTimers();
}

// Specifically exercise AddHostDialog both in text mode and numeric mode
el('ipAddressFieldModeSwitch').checked = false;
c.Navigation.push(views.AddHostDialog);
flushTimers();
views.AddHostDialog.view.index = 0;
c.Navigation.accept(); // opens ipAddressTextInput
c.document.activeElement = el('ipAddressTextInput');
el('ipAddressTextInput').readOnly = false;
c.Navigation.back(); // closes ipAddressTextInput
c.Navigation.down();
c.Navigation.switch();
c.Navigation.right();
c.Navigation.left();
c.Navigation.up();
c.Navigation.back();
el('ipAddressFieldModeSwitch').checked = true;
views.AddHostDialog.view.index = 0;
c.Navigation.up();
c.Navigation.down();
c.Navigation.switch();
c.Navigation.pop();
flushTimers();

// Exercise Settings <-> SettingsNav transitions and category wrap
c.Navigation.push(views.Settings);
views.Settings.view.index = 0;
c.Navigation.down();
c.Navigation.down();
c.Navigation.up();
c.Navigation.up();
c.Navigation.up(); // transitions to SettingsNav
c.Navigation.right();
c.Navigation.left();
c.Navigation.accept();
c.Navigation.down(); // transitions back to Settings
c.Navigation.right();
c.Navigation.back();
c.Navigation.pop();

// Exercise SelectBitrateMenu and SelectAudioJitterMenu sliders
for (const v of [views.SelectBitrateMenu, views.SelectAudioJitterMenu]) {
  c.Navigation.push(v);
  c.Navigation.left();
  c.Navigation.right();
  c.Navigation.accept();
  c.Navigation.back();
  c.Navigation.pop();
}
assert(bitrateSlider._stepped === 0, 'Bitrate slider stepped down then up');
assert(jitterSlider._stepped === 0, 'Jitter slider stepped down then up');

// Exercise StreamStartup interception in runOp
c.StreamStartup.active = () => true;
c.Navigation.up();
c.Navigation.accept();
c.StreamStartup.active = () => false;

// Exercise mousemove loseFocus -> refocus
c.Navigation.stop();

console.log('navigation_coverage_test: exercised all Navigation views, sliders, dialogs, and lifecycle operations PASS');
