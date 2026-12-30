'use strict';
// Per-theme Library navigation: showcase-rail (Midnight), dashboard-tiles (Emerald),
// carousel (Prism) and preserved grid-classic (Classic), plus LibraryNavigation.pageStep.
const assert = require('assert'), fs = require('fs'), vm = require('vm');

function makeNode(id, tag = 'div') {
  const attrs = Object.create(null), classes = new Set();
  const node = {
    id,
    tagName: tag.toUpperCase(),
    textContent: '',
    hidden: false,
    disabled: false,
    tabIndex: -1,
    style: {},
    dataset: {},
    children: [],
    parentNode: null,
    scrollCalls: [],
    classList: {
      add(c) { classes.add(c); },
      remove(c) { classes.delete(c); },
      toggle(c, on) { if (on === undefined) { if (classes.has(c)) classes.delete(c); else classes.add(c); } else if (on) classes.add(c); else classes.delete(c); },
      contains(c) { return classes.has(c); }
    },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return k in attrs ? attrs[k] : null; },
    appendChild(child) { child.parentNode = node; node.children.push(child); return child; },
    scrollIntoView(opts) { node.scrollCalls.push(opts); },
    addEventListener() {},
    focus() {},
    click() {}
  };
  return node;
}

function loadLibraryHarness(theme, appCount = 8, columns = 3) {
  const nodes = Object.create(null);
  const ids = [
    'console-panel', 'game-grid', 'libraryHost', 'libraryTitle', 'libraryStatus', 'libraryEmpty',
    'libraryHeroArt',
    'libraryPCsBtn', 'transportBadge', 'themeBtn', 'languageBtn', 'settingsBtn', 'quitRunningAppBtn',
    'libraryWake', 'libraryPlay', 'libraryFavorite', 'libraryProfile',
    'libraryAll', 'libraryFavorites', 'libraryRecent', 'libraryRefresh'
  ];
  ids.forEach(id => { nodes[id] = makeNode(id); });
  nodes.libraryAll.setAttribute('aria-pressed', 'true');
  nodes.libraryFavorites.setAttribute('aria-pressed', 'false');
  nodes.libraryRecent.setAttribute('aria-pressed', 'false');
  nodes.quitRunningAppBtn.style.display = 'none';
  nodes.transportBadge.disabled = true;

  const docAttrs = Object.create(null);
  let currentView = 'Apps';
  let focusedNode = null;
  const host = {
    serverUid: 'uid-1',
    hostname: 'Desktop',
    online: true,
    paired: true,
    currentGame: 0,
    _authenticatedOnline: true
  };
  const apps = [];
  for (let i = 1; i <= appCount; i++) {
    apps.push({ id: i, title: 'Game ' + i });
    const card = makeNode('game-container-' + i);
    card.dataset.appId = String(i);
    if (i <= 2) {
      const img = makeNode('', 'img');
      img.src = 'data:image/png;base64,COVER_' + i;
      img.getAttribute = k => (k === 'src' ? img.src : null);
      card.querySelector = sel => (sel === 'img' ? img : null);
    } else {
      card.querySelector = () => null;
    }
    nodes[card.id] = card;
    nodes['game-grid'].appendChild(card);
  }

  const document = {
    hidden: false,
    documentElement: {
      setAttribute(k, v) { docAttrs[k] = String(v); },
      getAttribute(k) { return k in docAttrs ? docAttrs[k] : null; }
    },
    getElementById(id) { return nodes[id] || null; },
    createElement(tag) { return makeNode('', tag); },
    addEventListener() {}
  };

  const sandbox = {
    console,
    document,
    window: { addEventListener() {} },
    localStorage: {
      data: {'vibelight.theme.v1': theme},
      getItem(k) { return Object.prototype.hasOwnProperty.call(this.data, k) ? this.data[k] : null; },
      setItem(k, v) { this.data[k] = String(v); }
    },
    setTimeout,
    clearTimeout,
    Date,
    Number,
    Math,
    Array,
    Object,
    String,
    isInGame: false,
    isDialogOpen: false,
    hosts: { 'uid-1': host },
    Views: { Apps: 'Apps', AppsNav: 'AppsNav', Hosts: 'Hosts' },
    Navigation: {
      change(v) { currentView = v; },
      isCurrent(v) { return currentView === v; },
      isRunning() { return true; }
    },
    focusElement(el) { focusedNode = typeof el === 'string' ? nodes[el] : el; },
    getComputedStyle() {
      return { gridTemplateColumns: Array(columns).fill('200px').join(' ') };
    }
  };

  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync('wasm/platform/themes.js', 'utf8'), sandbox, {filename: 'themes.js'});
  vm.runInContext(fs.readFileSync('wasm/platform/library-cover-cache.js','utf8'), sandbox);
  vm.runInContext(fs.readFileSync('wasm/platform/library-catalog.js','utf8'), sandbox);
  vm.runInContext(fs.readFileSync('wasm/platform/library-geometry.js','utf8'), sandbox);
  vm.runInContext(fs.readFileSync('wasm/platform/console-library.js', 'utf8'), sandbox, {filename: 'console-library.js'});
  vm.runInContext(fs.readFileSync('wasm/platform/library-navigation.js', 'utf8'), sandbox, {filename: 'library-navigation.js'});

  // Seed ConsoleLibrary state directly via open-equivalent or public helpers
  sandbox.ConsoleLibrary.__testSeed && sandbox.ConsoleLibrary.__testSeed(host, apps, 1);

  return {
    sandbox,
    nodes,
    getView() { return currentView; },
    getFocused() { return focusedNode ? focusedNode.id : null; },
    lib: sandbox.ConsoleLibrary,
    themes: sandbox.VibeLightThemes,
    libNav: sandbox.LibraryNavigation
  };
}

