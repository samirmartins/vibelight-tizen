'use strict';
// Menu visual theme state, resilient persistence, flash-free root attribute,
// Library/Settings selector UI, D-pad/remote navigation, Restore defaults and i18n sync.
// Pure DOM and storage only: no timers, no gameplay hooks and no jQuery/Material at load time.
const assert = require('assert'), fs = require('fs'), vm = require('vm');
const loadIndexApp = require('./fixtures/index-app.cjs');
const {load: loadNavigation} = require('./fixtures/navigation-fixture.cjs');

function makeDoc() {
  const attrs = Object.create(null), nodes = Object.create(null), docListeners = Object.create(null);
  function makeNode(id) {
    const nodeAttrs = Object.create(null), classes = new Set();
    return {
      id,
      textContent: '',
      hidden: id === 'themeMenu',
      onclick: null,
      classList: {
        add(c) { classes.add(c); },
        remove(c) { classes.delete(c); },
        toggle(c, on) { if (on) classes.add(c); else classes.delete(c); },
        contains(c) { return classes.has(c); }
      },
      setAttribute(k, v) { nodeAttrs[k] = String(v); },
      getAttribute(k) { return k in nodeAttrs ? nodeAttrs[k] : null; },
      contains(target) { return target === this || (id === 'themeControl' && target && /^(?:theme|layout-)/.test(target.id || '')); },
      getClientRects() { return id === 'settings-list' ? [] : [{width: 10, height: 10}]; }
    };
  }
  ['themeControl', 'themeMenu', 'themeName', 'themeSwatch', 'themeBtn', 'themeSettingsBtn', 'layoutSettingsBtn', 'settings-list',
    'header-logo', 'wasmSpinnerLogo',
    'layout-showcase-rail', 'layout-dashboard-tiles', 'layout-carousel', 'layout-grid-classic',
    'theme-classic', 'theme-midnight', 'theme-emerald', 'theme-prism'].forEach(id => {
    nodes[id] = makeNode(id);
  });
  return {
    nodes,
    listeners: docListeners,
    documentElement: {
      dataset: attrs,
      setAttribute(k, v) {
        attrs[k] = String(v);
        if (k === 'data-theme') attrs.theme = String(v);
      },
      getAttribute(k) { return k in attrs ? attrs[k] : null; }
    },
    getElementById(id) { return nodes[id] || null; },
    addEventListener(type, fn) { docListeners[type] = fn; },
    removeEventListener(type, fn) { if (docListeners[type] === fn) delete docListeners[type]; }
  };
}

function makeStore(initial = {}, brokenRead = false, brokenWrite = false) {
  const data = Object.assign(Object.create(null), initial);
  return {
    data,
    getItem(k) {
      if (brokenRead) throw new Error('storage read blocked');
      return Object.prototype.hasOwnProperty.call(data, k) ? data[k] : null;
    },
    setItem(k, v) {
      if (brokenWrite) throw new Error('storage write blocked');
      data[k] = String(v);
    }
  };
}

function loadThemes(options = {}) {
  const source = fs.readFileSync('wasm/platform/themes.js', 'utf8');
  const document = options.document !== undefined ? options.document : makeDoc();
  const localStorage = options.localStorage !== undefined ? options.localStorage : makeStore();
  const navStack = [], focused = [], navChanges = [];
  const context = vm.createContext({
    String, Array, Object,
    document,
    localStorage,
    MenuI18n: options.MenuI18n,
    isInGame: !!options.isInGame,
    isDialogOpen: !!options.isDialogOpen,
    ConsoleLibrary: options.ConsoleLibrary || {visible: () => true, focusNav: () => {}},
    Views: options.Views || {
      AppsNav: {id: 'AppsNav', view: {index: 0, func: () => ['libraryPCsBtn', 'themeBtn', 'languageBtn', 'settingsBtn']}},
      HostsNav: {id: 'HostsNav', view: {index: 0, func: () => ['themeBtn', 'languageBtn', 'settingsBtn']}},
      SettingsNav: {id: 'SettingsNav', view: {index: 0, func: () => ['goBackBtn', 'themeBtn', 'languageBtn']}}
    },
    Navigation: options.Navigation || {
      push(v) { navStack.push(v); if (v && v.enter) v.enter(); },
      pop() { return navStack.pop(); },
      change(v) { navChanges.push(v); }
    },
    focusElement(target) { focused.push(target); }
  });
  context.window = context;
  vm.runInContext(source, context, {filename: 'wasm/platform/themes.js'});
  return {api: context.VibeLightThemes, document, localStorage, context, navStack, focused, navChanges};
}

