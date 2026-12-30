'use strict';
// Settings popup option lists must not depend on Material's generated wrapper
// depth. Synthetic DOM only; no TV or browser runtime.
const assert = require('assert'), fs = require('fs'), vm = require('vm');

function item(id) {
  return {id, classList: {add() {}, remove() {}, contains() { return false; }}};
}
function fixture() {
  const items = {};
  const wrappers = {};
  const options = {};
  const timers = [];
  const c = {
    console: {log() {}, warn() {}, error() {}},
    Array, Object, Math, Number, String, setTimeout(fn) { timers.push(fn); return timers.length; }, clearTimeout() {},
    requestAnimationFrame() { return 1; }, cancelAnimationFrame() {},
    document: {
      getElementById(id) { return wrappers[id] || null; },
      querySelectorAll() { return []; }
    },
    window: {addEventListener() {}, removeEventListener() {}},
    LibraryNavigation: undefined, MenuI18n: undefined, ConsoleLibrary: undefined,
    addEventListener() {}, removeEventListener() {}
  };
  c.window = c;
  vm.createContext(c);
  vm.runInContext(fs.readFileSync('wasm/platform/navigation.js', 'utf8') + '\nglobalThis.Views = Views; globalThis.Navigation = Navigation;', c);
  function add(id, count) {
    const option = {querySelector(selector) {
      return selector === '.mdl-menu' ? {children: items[id]} : null;
    }};
    const wrapper = {id, closest(selector) { return selector === '.setting-option' ? option : null; }};
    wrappers[id] = wrapper;
    options[id] = option;
    items[id] = Array.from({length: count}, (_, index) => item(id + '-' + index));
  }
  return {c, add, items, wrappers, timers};
}

// Use the real category handlers with a focusable DOM and independent cursors.
{
  const {load, settingsPages} = require('./fixtures/navigation-fixture.cjs');
  const pages = settingsPages();
  const f = load({gameModeAvailable: () => true});
  const categories = Object.keys(pages).map(name => f.el('category-' + name));
  const app = require('./fixtures/index-app.cjs')({
    Views: f.views, resetSettingsView() {},
    document: {
      getElementById(id) { return {style: {}}; },
      querySelector: selector => categories.find((_, i) => selector.includes('"' + ids[i] + '"'))
    }
  });
  const ids = [...fs.readFileSync('wasm/index.html', 'utf8').matchAll(/onclick="handleSettingsView\('([^']+)'\)"/g)]
    .map(match => match[1]);
  assert.strictEqual(ids.length, categories.length);
  f.c.document.querySelector = selector => selector === '.settings-categories' ? {children: categories} : null;
  const calls = [];
  f.c.resetSettingsView = () => calls.push('reset');
  f.c.Navigation.change = view => calls.push(view);
  for (const [i, [name, options]] of Object.entries(pages).entries()) {
    const page = f.views[name];
    let opened;
    app.navigateSettingsView = view => { opened = view; };
    app.handleSettingsView(ids[i]);
    assert.strictEqual(opened, page, 'pointer opens ' + name);
    f.views.Settings.view.index = i;
    assert.strictEqual(page.view.index, 0);
    page.enter();
    assert(f.el(options[0]).classList.contains('hovered'));
    for (const id of options) {
      page.switch();
      assert.strictEqual(f.c.document.activeElement, f.el(id));
      page.accept();
      assert.strictEqual(f.log.at(-1), 'click:' + id);
      page.down();
    }
    page.leave();
    assert(!f.el(options[0]).classList.contains('hovered'));
    page.down();
    for (const action of ['left', 'back']) {
      page[action]();
      assert.deepStrictEqual(calls.splice(0), ['reset', f.views.Settings]);
      assert.strictEqual(f.c.document.activeElement, categories[i]);
    }
  }
  for (const name of Object.keys(pages)) assert.strictEqual(f.views[name].view.index, 1);
}