// 1. Midnight (showcase-rail): linear horizontal rail, Up -> filters, Down -> Play, Up from Play -> card, L2/R2 -> +-4
{
  const h = loadLibraryHarness('midnight', 8, 3);
  assert.strictEqual(h.themes.layoutMode(), 'showcase-rail');
  assert.strictEqual(h.lib.selectedId(), 1);

  // Right moves 1 -> 2 -> 3 -> 4 (no 3-column wrap clamp!)
  h.lib.move(1, 0);
  assert.strictEqual(h.lib.selectedId(), 2);
  h.lib.move(1, 0);
  h.lib.move(1, 0);
  assert.strictEqual(h.lib.selectedId(), 4, 'showcase-rail moves continuously past column 3');
  const lastScroll = h.nodes['game-container-4'].scrollCalls.slice(-1)[0];
  assert.strictEqual(lastScroll && lastScroll.inline, 'nearest', 'horizontal rail uses inline nearest to avoid forced scroll repaints');

  // Down from rail goes directly to primary action (libraryPlay)
  h.lib.move(0, 1);
  assert.strictEqual(h.getView(), 'AppsNav');
  assert.strictEqual(h.getFocused(), 'libraryPlay');

  // Up from libraryPlay returns straight to the rail on game 4
  h.lib.navMove('up');
  assert.strictEqual(h.getView(), 'Apps');
  assert.strictEqual(h.lib.selectedId(), 4);

  // Up from rail goes to active filter (libraryAll)
  h.lib.move(0, -1);
  assert.strictEqual(h.getView(), 'AppsNav');
  assert.strictEqual(h.getFocused(), 'libraryAll');

  // Down from filter returns to rail
  h.lib.navMove('down');
  assert.strictEqual(h.getView(), 'Apps');

  // Page step (L2/R2) jumps 4 cards horizontally in showcase-rail
  h.lib.select(1);
  h.lib.pageStep(1);
  assert.strictEqual(h.lib.selectedId(), 5);
  h.lib.pageStep(-1);
  assert.strictEqual(h.lib.selectedId(), 1);
}