// 1. Canonical neutral identifiers, labels and validation.
{
  const {api} = loadThemes();
  assert.strictEqual(api.KEY, 'vibelight.theme.v1');
  assert.strictEqual(api.DEFAULT, 'prism');
  assert.deepStrictEqual(Array.from(api.THEMES), ['prism', 'emerald', 'midnight', 'classic']);

  for (const id of ['classic', 'midnight', 'emerald', 'prism']) {
    assert.strictEqual(api.valid(id), true, id + ' must be valid');
  }
  for (const bad of ['', 'neon', 'default', '__proto__', 'constructor', 'prototype', null, undefined, 42, {}]) {
    assert.strictEqual(api.valid(bad), false, String(bad) + ' must be rejected');
  }

  assert.strictEqual(api.label('classic'), 'Classic');
  assert.strictEqual(api.label('midnight'), 'Midnight');
  assert.strictEqual(api.label('emerald'), 'Emerald');
  assert.strictEqual(api.label('prism'), 'Prism');
  assert.strictEqual(api.label('bogus'), 'Prism');

  assert.strictEqual(api.shortLabel('classic'), 'Classic');
  assert.strictEqual(api.shortLabel('midnight'), 'Midnight');
  assert.strictEqual(api.shortLabel('emerald'), 'Emerald');
  assert.strictEqual(api.shortLabel('prism'), 'Prism');
  assert.strictEqual(api.shortLabel('bogus'), 'Prism');

  assert.strictEqual(api.layoutMode('classic'), 'grid-classic');
  assert.strictEqual(api.layoutMode('midnight'), 'showcase-rail');
  assert.strictEqual(api.layoutMode('emerald'), 'dashboard-tiles');
  assert.strictEqual(api.layoutMode('prism'), 'carousel');
  assert.strictEqual(api.layoutMode('bogus'), 'dashboard-tiles');

  assert.strictEqual(api.LAYOUT_KEY, 'vibelight.layout.v1');
  assert.strictEqual(api.DEFAULT_LAYOUT, 'dashboard-tiles');
  assert.deepStrictEqual(Array.from(api.LAYOUTS), ['dashboard-tiles', 'grid-classic', 'showcase-rail', 'carousel']);
  for (const layout of ['dashboard-tiles', 'grid-classic', 'showcase-rail', 'carousel']) {
    assert.strictEqual(api.validLayout(layout), true, layout + ' must be valid layout');
  }
  for (const bad of ['', 'classic', 'midnight', '__proto__', null, undefined, 42]) {
    assert.strictEqual(api.validLayout(bad), false, String(bad) + ' must be rejected layout');
  }
  assert.strictEqual(api.layoutLabel('showcase-rail'), 'Showcase');
  assert.strictEqual(api.layoutLabel('dashboard-tiles'), 'Split');
  assert.strictEqual(api.layoutLabel('carousel'), 'Carousel');
  assert.strictEqual(api.layoutLabel('grid-classic'), 'Grid');
  assert.strictEqual(api.layoutLabel('bogus'), 'Split');
}