{
  const f = fixture();
  const menus = [
    ['videoResolutionMenu', 5, 'SelectResolutionMenu', 'selectResolution'],
    ['videoFramerateMenu', 2, 'SelectFramerateMenu', 'selectFramerate'],
    ['videoBitrateMenu', 3, 'SelectBitrateMenu', 'selectBitrate'],
    ['audioJitterMenu', 3, 'SelectAudioJitterMenu', 'selectAudioJitter'],
    ['audioConfigMenu', 3, 'SelectAudioMenu', 'selectAudio'],
    ['videoCodecMenu', 3, 'SelectCodecMenu', 'selectCodec']
  ];
  for (const [id, count] of menus) f.add(id, count);
  const actions = [];
  f.c.isPopupMenuActive = id => id;
  f.c.clickElement = option => actions.push(option.id);
  f.c.closeActiveVisibleMenu = () => actions.push('close');
  f.c.closePopupMenu = id => actions.push(id);
  for (const [id, count, viewName, button] of menus) {
    const view = f.c.Views[viewName];
    assert(view, viewName);
    const list = view.view.func();
    assert.strictEqual(list.length, count, viewName + ' option count');
    assert.strictEqual(list[0], f.items[id][0], viewName + ' first option');
    assert.strictEqual(view.view.current(), f.items[id][0]);
    view.view.next();
    assert.strictEqual(view.view.current(), f.items[id][1], viewName + ' next');
    view.view.prev();
    assert.strictEqual(view.view.current(), f.items[id][0], viewName + ' previous');
    assert.strictEqual(view.isActive(), id);
    view.accept();
    view.back();
    assert.deepStrictEqual(actions.splice(0), [id + '-0', 'close', button]);
  }
  // A wrapper without a menu is inert rather than throwing through children[3].
  f.wrappers.videoResolutionMenu.closest = () => null;
  assert.strictEqual(f.c.Views.SelectResolutionMenu.view.func().length, 0);
  {
    const lifecycle = fixture();
    let soundsRunning = null;
    lifecycle.c.InterfaceSounds = {start() { soundsRunning = lifecycle.c.Navigation.isRunning(); }, stop() {}};
    lifecycle.c.Navigation.start();
    assert.strictEqual(soundsRunning, true, 'sound lifecycle starts after Navigation.isRunning');
    lifecycle.c.Navigation.stop();
  }
  // D-pad traversal must follow the rendered rows, including both wrap points.
  const pages = require('./fixtures/navigation-fixture.cjs').settingsPages();
  assert.deepStrictEqual(Object.keys(pages), ['BasicSettings', 'AudioSettings', 'InputSettings',
    'HostSettings', 'AdvancedSettings', 'AboutSettings']);
  assert.deepStrictEqual(Object.keys(f.c.Views).filter(name => /.+Settings$/.test(name)).sort(),
    Object.keys(pages).sort(), 'every settings view must have a category in the shipped HTML');
  for (const [name, visual] of Object.entries(pages)) {
    assert(visual.length, name + ' has visible rows');
    const view = f.c.Views[name];
    assert.deepStrictEqual(Array.from(view.view.func()), visual, name + ' follows visible row order');
    view.view.index = 0;
    for (let step = 1; step <= visual.length; step++) {
      view.down();
      assert.strictEqual(view.view.current(), visual[step % visual.length], name + ' D-pad down');
    }
    for (let step = 1; step <= visual.length; step++) {
      view.up();
      assert.strictEqual(view.view.current(), visual[(visual.length - step) % visual.length], name + ' D-pad up');
    }
  }
  {
    const late=fixture();let focus=0;
    late.c.focusElement=()=>focus++;
    late.c.Navigation.push(late.c.Views.HostSettings);
    late.c.Navigation.push(late.c.Views.DeleteHostDialog);
    late.c.Navigation.pop();
    late.timers.splice(0).forEach(fn=>fn());
    assert.strictEqual(focus,0,'closed dialog timers cannot blur the current opener before focusing hidden controls');
  }
  console.log('navigation_menu_test: popup lists, lifecycle and D-pad row order/wrap in all six settings categories PASS');
}