// 2. Prism (carousel): linear horizontal carousel, Up -> top header, Down -> dock (libraryPlay), Up from dock -> card
{
  const h = loadLibraryHarness('prism', 8, 3);
  assert.strictEqual(h.themes.layoutMode(), 'carousel');

  h.lib.move(1, 0);
  h.lib.move(1, 0);
  h.lib.move(1, 0);
  assert.strictEqual(h.lib.selectedId(), 4, 'carousel moves continuously past column 3');

  // Up from carousel jumps straight to top header bar (libraryPCsBtn)
  h.lib.move(0, -1);
  assert.strictEqual(h.getView(), 'AppsNav');
  assert.strictEqual(h.getFocused(), 'libraryPCsBtn');

  // Down from header returns straight to carousel on game 4
  h.lib.navMove('down');
  assert.strictEqual(h.getView(), 'Apps');
  assert.strictEqual(h.lib.selectedId(), 4);

  // Down from carousel goes straight to bottom dock (libraryPlay)
  h.lib.move(0, 1);
  assert.strictEqual(h.getView(), 'AppsNav');
  assert.strictEqual(h.getFocused(), 'libraryPlay');

  // Down from actions dock reaches filter pills, Up returns to actions dock, Up again returns to carousel
  h.lib.navMove('down');
  assert.strictEqual(h.getView(), 'AppsNav');
  assert.strictEqual(h.getFocused(), 'libraryAll');
  h.lib.navMove('up');
  assert.strictEqual(h.getView(), 'AppsNav');
  assert.strictEqual(h.getFocused(), 'libraryPlay');
  h.lib.navMove('up');
  assert.strictEqual(h.getView(), 'Apps');
  assert.strictEqual(h.lib.selectedId(), 4);

  // Page step jumps 4 cards horizontally
  h.lib.select(2);
  h.lib.pageStep(1);
  assert.strictEqual(h.lib.selectedId(), 6);
}

// 3. Emerald (dashboard-tiles): 2D grid with preferred column memory across short final row
{
  const h = loadLibraryHarness('emerald', 7, 3); // rows: [1,2,3], [4,5,6], [7]
  assert.strictEqual(h.themes.layoutMode(), 'dashboard-tiles');

  // Move to col 2 (game 3), down -> game 6, down -> game 7 (clamped), up -> back to col 2 (game 6)!
  h.lib.move(1, 0);
  h.lib.move(1, 0);
  assert.strictEqual(h.lib.selectedId(), 3);
  h.lib.move(0, 1);
  assert.strictEqual(h.lib.selectedId(), 6);
  h.lib.move(0, 1);
  assert.strictEqual(h.lib.selectedId(), 7);
  h.lib.move(0, -1);
  assert.strictEqual(h.lib.selectedId(), 6, 'dashboard-tiles preserves preferred column when moving back up');

  // Page step jumps 2 rows vertically (3 * 2 = 6 -> clamped to 7)
  h.lib.select(1);
  h.lib.pageStep(1);
  assert.strictEqual(h.lib.selectedId(), 7);
}

// 4. Classic (grid-classic): preserves row clamping and 2-row page step
{
  const h = loadLibraryHarness('classic', 8, 3);
  assert.strictEqual(h.themes.layoutMode(), 'grid-classic');
  h.lib.move(1, 0);
  h.lib.move(1, 0);
  h.lib.move(1, 0); // clamped to end of row 0 (game 3)
  assert.strictEqual(h.lib.selectedId(), 3, 'grid-classic stays clamped to row edge');
}