// 1b. Independent layout + color state, v5.0.0 migration, applyAppearance and reset.
{
  const migratedEmerald = loadThemes({localStorage: makeStore({'vibelight.theme.v1': 'emerald'})});
  assert.strictEqual(migratedEmerald.api.current(), 'emerald');
  assert.strictEqual(migratedEmerald.api.currentLayout(), 'dashboard-tiles');
  assert.strictEqual(migratedEmerald.api.layoutMode(), 'dashboard-tiles');
  assert.strictEqual(migratedEmerald.document.documentElement.getAttribute('data-theme'), 'emerald');
  assert.strictEqual(migratedEmerald.document.documentElement.getAttribute('data-library-layout'), 'dashboard-tiles');

  const migratedPrism = loadThemes({localStorage: makeStore({'vibelight.theme.v1': 'prism'})});
  assert.strictEqual(migratedPrism.api.currentLayout(), 'carousel');

  const mixed = loadThemes({localStorage: makeStore({'vibelight.theme.v1': 'midnight', 'vibelight.layout.v1': 'dashboard-tiles'})});
  assert.strictEqual(mixed.api.current(), 'midnight');
  assert.strictEqual(mixed.api.currentLayout(), 'dashboard-tiles');
  assert.strictEqual(mixed.document.documentElement.getAttribute('data-theme'), 'midnight');
  assert.strictEqual(mixed.document.documentElement.getAttribute('data-library-layout'), 'dashboard-tiles');

  const layoutChanges = [];
  const decoupled = loadThemes({
    ConsoleLibrary: {visible: () => true, focusNav: () => {}, onThemeLayoutChange: m => layoutChanges.push(m)}
  });
  layoutChanges.length = 0;
  assert.strictEqual(decoupled.api.chooseLayout('showcase-rail'), 'showcase-rail');
  assert.strictEqual(decoupled.api.currentLayout(), 'showcase-rail');
  assert.strictEqual(decoupled.api.current(), 'prism', 'chooseLayout preserves color palette');
  assert.strictEqual(decoupled.localStorage.data[decoupled.api.LAYOUT_KEY], 'showcase-rail');
  assert.strictEqual(decoupled.document.documentElement.getAttribute('data-library-layout'), 'showcase-rail');
  assert.strictEqual(decoupled.document.documentElement.getAttribute('data-theme'), 'prism');
  assert.deepStrictEqual(layoutChanges, ['showcase-rail']);

  assert.strictEqual(decoupled.api.choose('emerald'), 'emerald');
  assert.strictEqual(decoupled.api.current(), 'emerald');
  assert.strictEqual(decoupled.api.currentLayout(), 'showcase-rail', 'choose color preserves layout');
  assert.strictEqual(decoupled.document.documentElement.getAttribute('data-theme'), 'emerald');
  assert.strictEqual(decoupled.document.documentElement.getAttribute('data-library-layout'), 'showcase-rail');

  assert.strictEqual(decoupled.api.chooseLayout('bogus'), 'showcase-rail');
  decoupled.api.applyAppearance('carousel', 'classic');
  assert.strictEqual(decoupled.document.documentElement.getAttribute('data-library-layout'), 'carousel');
  assert.strictEqual(decoupled.document.documentElement.getAttribute('data-theme'), 'classic');

  assert.strictEqual(decoupled.api.reset(), 'prism');
  assert.strictEqual(decoupled.api.current(), 'prism');
  assert.strictEqual(decoupled.api.currentLayout(), 'dashboard-tiles');
  assert.strictEqual(decoupled.localStorage.data[decoupled.api.KEY], 'prism');
  assert.strictEqual(decoupled.localStorage.data[decoupled.api.LAYOUT_KEY], 'dashboard-tiles');
  assert.strictEqual(decoupled.document.documentElement.getAttribute('data-theme'), 'prism');
  assert.strictEqual(decoupled.document.documentElement.getAttribute('data-library-layout'), 'dashboard-tiles');
}

// 2. Immediate flash-free application at script load time (saved, empty, corrupt or blocked storage).
{
  const saved = loadThemes({localStorage: makeStore({'vibelight.theme.v1': 'classic'})});
  assert.strictEqual(saved.document.documentElement.getAttribute('data-theme'), 'classic');
  assert.strictEqual(saved.document.documentElement.getAttribute('data-library-layout'), 'grid-classic');
  assert.strictEqual(saved.api.current(), 'classic');

  const empty = loadThemes({localStorage: makeStore()});
  assert.strictEqual(empty.document.documentElement.getAttribute('data-theme'), 'prism');
  assert.strictEqual(empty.document.documentElement.getAttribute('data-library-layout'), 'dashboard-tiles');
  assert.strictEqual(empty.api.current(), 'prism');

  const corrupt = loadThemes({localStorage: makeStore({'vibelight.theme.v1': '__proto__'})});
  assert.strictEqual(corrupt.document.documentElement.getAttribute('data-theme'), 'prism');
  assert.strictEqual(corrupt.api.current(), 'prism');

  const blocked = loadThemes({localStorage: makeStore({}, true, true)});
  assert.strictEqual(blocked.document.documentElement.getAttribute('data-theme'), 'prism');
  assert.strictEqual(blocked.api.current(), 'prism');
}

