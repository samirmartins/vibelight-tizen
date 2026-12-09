// Menu-only visual themes. Applies the saved theme attribute at parse time so the TV
// never flashes unthemed surfaces on load. No timers, animations, jQuery or gameplay work.
var VibeLightThemes = (function() {
  'use strict';
  var KEY = 'vibelight.theme.v1';
  var LAYOUT_KEY = 'vibelight.layout.v1';
  var DEFAULT = 'prism';
  var DEFAULT_LAYOUT = 'dashboard-tiles';
  var THEMES = ['prism', 'emerald', 'midnight', 'classic'];
  var LAYOUTS = ['dashboard-tiles', 'grid-classic', 'showcase-rail', 'carousel'];
  var LABELS = {
    classic: 'Classic',
    midnight: 'Midnight',
    emerald: 'Emerald',
    prism: 'Prism'
  };
  var LAYOUT_LABELS = {
    'showcase-rail': 'Showcase',
    'dashboard-tiles': 'Split',
    carousel: 'Carousel',
    'grid-classic': 'Grid'
  };
  var LAYOUT_MODES = {
    classic: 'grid-classic',
    midnight: 'showcase-rail',
    emerald: 'dashboard-tiles',
    prism: 'carousel'
  };
  var BRAND_MARKS = {
    classic: 'static/res/vibelight-mark.png',
    midnight: 'static/res/vibelight-mark-midnight.svg',
    emerald: 'static/res/vibelight-mark-emerald.svg',
    prism: 'static/res/vibelight-mark-prism.svg'
  };
  var BRAND_SPLASHES = {
    classic: 'static/res/vibelight-splash.png',
    midnight: 'static/res/vibelight-splash-midnight.svg',
    emerald: 'static/res/vibelight-splash-emerald.svg',
    prism: 'static/res/vibelight-splash-prism.svg'
  };

  var defaultDoc = typeof document !== 'undefined' ? document : null;
  var defaultStore = null;
  try { defaultStore = typeof localStorage !== 'undefined' ? localStorage : null; } catch (e) {}

  var opened = false;
  var activeCol = 0;
  var selectedLayout = 0;
  var selectedTheme = 0;
  var returnFocus = 'themeBtn';
  var savedBeforeOpen = null;

  function valid(value) {
    return typeof value === 'string' && THEMES.indexOf(value) !== -1;
  }

  function validLayout(value) {
    return typeof value === 'string' && LAYOUTS.indexOf(value) !== -1;
  }

  function label(value) {
    return LABELS[valid(value) ? value : DEFAULT];
  }

  function layoutLabel(value) {
    return LAYOUT_LABELS[validLayout(value) ? value : DEFAULT_LAYOUT];
  }

  function shortLabel(value) {
    return label(value);
  }

  function layoutMode(value) {
    if (arguments.length === 0) return activeLayout;
    if (validLayout(value)) return value;
    if (valid(value)) return LAYOUT_MODES[value] || DEFAULT_LAYOUT;
    return DEFAULT_LAYOUT;
  }

  function translate(value) {
    if (typeof MenuI18n !== 'undefined' && MenuI18n && typeof MenuI18n.text === 'function') {
      return MenuI18n.text(value);
    }
    return value;
  }

  function readSaved(storage) {
    try {
      var value = storage && storage.getItem(KEY);
      return valid(value) ? value : null;
    } catch (e) {
      return null;
    }
  }

  function writeSaved(storage, value) {
    if (!valid(value) || !storage) return false;
    try {
      storage.setItem(KEY, value);
      return true;
    } catch (e) {
      return false;
    }
  }

  function readSavedLayout(storage, fallbackTheme) {
    try {
      var value = storage && storage.getItem(LAYOUT_KEY);
      if (validLayout(value)) return value;
    } catch (e) {}
    if (valid(fallbackTheme)) return LAYOUT_MODES[fallbackTheme] || DEFAULT_LAYOUT;
    return DEFAULT_LAYOUT;
  }

  function writeSavedLayout(storage, value) {
    if (!validLayout(value) || !storage) return false;
    try {
      storage.setItem(LAYOUT_KEY, value);
      return true;
    } catch (e) {
      return false;
    }
  }

  var savedInitialTheme = readSaved(defaultStore);
  var activeTheme = savedInitialTheme || DEFAULT;
  var activeLayout = readSavedLayout(defaultStore, savedInitialTheme);

  function current(storage) {
    if (arguments.length > 0 && storage !== defaultStore) {
      return readSaved(storage) || DEFAULT;
    }
    return activeTheme;
  }

  function currentLayout(storage) {
    if (arguments.length > 0 && storage !== defaultStore) {
      return readSavedLayout(storage, readSaved(storage));
    }
    return activeLayout;
  }

  function nextTheme(value) {
    var index = THEMES.indexOf(valid(value) ? value : activeTheme);
    return THEMES[(index + 1) % THEMES.length];
  }

  function sync(value, doc, layoutValue) {
    var d = arguments.length > 1 ? doc : defaultDoc;
    var theme = valid(value) ? value : activeTheme;
    var layout = validLayout(layoutValue) ? layoutValue : activeLayout;
    if (!d || typeof d.getElementById !== 'function') return theme;

    var appearanceText = translate('Appearance');
    var colorText = translate(label(theme));
    var layoutText = translate(layoutLabel(layout));

    var nameNode = d.getElementById('themeName');
    if (nameNode) nameNode.textContent = appearanceText;

    var swatchNode = d.getElementById('themeSwatch');
    if (swatchNode && typeof swatchNode.setAttribute === 'function') {
      swatchNode.setAttribute('data-theme-swatch', theme);
    }

    var toolbarBtn = d.getElementById('themeBtn');
    if (toolbarBtn && typeof toolbarBtn.setAttribute === 'function') {
      toolbarBtn.setAttribute('aria-label', appearanceText + ': ' + layoutText + ' · ' + colorText);
    }

    var layoutSettingsBtn = d.getElementById('layoutSettingsBtn');
    if (layoutSettingsBtn) layoutSettingsBtn.textContent = layoutText;

    var settingsBtn = d.getElementById('themeSettingsBtn');
    if (settingsBtn) settingsBtn.textContent = colorText;

    var headerLogo = d.getElementById('header-logo');
    if (headerLogo && typeof headerLogo.setAttribute === 'function') {
      headerLogo.setAttribute('src', BRAND_MARKS[theme] || BRAND_MARKS.classic);
    }

    var splashLogo = d.getElementById('wasmSpinnerLogo');
    if (splashLogo && typeof splashLogo.setAttribute === 'function') {
      splashLogo.setAttribute('src', BRAND_SPLASHES[theme] || BRAND_SPLASHES.classic);
    }

    for (var i = 0; i < LAYOUTS.length; i++) {
      var lItem = d.getElementById('layout-' + LAYOUTS[i]);
      if (lItem && typeof lItem.setAttribute === 'function') {
        lItem.setAttribute('aria-checked', String(LAYOUTS[i] === layout));
      }
    }
    for (var j = 0; j < THEMES.length; j++) {
      var item = d.getElementById('theme-' + THEMES[j]);
      if (item && typeof item.setAttribute === 'function') {
        item.setAttribute('aria-checked', String(THEMES[j] === theme));
      }
    }
    return theme;
  }

  function applyAppearance(layout, theme, doc) {
    var d = arguments.length > 2 ? doc : defaultDoc;
    var resolvedLayout = validLayout(layout) ? layout : activeLayout;
    var resolvedTheme = valid(theme) ? theme : activeTheme;
    if (d && d.documentElement && typeof d.documentElement.setAttribute === 'function') {
      d.documentElement.setAttribute('data-theme', resolvedTheme);
      d.documentElement.setAttribute('data-library-layout', resolvedLayout);
    }
    sync(resolvedTheme, d, resolvedLayout);
    if (typeof ConsoleLibrary !== 'undefined' && ConsoleLibrary && typeof ConsoleLibrary.onThemeLayoutChange === 'function') {
      ConsoleLibrary.onThemeLayoutChange(resolvedLayout);
    }
    return {layout: resolvedLayout, theme: resolvedTheme};
  }

  function apply(value, doc) {
    var d = arguments.length > 1 ? doc : defaultDoc;
    var theme = valid(value) ? value : DEFAULT;
    applyAppearance(activeLayout, theme, d);
    return theme;
  }

  function applyLayout(value, doc) {
    var d = arguments.length > 1 ? doc : defaultDoc;
    var layout = validLayout(value) ? value : DEFAULT_LAYOUT;
    applyAppearance(layout, activeTheme, d);
    return layout;
  }

  function choose(value, storage, doc) {
    var useDefaultStore = arguments.length < 2 || storage === defaultStore;
    var store = arguments.length > 1 ? storage : defaultStore;
    var d = arguments.length > 2 ? doc : defaultDoc;
    if (!valid(value)) return useDefaultStore ? activeTheme : current(store);
    if (useDefaultStore) activeTheme = value;
    writeSaved(store, value);
    return apply(value, d);
  }

  function chooseLayout(value, storage, doc) {
    var useDefaultStore = arguments.length < 2 || storage === defaultStore;
    var store = arguments.length > 1 ? storage : defaultStore;
    var d = arguments.length > 2 ? doc : defaultDoc;
    if (!validLayout(value)) return useDefaultStore ? activeLayout : currentLayout(store);
    if (useDefaultStore) activeLayout = value;
    writeSavedLayout(store, value);
    return applyLayout(value, d);
  }

  function cycle(storage, doc) {
    var base = arguments.length > 0 && storage !== defaultStore ? current(storage) : activeTheme;
    if (arguments.length > 1) return choose(nextTheme(base), storage, doc);
    if (arguments.length > 0) return choose(nextTheme(base), storage);
    return choose(nextTheme(base));
  }

  function reset(storage, doc) {
    var useDefaultStore = arguments.length === 0 || storage === defaultStore;
    var store = arguments.length > 0 ? storage : defaultStore;
    var d = arguments.length > 1 ? doc : defaultDoc;
    if (useDefaultStore) {
      activeTheme = DEFAULT;
      activeLayout = DEFAULT_LAYOUT;
    }
    writeSaved(store, DEFAULT);
    writeSavedLayout(store, DEFAULT_LAYOUT);
    applyAppearance(DEFAULT_LAYOUT, DEFAULT, d);
    return DEFAULT;
  }

  function refreshLabels(doc) {
    return sync(activeTheme, arguments.length > 0 ? doc : defaultDoc, activeLayout);
  }

  function clearHover() {
    if (!defaultDoc || typeof defaultDoc.getElementById !== 'function') return;
    for (var i = 0; i < LAYOUTS.length; i++) {
      var lNode = defaultDoc.getElementById('layout-' + LAYOUTS[i]);
      if (lNode && lNode.classList) lNode.classList.remove('hovered');
    }
    for (var j = 0; j < THEMES.length; j++) {
      var node = defaultDoc.getElementById('theme-' + THEMES[j]);
      if (node && node.classList) node.classList.remove('hovered');
    }
  }

  function focusChoice(delta) {
    if (activeCol === 0) {
      selectedLayout = (selectedLayout + delta + LAYOUTS.length) % LAYOUTS.length;
    } else {
      selectedTheme = (selectedTheme + delta + THEMES.length) % THEMES.length;
    }
    clearHover();
    var targetId = activeCol === 0 ? 'layout-' + LAYOUTS[selectedLayout] : 'theme-' + THEMES[selectedTheme];
    if (defaultDoc && typeof defaultDoc.getElementById === 'function') {
      var activeNode = defaultDoc.getElementById(targetId);
      if (activeNode && activeNode.classList) activeNode.classList.add('hovered');
    }
    applyAppearance(LAYOUTS[selectedLayout], THEMES[selectedTheme], defaultDoc);
    if (typeof focusElement === 'function') focusElement(targetId);
  }

  function switchCol(col) {
    if (activeCol === col) return;
    activeCol = col;
    focusChoice(0);
  }

  function outside(event) {
    if (!defaultDoc || typeof defaultDoc.getElementById !== 'function') return;
    var control = defaultDoc.getElementById('themeControl');
    var settingsButton = defaultDoc.getElementById('themeSettingsBtn');
    var layoutButton = defaultDoc.getElementById('layoutSettingsBtn');
    if ((!control || !control.contains(event.target)) &&
        !(settingsButton && settingsButton.contains(event.target)) &&
        !(layoutButton && layoutButton.contains(event.target))) {
      close(false);
    }
  }

  function close(committed) {
    if (!opened) return;
    opened = false;
    var restore = committed === true ? null : savedBeforeOpen;
    savedBeforeOpen = null;
    if (typeof isDialogOpen !== 'undefined') isDialogOpen = false;
    clearHover();
    if (restore) applyAppearance(restore.layout, restore.theme, defaultDoc);
    if (defaultDoc) {
      if (typeof defaultDoc.removeEventListener === 'function') {
        defaultDoc.removeEventListener('click', outside, true);
      }
      var menu = defaultDoc.getElementById('themeMenu');
      if (menu) {
        menu.hidden = true;
        if (menu.classList) menu.classList.remove('theme-menu-centered');
      }
      var btn = defaultDoc.getElementById('themeBtn');
      if (btn && typeof btn.setAttribute === 'function') btn.setAttribute('aria-expanded', 'false');
    }
    if (typeof Navigation !== 'undefined' && typeof Navigation.pop === 'function') Navigation.pop();
    if (typeof focusElement === 'function') focusElement(returnFocus);
  }

  function open(opener) {
    if (opened) { close(false); return; }
    if ((typeof isInGame !== 'undefined' && isInGame) ||
        (typeof isDialogOpen !== 'undefined' && isDialogOpen)) return;
    if (!defaultDoc || typeof defaultDoc.getElementById !== 'function') return;
    var menu = defaultDoc.getElementById('themeMenu');
    if (!menu) return;

    var fromColorSettings = opener === 'themeSettingsBtn';
    var fromLayoutSettings = opener === 'layoutSettingsBtn';
    var fromSettings = fromColorSettings || fromLayoutSettings;
    returnFocus = fromColorSettings ? 'themeSettingsBtn' : (fromLayoutSettings ? 'layoutSettingsBtn' : 'themeBtn');
    if (!fromSettings && typeof Navigation !== 'undefined' && typeof Views !== 'undefined') {
      var settingsList = defaultDoc.getElementById('settings-list');
      var inSettings = settingsList && typeof settingsList.getClientRects === 'function' && settingsList.getClientRects().length > 0;
      var parent = (typeof ConsoleLibrary !== 'undefined' && ConsoleLibrary.visible()) ? Views.AppsNav :
        inSettings ? Views.SettingsNav : Views.HostsNav;
      if (parent && typeof Navigation.change === 'function') {
        Navigation.change(parent);
        if (parent === Views.AppsNav && typeof ConsoleLibrary.focusNav === 'function') {
          ConsoleLibrary.focusNav(0, 'themeBtn');
        } else if (parent.view && typeof parent.view.func === 'function') {
          parent.view.index = Array.prototype.indexOf.call(parent.view.func(), 'themeBtn');
        }
      }
    }

    if (typeof defaultDoc.addEventListener === 'function') {
      defaultDoc.addEventListener('click', outside, true);
    }
    opened = true;
    savedBeforeOpen = {layout: activeLayout, theme: activeTheme};
    if (typeof isDialogOpen !== 'undefined') isDialogOpen = true;
    activeCol = fromColorSettings ? 1 : 0;
    selectedLayout = LAYOUTS.indexOf(activeLayout);
    if (selectedLayout < 0) selectedLayout = 0;
    selectedTheme = THEMES.indexOf(activeTheme);
    if (selectedTheme < 0) selectedTheme = 0;
    if (menu.classList) menu.classList.toggle('theme-menu-centered', fromSettings);
    menu.hidden = false;
    var btn = defaultDoc.getElementById('themeBtn');
    if (btn && typeof btn.setAttribute === 'function') btn.setAttribute('aria-expanded', 'true');

    if (typeof Navigation !== 'undefined' && typeof Navigation.push === 'function') {
      Navigation.push({
        enter: function() { focusChoice(0); },
        leave: function() {},
        up: function() { focusChoice(-1); },
        down: function() { focusChoice(1); },
        left: function() { switchCol(0); },
        right: function() { switchCol(1); },
        back: function() { close(false); },
        press: function() {},
        accept: function() {
          chooseLayout(LAYOUTS[selectedLayout]);
          choose(THEMES[selectedTheme]);
          close(true);
        },
        switch: function() { focusChoice(0); }
      });
    } else {
      focusChoice(0);
    }
  }

  applyAppearance(activeLayout, activeTheme, defaultDoc);
  if (defaultDoc && typeof defaultDoc.addEventListener === 'function') {
    defaultDoc.addEventListener('DOMContentLoaded', function() {
      var btn = defaultDoc.getElementById('themeBtn');
      if (btn) btn.onclick = function() { open('themeBtn'); };
      LAYOUTS.forEach(function(id) {
        var item = defaultDoc.getElementById('layout-' + id);
        if (item) item.onclick = function() {
          chooseLayout(id);
          selectedLayout = LAYOUTS.indexOf(id);
          if (savedBeforeOpen) savedBeforeOpen.layout = id;
          applyAppearance(activeLayout, THEMES[selectedTheme], defaultDoc);
        };
      });
      THEMES.forEach(function(id) {
        var item = defaultDoc.getElementById('theme-' + id);
        if (item) item.onclick = function() {
          choose(id);
          selectedTheme = THEMES.indexOf(id);
          if (savedBeforeOpen) savedBeforeOpen.theme = id;
          applyAppearance(LAYOUTS[selectedLayout], activeTheme, defaultDoc);
        };
      });
      sync(activeTheme, defaultDoc, activeLayout);
    });
  }

  return {
    KEY: KEY,
    LAYOUT_KEY: LAYOUT_KEY,
    DEFAULT: DEFAULT,
    DEFAULT_LAYOUT: DEFAULT_LAYOUT,
    THEMES: THEMES.slice(),
    LAYOUTS: LAYOUTS.slice(),
    valid: valid,
    validLayout: validLayout,
    label: label,
    layoutLabel: layoutLabel,
    shortLabel: shortLabel,
    layoutMode: layoutMode,
    nextTheme: nextTheme,
    current: current,
    currentLayout: currentLayout,
    apply: apply,
    applyLayout: applyLayout,
    applyAppearance: applyAppearance,
    sync: sync,
    refreshLabels: refreshLabels,
    choose: choose,
    chooseLayout: chooseLayout,
    cycle: cycle,
    reset: reset,
    open: open,
    openSettings: function() { open('themeSettingsBtn'); },
    openLayoutSettings: function() { open('layoutSettingsBtn'); },
    close: close,
    isOpen: function() { return opened; }
  };
})();