// 5. Focused game hero artwork sync (#libraryHeroArt in index.html + updateSelection)
{
  const indexHtml = fs.readFileSync('wasm/index.html', 'utf8');
  assert(indexHtml.includes('id="libraryHeroArt"'), 'index.html declares #libraryHeroArt');

  const h = loadLibraryHarness('midnight', 4, 3);
  assert.strictEqual(h.nodes.libraryHeroArt.getAttribute('src'), 'data:image/png;base64,COVER_1');
  assert.strictEqual(h.nodes.libraryHeroArt.hidden, false);

  h.lib.move(1, 0);
  h.lib.flushHeroArt();
  assert.strictEqual(h.nodes.libraryHeroArt.getAttribute('src'), 'data:image/png;base64,COVER_2');
  assert.strictEqual(h.nodes.libraryHeroArt.hidden, false);

  h.lib.move(1, 0); // game 3 has no cover
  h.lib.flushHeroArt();
  assert.strictEqual(h.nodes.libraryHeroArt.hidden, true);
}

// 6. Per-theme CSS layout contract in console-library.css (classic untouched, zero runtime effects, zero stream rules)
{
  const libCss = fs.readFileSync('wasm/static/css/console-library.css', 'utf8');
  assert(libCss.includes('html[data-library-layout="showcase-rail"]'), 'Midnight showcase-rail layout defined');
  assert(libCss.includes('html[data-library-layout="dashboard-tiles"]'), 'Emerald dashboard-tiles layout defined');
  assert(libCss.includes('html[data-library-layout="carousel"]'), 'Prism carousel layout defined');
  assert(!libCss.includes('grid-classic'), 'Classic grid-classic needs no overrides');
  assert(!/(?:backdrop-filter|will-change|filter\s*:|transition\s*:)/.test(libCss), 'no heavy runtime effects in library layouts');
  assert(!/#(?:performance-stats|connection-warnings|wasm_module|listener)\b|\.fullscreen\b(?!\))/.test(libCss), 'stream surfaces untouched');
}

// 7. Live theme layout switching preserves selected game, updates display (flex <-> grid) and scrolls cleanly
{
  const h = loadLibraryHarness('midnight', 6, 3);
  h.lib.select(4);
  assert.strictEqual(h.lib.selectedId(), 4);

  // Switch to dashboard-tiles (2D split dashboard-tiles -> grid, panel contents for 2-column split)
  h.themes.chooseLayout('dashboard-tiles');
  assert.strictEqual(h.nodes['game-grid'].style.display, 'grid');
  assert.strictEqual(h.nodes['console-panel'].style.display, 'contents');
  assert.strictEqual(h.lib.selectedId(), 4, 'selected game preserved across layout switch');

  // Switch to carousel (horizontal carousel -> flex + centered scroll, panel contents for floating title + bottom dock)
  h.nodes['game-container-4'].scrollCalls.length = 0;
  h.themes.chooseLayout('carousel');
  assert.strictEqual(h.nodes['game-grid'].style.display, 'flex');
  assert.strictEqual(h.nodes['console-panel'].style.display, 'contents');
  assert.strictEqual(h.lib.selectedId(), 4);
  const scrollAfterPrism = h.nodes['game-container-4'].scrollCalls.slice(-1)[0];
  assert.strictEqual(scrollAfterPrism && scrollAfterPrism.inline, 'nearest', 'switches into carousel use inline nearest');

  // Switch to showcase-rail (showcase-rail -> flex, panel contents so filters sit above rail and hero below)
  h.themes.chooseLayout('showcase-rail');
  assert.strictEqual(h.nodes['game-grid'].style.display, 'flex');
  assert.strictEqual(h.nodes['console-panel'].style.display, 'contents');

  // Switch to grid-classic (grid-classic -> grid, panel block)
  h.themes.chooseLayout('grid-classic');
  assert.strictEqual(h.nodes['game-grid'].style.display, 'grid');
  assert.strictEqual(h.nodes['console-panel'].style.display, 'block');
  assert.strictEqual(h.lib.selectedId(), 4);
}

// 8. Edge cases: full-height background, bottom-row Down clamp, empty grid CSS and empty-filter focus escape
{
  const libCss = fs.readFileSync('wasm/static/css/console-library.css', 'utf8');
  assert(libCss.includes('html[data-theme]:not([data-theme="classic"]) #main-content:not(.fullscreen)'), 'full-height modern theme background');
  assert(libCss.includes('html[data-library-layout="showcase-rail"] .console-library #game-grid:empty'), 'Midnight hides empty rail');
  assert(libCss.includes('html[data-library-layout="carousel"] .console-library #game-grid:empty'), 'Prism hides empty carousel');

  // Footer access in Midnight (actions) and Prism (filters)
  const mid = loadLibraryHarness('midnight', 4, 3);
  mid.lib.move(0, 1); // -> libraryPlay (bottom row)
  assert.strictEqual(mid.getFocused(), 'libraryPlay');
  mid.lib.navMove('down');
  assert.strictEqual(mid.getView(), 'AppsNav', 'Midnight Down on bottom row does not jump back up to rail');
  assert.strictEqual(mid.getFocused(), 'libraryProfile');

  const pr = loadLibraryHarness('prism', 4, 3);
  pr.lib.move(0, 1); // -> libraryPlay
  pr.lib.navMove('down'); // -> libraryAll (bottom row)
  assert.strictEqual(pr.getFocused(), 'libraryAll');
  pr.lib.navMove('down');
  assert.strictEqual(pr.getView(), 'AppsNav', 'Prism Down on bottom row does not jump back up to carousel');
  assert.strictEqual(pr.getFocused(), 'libraryProfile');

  // Empty filter in Prism: Down from header reaches filters instead of bouncing back to header
  const emptyPrism = loadLibraryHarness('prism', 0, 3);
  emptyPrism.sandbox.Navigation.change('AppsNav');
  emptyPrism.lib.focusNav(0, 'libraryPCsBtn');
  emptyPrism.lib.navMove('down');
  assert.strictEqual(emptyPrism.getView(), 'AppsNav');
  assert.strictEqual(emptyPrism.getFocused(), 'libraryAll', 'empty Prism header Down escapes to filters');
  // Live preview (applyLayout WITHOUT chooseLayout/persisting) must sync grid/panel display in ALL directions
  const prevFromMid = loadLibraryHarness('midnight', 6, 3);
  prevFromMid.themes.applyLayout('grid-classic');
  assert.strictEqual(prevFromMid.nodes['game-grid'].style.display, 'grid', 'previewing grid-classic from showcase-rail switches to grid immediately');
  assert.strictEqual(prevFromMid.nodes['console-panel'].style.display, 'block', 'previewing grid-classic from showcase-rail switches panel to block');
  prevFromMid.themes.applyLayout('dashboard-tiles');
  assert.strictEqual(prevFromMid.nodes['game-grid'].style.display, 'grid', 'previewing dashboard-tiles from showcase-rail uses grid');
  prevFromMid.themes.applyLayout('carousel');
  assert.strictEqual(prevFromMid.nodes['game-grid'].style.display, 'flex', 'previewing carousel uses flex');
  assert.strictEqual(prevFromMid.nodes['console-panel'].style.display, 'contents', 'previewing carousel uses contents');
  prevFromMid.themes.applyLayout('showcase-rail');
  assert.strictEqual(prevFromMid.nodes['game-grid'].style.display, 'flex', 'rollback to showcase-rail restores flex');
  assert.strictEqual(prevFromMid.nodes['console-panel'].style.display, 'contents', 'rollback to showcase-rail restores contents');

  const prevFromClassic = loadLibraryHarness('classic', 6, 3);
  prevFromClassic.themes.applyLayout('showcase-rail');
  assert.strictEqual(prevFromClassic.nodes['game-grid'].style.display, 'flex', 'previewing showcase-rail from grid-classic switches to flex immediately');
  assert.strictEqual(prevFromClassic.nodes['console-panel'].style.display, 'contents', 'previewing showcase-rail from grid-classic switches panel to contents');
  prevFromClassic.themes.applyLayout('grid-classic');
  assert.strictEqual(prevFromClassic.nodes['game-grid'].style.display, 'grid', 'rollback to grid-classic restores grid');
  assert.strictEqual(prevFromClassic.nodes['console-panel'].style.display, 'block', 'rollback to grid-classic restores block');
}

// 9. Infinite horizontal carousel wrapping when rail/carousel overflows the screen
{
  for (const theme of ['midnight', 'prism']) {
    const h = loadLibraryHarness(theme, 8, 3);
    // Simulate overflowing horizontal strip (scrollWidth > clientWidth)
    h.nodes['game-grid'].scrollWidth = 2400;
    h.nodes['game-grid'].clientWidth = 1800;

    h.lib.select(1);
    h.lib.move(-1, 0);
    assert.strictEqual(h.lib.selectedId(), 8, theme + ' wraps Left from first card to last when overflowing');
    h.lib.move(1, 0);
    assert.strictEqual(h.lib.selectedId(), 1, theme + ' wraps Right from last card to first when overflowing');

    // Page step (L2/R2) also wraps smoothly
    h.lib.select(7);
    h.lib.pageStep(1); // (6 + 4) % 8 = 2 -> game 3
    assert.strictEqual(h.lib.selectedId(), 3, theme + ' pageStep Right wraps smoothly');
    h.lib.pageStep(-1); // (2 - 4 + 8) % 8 = 6 -> game 7
    assert.strictEqual(h.lib.selectedId(), 7, theme + ' pageStep Left wraps smoothly');

    // Non-overflowing short list (fits on screen): clamps at edges
    h.nodes['game-grid'].scrollWidth = 900;
    h.nodes['game-grid'].clientWidth = 1800;
    h.lib.select(1);
    h.lib.move(-1, 0);
    assert.strictEqual(h.lib.selectedId(), 1, theme + ' clamps Left when list fits on screen');
    h.lib.select(8);
    h.lib.move(1, 0);
    assert.strictEqual(h.lib.selectedId(), 8, theme + ' clamps Right when list fits on screen');
  }
}

// 10. Emerald split-panel dashboard navigation (col 0 Left -> sidebar Play, sidebar Right -> grid tile, Up -> filters)
{
  const h = loadLibraryHarness('emerald', 7, 3);
  assert.strictEqual(h.lib.selectedId(), 1); // row 0, col 0
  // Left from col 0 enters left spotlight sidebar (#libraryPlay)
  h.lib.move(-1, 0);
  assert.strictEqual(h.getView(), 'AppsNav');
  assert.strictEqual(h.getFocused(), 'libraryPlay', 'Emerald Left from col 0 enters sidebar Play');

  // Right from sidebar returns straight to focused tile (game 1)
  h.lib.navMove('right');
  assert.strictEqual(h.getView(), 'Apps');
  assert.strictEqual(h.lib.selectedId(), 1, 'Emerald Right from sidebar returns to focused tile');

  // Up from row 0 goes to filters; Down from filters returns to grid
  h.lib.move(0, -1);
  assert.strictEqual(h.getView(), 'AppsNav');
  assert.strictEqual(h.getFocused(), 'libraryAll');
  h.lib.navMove('down');
  assert.strictEqual(h.getView(), 'Apps');
  assert.strictEqual(h.lib.selectedId(), 1);

  const libCss = fs.readFileSync('wasm/static/css/console-library.css', 'utf8');
  assert(libCss.includes('grid-column: 1') && libCss.includes('grid-column: 2'), 'Emerald defines 2-column split dashboard CSS');
}

// 11. D-pad performance contract: no focus geometry reflow, zero-blur focus halo, lightweight linear ambient, cached columns, gated heroArt
{
  const libCss = fs.readFileSync('wasm/static/css/console-library.css', 'utf8');
  const hoveredRules = [...libCss.matchAll(/\.console-card\.hovered[^{]*\{([^}]*)\}/g)].map(m => m[1]);
  for (const body of hoveredRules) {
    assert(!/(?:^|;)\s*(?:width|height|flex)\s*:/.test(body), 'focused card must not mutate width/height/flex (causes D-pad reflow): ' + body);
  }

  const themeCss = fs.readFileSync('wasm/static/css/themes.css', 'utf8');
  assert(!/--vl-ambient:\s*[^;]*radial-gradient/.test(themeCss), 'ambient uses lightweight linear-gradient instead of expensive radial-gradients');
  const halos = [...themeCss.matchAll(/--vl-halo:\s*([^;]+);/g)].map(m => m[1].trim());
  assert.strictEqual(halos.length, 3);
  for (const halo of halos) {
    assert(halo.startsWith('0 0 0 '), 'focus halo uses zero-blur crisp ring for instant TV repaints: ' + halo);
  }

  // Hero artwork is skipped (stays hidden, zero src writes) in classic and prism where it is not shown
  const pr = loadLibraryHarness('prism', 4, 3);
  assert.strictEqual(pr.nodes.libraryHeroArt.hidden, true, 'Prism skips decoding hidden hero artwork on D-pad move');
  assert.strictEqual(pr.nodes.libraryHeroArt.getAttribute('src'), null);

  // 2D grid caches column count across repeated D-pad moves (no getComputedStyle reflow per tap)
  let styleCalls = 0;
  const em = loadLibraryHarness('emerald', 7, 3);
  em.sandbox.getComputedStyle = () => { styleCalls++; return { gridTemplateColumns: '200px 200px 200px' }; };
  em.lib.move(1, 0);
  em.lib.move(1, 0);
  em.lib.move(0, 1);
  assert.strictEqual(styleCalls, 1, 'column count is computed once and cached across D-pad moves: ' + styleCalls);
  // Rapid game-to-game moves debounce heroArt decoding so intermediate cards never stall D-pad
  const rapid = loadLibraryHarness('midnight', 4, 3);
  let srcWrites = 0;
  const origSet = rapid.nodes.libraryHeroArt.setAttribute;
  rapid.nodes.libraryHeroArt.setAttribute = (k, v) => { if (k === 'src') srcWrites++; origSet(k, v); };
  rapid.lib.move(1, 0); // game 2 (debounced)
  assert.strictEqual(srcWrites, 0, 'heroArt src update is debounced during rapid game-to-game moves');
  rapid.lib.flushHeroArt();
  assert.strictEqual(srcWrites, 1, 'heroArt updates cleanly once movement settles');

  // Idle .console-card rule in themes.css uses solid background (no per-card gradient or shadow repaint)
  const cardRule = themeCss.match(/\.console-library \.console-card\s*\{([^}]*)\}/);
  assert(cardRule && !cardRule[1].includes('background-image') && !cardRule[1].includes('box-shadow'), 'idle console-card avoids per-card gradient and box-shadow repaints');
  // Sticky header stays pinned; Emerald scrolls #game-grid internally so filters stay fixed in place with no extra background
  assert(/\.console-library #main-header\s*\{[^}]*position:\s*sticky;[^}]*top:\s*0;/.test(libCss), 'library header is sticky at top: 0');
  assert(/dashboard-tiles.*body\.console-library\s*\{[^}]*height:\s*100vh;[^}]*overflow:\s*hidden;/.test(libCss), 'Emerald locks body viewport in library mode so outer document never scrolls header/filters');
  assert(/dashboard-tiles.*#main-content:not\(\.fullscreen\)\s*\{[^}]*overflow:\s*hidden;/.test(libCss), 'Emerald locks main-content viewport so header, sidebar and filters stay fixed');
  assert(/dashboard-tiles.*#game-grid\s*\{[^}]*grid-auto-rows:\s*max-content;[^}]*overflow-y:\s*auto;/.test(libCss), 'Emerald keeps full-height card rows and scrolls #game-grid internally beneath fixed filter row');
  assert(/dashboard-tiles.*\.console-card img\s*\{[^}]*flex-shrink:\s*0;/.test(libCss), 'Emerald card images never shrink vertically inside scrolling grid');
  assert(!/dashboard-tiles.*console-filters[^}]*background/.test(libCss) && !/dashboard-tiles.*console-filters[^}]*position:\s*sticky/.test(libCss), 'Emerald filter row stays in place without extra background or sticky offset');
}