// 3. Choosing, rejecting invalid values, cycling in order and resetting to default (prism + dashboard-tiles).
{
  const {api, document, localStorage} = loadThemes();
  if (document.listeners.DOMContentLoaded) document.listeners.DOMContentLoaded();
  assert.strictEqual(document.nodes.themeName.textContent, 'Appearance');
  assert.strictEqual(document.nodes.layoutSettingsBtn.textContent, 'Split');
  assert.strictEqual(document.nodes.themeSettingsBtn.textContent, 'Prism');
  assert.strictEqual(document.nodes['header-logo'].getAttribute('src'), 'static/res/vibelight-mark-prism.svg');
  assert.strictEqual(document.nodes.wasmSpinnerLogo.getAttribute('src'), 'static/res/vibelight-splash-prism.svg');
  assert.strictEqual(document.nodes['layout-dashboard-tiles'].getAttribute('aria-checked'), 'true');
  assert.strictEqual(document.nodes['layout-grid-classic'].getAttribute('aria-checked'), 'false');
  assert.strictEqual(document.nodes['theme-prism'].getAttribute('aria-checked'), 'true');
  assert.strictEqual(document.nodes['theme-classic'].getAttribute('aria-checked'), 'false');

  assert.strictEqual(api.choose('emerald'), 'emerald');
  assert.strictEqual(localStorage.data[api.KEY], 'emerald');
  assert.strictEqual(document.documentElement.getAttribute('data-theme'), 'emerald');
  assert.strictEqual(document.nodes['header-logo'].getAttribute('src'), 'static/res/vibelight-mark-emerald.svg');
  assert.strictEqual(document.nodes.wasmSpinnerLogo.getAttribute('src'), 'static/res/vibelight-splash-emerald.svg');
  assert.strictEqual(document.nodes.themeName.textContent, 'Appearance');
  assert.strictEqual(document.nodes.themeSwatch.getAttribute('data-theme-swatch'), 'emerald');
  assert.strictEqual(document.nodes.themeSettingsBtn.textContent, 'Emerald');
  assert.strictEqual(document.nodes.themeBtn.getAttribute('aria-label'), 'Appearance: Split · Emerald');
  assert.strictEqual(document.nodes['theme-emerald'].getAttribute('aria-checked'), 'true');
  assert.strictEqual(document.nodes['theme-prism'].getAttribute('aria-checked'), 'false');

  assert.strictEqual(api.choose('__proto__'), 'emerald');
  assert.strictEqual(api.choose('unknown'), 'emerald');
  assert.strictEqual(localStorage.data[api.KEY], 'emerald');
  assert.strictEqual(document.documentElement.getAttribute('data-theme'), 'emerald');

  assert.strictEqual(api.cycle(), 'midnight');
  assert.strictEqual(document.documentElement.getAttribute('data-theme'), 'midnight');
  assert.strictEqual(document.nodes['header-logo'].getAttribute('src'), 'static/res/vibelight-mark-midnight.svg');
  assert.strictEqual(document.nodes.wasmSpinnerLogo.getAttribute('src'), 'static/res/vibelight-splash-midnight.svg');
  assert.strictEqual(api.cycle(), 'classic');
  assert.strictEqual(document.documentElement.getAttribute('data-theme'), 'classic');
  assert.strictEqual(document.nodes['header-logo'].getAttribute('src'), 'static/res/vibelight-mark.png');
  assert.strictEqual(document.nodes.wasmSpinnerLogo.getAttribute('src'), 'static/res/vibelight-splash.png');
  assert.strictEqual(api.cycle(), 'prism');
  assert.strictEqual(document.documentElement.getAttribute('data-theme'), 'prism');
  assert.strictEqual(api.cycle(), 'emerald');

  assert.strictEqual(api.reset(), 'prism');
  assert.strictEqual(api.current(), 'prism');
  assert.strictEqual(localStorage.data[api.KEY], 'prism');
  assert.strictEqual(document.documentElement.getAttribute('data-theme'), 'prism');
  assert.strictEqual(document.nodes.themeSettingsBtn.textContent, 'Prism');
}

// 4. Storage write failure still applies the chosen theme for the active session without throwing.
{
  const {api, document} = loadThemes({localStorage: makeStore({}, false, true)});
  assert.doesNotThrow(() => api.choose('midnight'));
  assert.strictEqual(api.current(), 'midnight');
  assert.strictEqual(document.documentElement.getAttribute('data-theme'), 'midnight');
  assert.strictEqual(document.nodes.themeName.textContent, 'Appearance');
  assert.strictEqual(document.nodes.themeSettingsBtn.textContent, 'Midnight');
  assert.doesNotThrow(() => api.reset());
  assert.strictEqual(api.current(), 'prism');
  assert.strictEqual(document.documentElement.getAttribute('data-theme'), 'prism');
}

// 5. Missing DOM nodes or missing document/storage never crash the module.
{
  const bare = loadThemes({document: null, localStorage: null});
  assert.strictEqual(bare.api.current(), 'prism');
  assert.strictEqual(bare.api.choose('classic'), 'classic');
  assert.strictEqual(bare.api.reset(), 'prism');
}

// 6. 2-column appearance picker (Layout | Colors): live preview, left/right column switch, accept saves both, back reverts both.
{
  const {api, document, localStorage, context, navStack, focused} = loadThemes();
  document.listeners.DOMContentLoaded();

  api.open('themeBtn');
  assert.strictEqual(api.isOpen(), true);
  assert.strictEqual(document.nodes.themeMenu.hidden, false);
  assert.strictEqual(document.nodes.themeBtn.getAttribute('aria-expanded'), 'true');
  assert.strictEqual(context.isDialogOpen, true);
  assert.strictEqual(navStack.length, 1);
  assert.strictEqual(focused[focused.length - 1], 'layout-dashboard-tiles', 'header opener starts on active layout (Split)');

  // Move down in Layout column -> live preview Grid (grid-classic), color stays prism
  navStack[0].down();
  assert.strictEqual(focused[focused.length - 1], 'layout-grid-classic');
  assert.strictEqual(document.documentElement.getAttribute('data-library-layout'), 'grid-classic', 'down previews Grid layout live');
  assert.strictEqual(document.documentElement.getAttribute('data-theme'), 'prism', 'layout preview keeps color intact');
  assert.strictEqual(localStorage.data[api.LAYOUT_KEY], undefined, 'live preview does not persist until accepted');

  // Press right -> jump to Colors column without closing, preview emerald while keeping Grid layout
  navStack[0].right();
  assert.strictEqual(api.isOpen(), true, 'right switches to Colors column without closing');
  assert.strictEqual(focused[focused.length - 1], 'theme-prism');
  navStack[0].down();
  assert.strictEqual(focused[focused.length - 1], 'theme-emerald');
  assert.strictEqual(document.documentElement.getAttribute('data-theme'), 'emerald', 'down in Colors column previews emerald live');
  assert.strictEqual(document.documentElement.getAttribute('data-library-layout'), 'grid-classic', 'color preview keeps previewed Grid layout');
  navStack[0].accept();

  assert.strictEqual(api.isOpen(), false);
  assert.strictEqual(document.nodes.themeMenu.hidden, true);
  assert.strictEqual(document.nodes.themeBtn.getAttribute('aria-expanded'), 'false');
  assert.strictEqual(document.nodes['theme-emerald'].classList.contains('hovered'), false, 'closing clears hovered class');
  assert.strictEqual(context.isDialogOpen, false);
  assert.strictEqual(navStack.length, 0);
  assert.strictEqual(api.currentLayout(), 'grid-classic');
  assert.strictEqual(api.current(), 'emerald');
  assert.strictEqual(localStorage.data[api.LAYOUT_KEY], 'grid-classic');
  assert.strictEqual(localStorage.data[api.KEY], 'emerald');
  assert.strictEqual(focused[focused.length - 1], 'themeBtn', 'focus returns to library button');

  // Settings Colors opener starts on active color, previews both axes and Back reverts BOTH
  api.openSettings();
  assert.strictEqual(api.isOpen(), true);
  assert.strictEqual(document.nodes.themeMenu.classList.contains('theme-menu-centered'), true, 'settings opener centers menu');
  assert.strictEqual(focused[focused.length - 1], 'theme-emerald', 'Colors opener focuses active color');
  navStack[0].down();
  assert.strictEqual(document.documentElement.getAttribute('data-theme'), 'midnight', 'previews midnight before cancel');
  navStack[0].left();
  assert.strictEqual(focused[focused.length - 1], 'layout-grid-classic', 'left switches back to Layout column');
  navStack[0].down();
  assert.strictEqual(document.documentElement.getAttribute('data-library-layout'), 'showcase-rail', 'previews showcase before cancel');
  navStack[0].back();
  assert.strictEqual(api.isOpen(), false);
  assert.strictEqual(document.nodes.themeMenu.classList.contains('theme-menu-centered'), false, 'centered class cleared on close');
  assert.strictEqual(document.nodes['layout-showcase-rail'].classList.contains('hovered'), false, 'cancel clears hovered class');
  assert.strictEqual(api.current(), 'emerald', 'back keeps previous color');
  assert.strictEqual(api.currentLayout(), 'grid-classic', 'back keeps previous layout');
  assert.strictEqual(document.documentElement.getAttribute('data-theme'), 'emerald', 'back restores previewed color');
  assert.strictEqual(document.documentElement.getAttribute('data-library-layout'), 'grid-classic', 'back restores previewed layout');
  assert.strictEqual(focused[focused.length - 1], 'themeSettingsBtn', 'focus returns to colors settings button');

  // Settings Layout opener starts on active layout and returns focus to layoutSettingsBtn
  api.openLayoutSettings();
  assert.strictEqual(api.isOpen(), true);
  assert.strictEqual(focused[focused.length - 1], 'layout-grid-classic', 'Layout opener focuses active layout');
  navStack[0].back();
  assert.strictEqual(focused[focused.length - 1], 'layoutSettingsBtn', 'focus returns to layout settings button');

  context.isInGame = true;
  api.open('themeBtn');
  assert.strictEqual(api.isOpen(), false, 'blocked while in game');
  assert.strictEqual(document.nodes.themeMenu.hidden, true);
}