// 12. The big cover never swaps while a direction is held: it waits until the focus has rested longer than the
// direction repeat (100 ms), then shows the new cover only once it is decoded (the swap never waits on a decode).
const heroTiming = (async () => {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const watch = h => { const writes = [], set = h.nodes.libraryHeroArt.setAttribute;
    h.nodes.libraryHeroArt.setAttribute = (k, v) => { if (k === 'src') writes.push(v); set(k, v); }; return writes; };

  const tap = loadLibraryHarness('midnight', 4, 3), tapWrites = watch(tap);
  tap.lib.move(1, 0);
  await wait(180);
  assert.strictEqual(tapWrites.length, 1, 'one isolated tap updates the large cover promptly');
  const pad = loadLibraryHarness('midnight', 4, 3), padWrites = watch(pad);
  pad.sandbox.Navigation.right = () => pad.lib.move(1, 0);
  const press = pressed => pad.libNav.handle({changes:[{type:'button',index:15,pressed}]});
  press(true);
  await wait(180);
  assert.strictEqual(padWrites.length, 0, 'no intermediate art during the initial repeat delay');
  press(false);
  await wait(180);
  assert.strictEqual(padWrites.length, 1, 'release reveals the final selection');

  const held = loadLibraryHarness('midnight', 4, 3), heldWrites = watch(held);
  for (const dx of [1, -1, 1, -1, 1]) { held.lib.move(dx, 0); await wait(110); }
  assert.deepStrictEqual(heldWrites, [], 'no big-cover swap while the direction repeats');
  await wait(320);
  assert.deepStrictEqual(heldWrites, ['data:image/png;base64,COVER_2'], 'one swap once the focus rests');

  // With a decoder: the swap waits for decode(); a decode for a game the focus already left never shows.
  const decoded = loadLibraryHarness('midnight', 4, 3), decodedWrites = watch(decoded), pending = [];
  decoded.sandbox.Image = function() { this.decode = () => new Promise(resolve => pending.push({src: this.src, resolve})); };
  decoded.lib.move(1, 0); await wait(320);
  assert.deepStrictEqual(decodedWrites, [], 'nothing shown before the cover is decoded');
  assert.deepStrictEqual(pending.map(p => p.src), ['data:image/png;base64,COVER_2'], 'the rested game is decoded off the page');
  decoded.lib.move(-1, 0); await wait(320);
  pending[0].resolve(); await wait(0);
  assert.deepStrictEqual(decodedWrites, [], 'a stale decode does not swap the cover');
  assert.strictEqual(decoded.nodes.libraryHeroArt.getAttribute('src'), 'data:image/png;base64,COVER_1', 'back on game 1: its cover stays');
})();

heroTiming.then(() => console.log('library_theme_navigation_test: rail, carousel, dashboard-tiles and classic navigation PASS'));

for (const theme of ['classic', 'midnight', 'emerald', 'prism']) {
  const h = loadLibraryHarness(theme);
  let toggles = 0;
  const badge = h.nodes.transportBadge;
  badge.click = () => { toggles++; };
  badge.disabled = false;
  h.lib.focusNav(0, 'libraryPCsBtn');
  h.lib.navMove('right');
  assert.strictEqual(h.getFocused(), 'transportBadge', theme + ' can focus the switch');
  h.lib.acceptNav();
  assert.strictEqual(toggles, 1, theme + ' can activate the switch');
  badge.disabled = true;
  h.lib.focusNav(0, 'libraryPCsBtn');
  h.lib.navMove('right');
  assert.notStrictEqual(h.getFocused(), 'transportBadge', theme + ' skips the informative badge');
}