// 7. Page markup, script order and navigation lists (Library bar, Hosts bar, Settings bar and AboutSettings).
{
  const html = fs.readFileSync('wasm/index.html', 'utf8');
  assert.strictEqual(html.split('id="themeBtn"').length - 1, 1, 'one themeBtn in header');
  assert.strictEqual(html.split('id="themeMenu"').length - 1, 1, 'one themeMenu in header');
  assert.strictEqual(html.split('id="layoutSettingsBtn"').length - 1, 1, 'one layoutSettingsBtn in settings');
  assert.strictEqual(html.split('id="themeSettingsBtn"').length - 1, 1, 'one themeSettingsBtn in settings');
  for (const id of ['dashboard-tiles', 'grid-classic', 'showcase-rail', 'carousel']) {
    assert(html.includes('id="layout-' + id + '"'), 'layout radio option ' + id + ' in markup');
  }
  for (const id of ['prism', 'emerald', 'midnight', 'classic']) {
    assert(html.includes('id="theme-' + id + '"'), 'theme radio option ' + id + ' in markup');
  }
  const layoutOrder = [...html.matchAll(/id="layout-(dashboard-tiles|grid-classic|showcase-rail|carousel)"/g)].map(m => m[1]);
  assert.deepStrictEqual(layoutOrder, ['dashboard-tiles', 'grid-classic', 'showcase-rail', 'carousel'], 'Layout order in #themeMenu');
  const menuOrder = [...html.matchAll(/id="theme-(prism|emerald|midnight|classic)"/g)].map(m => m[1]);
  assert.deepStrictEqual(menuOrder, ['prism', 'emerald', 'midnight', 'classic'], 'Color order in #themeMenu');
  const about = html.slice(html.indexOf('id="aboutSettings"'), html.indexOf('Information and help'));
  assert(about.indexOf('id="languageSettingsBtn"') > 0 &&
    about.indexOf('id="languageSettingsBtn"') < about.indexOf('id="layoutSettingsBtn"') &&
    about.indexOf('id="layoutSettingsBtn"') < about.indexOf('id="themeSettingsBtn"') &&
    about.indexOf('id="themeSettingsBtn"') < about.indexOf('id="interfaceSoundsBtn"'),
    'layoutSettingsBtn and themeSettingsBtn sit between Language and Interface sounds in Preferences');
  assert(html.includes('src="platform/themes.js"'), 'index.html loads platform/themes.js');
  assert(html.indexOf('src="platform/menu-i18n.js"') < html.indexOf('src="platform/themes.js"'),
    'themes.js loads after menu-i18n.js');

  let homeDisplay = 'none';
  const {views} = loadNavigation({document: {getElementById: id => id === 'libraryHomeBtn' ? {style: {display: homeDisplay}} : null}});
  const aboutList = views.AboutSettings.view.func();
  assert(aboutList.indexOf('languageSettingsBtn') >= 0 &&
    aboutList.indexOf('languageSettingsBtn') + 1 === aboutList.indexOf('layoutSettingsBtn') &&
    aboutList.indexOf('layoutSettingsBtn') + 1 === aboutList.indexOf('themeSettingsBtn') &&
    aboutList.indexOf('themeSettingsBtn') + 1 === aboutList.indexOf('interfaceSoundsBtn'),
    'AboutSettings D-pad order matches visual rows');

  const hostsListHidden = Array.from(views.HostsNav.view.func());
  assert.deepStrictEqual(hostsListHidden, ['themeBtn', 'languageBtn', 'settingsBtn'],
    'HostsNav places themeBtn before languageBtn when home is hidden');
  homeDisplay = 'inline-flex';
  const hostsListVisible = Array.from(views.HostsNav.view.func());
  assert.deepStrictEqual(hostsListVisible, ['libraryHomeBtn', 'themeBtn', 'languageBtn', 'settingsBtn'],
    'HostsNav keeps libraryHomeBtn first and themeBtn before languageBtn');

  const settingsNavList = views.SettingsNav.view.func();
  assert(settingsNavList.indexOf('themeBtn') >= 0 && settingsNavList.indexOf('themeBtn') + 1 === settingsNavList.indexOf('languageBtn'),
    'SettingsNav places themeBtn right before languageBtn');
}

// 8. Real index.js wiring via shared fixture: Settings button opens selector, Restore defaults resets theme.
{
  let opened = 0, openedLayout = 0, resets = 0;
  const VibeLightThemes = {
    openSettings() { opened++; },
    openLayoutSettings() { openedLayout++; },
    reset() { resets++; }
  };
  const {handlers} = loadIndexApp.attachListeners({VibeLightThemes});
  assert.strictEqual(typeof handlers['#layoutSettingsBtn click'], 'function', 'layoutSettingsBtn click wired');
  handlers['#layoutSettingsBtn click']();
  assert.strictEqual(openedLayout, 1, 'layoutSettingsBtn opens layout selector');
  assert.strictEqual(typeof handlers['#themeSettingsBtn click'], 'function', 'themeSettingsBtn click wired');
  handlers['#themeSettingsBtn click']();
  assert.strictEqual(opened, 1, 'themeSettingsBtn opens colors selector');

  loadIndexApp.restoreDefaults({VibeLightThemes});
  assert.strictEqual(resets, 1, 'Restore defaults resets theme to default');

  assert.doesNotThrow(() => loadIndexApp.attachListeners());
  assert.doesNotThrow(() => loadIndexApp.restoreDefaults());
}

// 9. Live localization sync across en, pt-BR and es using real MenuTranslations + MenuI18n.
{
  const document = makeDoc();
  const makeLangNode = id => {
    const attrs = Object.create(null), classes = new Set();
    return {
      id, src: '', textContent: '', hidden: id === 'languageMenu', onclick: null,
      classList: {toggle(c, on) { if (on) classes.add(c); else classes.delete(c); }},
      setAttribute(k, v) { attrs[k] = String(v); },
      getAttribute(k) { return k in attrs ? attrs[k] : null; },
      contains() { return false; }
    };
  };
  ['languageControl', 'languageBtn', 'languageFlag', 'languageName', 'languageMenu', 'languageSettingsBtn',
    'language-en', 'language-pt-BR', 'language-es', 'loadingSpinnerMessage'].forEach(id => {
    document.nodes[id] = makeLangNode(id);
  });
  document.body = {nodeType: 1, childNodes: [], closest: () => null, getAttribute: () => null};
  document.hidden = false;
  const domReady = [];
  document.addEventListener = (type, fn) => {
    if (type === 'DOMContentLoaded') domReady.push(fn);
    else document.listeners[type] = fn;
  };
  const localStorage = makeStore({'vibelight.language.v1': 'en', 'vibelight.theme.v1': 'midnight'});
  const context = vm.createContext({
    String, Array, Object, RegExp, WeakMap,
    document, localStorage,
    navigator: {language: 'en-US'},
    isInGame: false, isDialogOpen: false,
    MutationObserver: function() { return {observe() {}, disconnect() {}, takeRecords() { return []; }}; },
    Navigation: {push() {}, pop() {}, change() {}},
    Views: {AppsNav: {}, HostsNav: {}, SettingsNav: {}},
    ConsoleLibrary: {visible: () => true, focusNav() {}},
    focusElement() {}
  });
  context.window = context;
  for (const script of ['wasm/platform/menu-translations.js', 'wasm/platform/menu-i18n.js', 'wasm/platform/themes.js']) {
    vm.runInContext(fs.readFileSync(script, 'utf8'), context, {filename: script});
  }
  domReady.forEach(fn => fn());

  assert.strictEqual(context.VibeLightThemes.current(), 'midnight');
  assert.strictEqual(document.nodes.layoutSettingsBtn.textContent, 'Showcase');
  assert.strictEqual(document.nodes.themeSettingsBtn.textContent, 'Midnight');
  assert.strictEqual(document.nodes.themeName.textContent, 'Appearance');
  assert.strictEqual(document.nodes.themeBtn.getAttribute('aria-label'), 'Appearance: Showcase · Midnight');

  context.MenuI18n.choose('pt-BR');
  assert.strictEqual(context.VibeLightThemes.current(), 'midnight', 'theme survives language switch');
  assert.strictEqual(document.nodes.layoutSettingsBtn.textContent, 'Vitrine');
  assert.strictEqual(document.nodes.themeSettingsBtn.textContent, 'Meia-noite');
  assert.strictEqual(document.nodes.themeName.textContent, 'Aparência');
  assert.strictEqual(document.nodes.themeBtn.getAttribute('aria-label'), 'Aparência: Vitrine · Meia-noite');

  context.MenuI18n.choose('es');
  assert.strictEqual(document.nodes.layoutSettingsBtn.textContent, 'Vitrina');
  assert.strictEqual(document.nodes.themeSettingsBtn.textContent, 'Medianoche');
  assert.strictEqual(document.nodes.themeName.textContent, 'Apariencia');
  assert.strictEqual(document.nodes.themeBtn.getAttribute('aria-label'), 'Apariencia: Vitrina · Medianoche');

  context.VibeLightThemes.choose('classic');
  context.VibeLightThemes.chooseLayout('dashboard-tiles');
  assert.strictEqual(document.nodes.layoutSettingsBtn.textContent, 'Panel');
  assert.strictEqual(document.nodes.themeSettingsBtn.textContent, 'Clásico');
  assert.strictEqual(document.nodes.themeName.textContent, 'Apariencia');
  assert.strictEqual(document.nodes.themeBtn.getAttribute('aria-label'), 'Apariencia: Panel · Clásico');

  context.MenuI18n.choose('en');
  assert.strictEqual(document.nodes.layoutSettingsBtn.textContent, 'Split');
  assert.strictEqual(document.nodes.themeSettingsBtn.textContent, 'Classic');
  assert.strictEqual(document.nodes.themeBtn.getAttribute('aria-label'), 'Appearance: Split · Classic');

  context.MenuI18n.stop();
  context.MenuI18n.choose('pt-BR');
  assert.strictEqual(document.nodes.themeSettingsBtn.textContent, 'Classic');
}

console.log('themes_test: 4 neutral themes (Midnight default), storage, selector, D-pad nav, restore defaults and i18n PASS');
