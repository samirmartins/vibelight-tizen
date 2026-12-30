// Focus and direction decisions for the four library layouts. The caller
// owns selection and card data, including replacements after a refresh.
function createLibraryFocus(ui) {
  var el = ui.el, positions = ui.positions, select = ui.select, actionHint = ui.actionHint;
  var navIndex = 0, section = '';
  var HEADER_CONTROLS = ['libraryPCsBtn', 'transportBadge', 'themeBtn', 'languageBtn', 'settingsBtn', 'quitRunningAppBtn'];
  var ACTION_CONTROLS = ['libraryWake', 'libraryPlay'];
  var FOOTER_CONTROLS = ['libraryProfile','libraryFavorite'];
  var FILTER_CONTROLS = ['libraryAll', 'libraryFavorites', 'libraryRecent', 'librarySearch', 'libraryAZ', 'libraryVisibility', 'libraryRefresh'];
  var preferredCol = null;
  var cachedColumns = null;
  var allControls = HEADER_CONTROLS.concat(ACTION_CONTROLS, FILTER_CONTROLS, FOOTER_CONTROLS);

  function gridColumns(grid) {
    if (cachedColumns !== null) return cachedColumns;
    cachedColumns = getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length || 6;
    return cachedColumns;
  }

  function layoutMode(explicitMode) {
    if (explicitMode) return explicitMode;
    var attr = document && document.documentElement && typeof document.documentElement.getAttribute === 'function'
      ? document.documentElement.getAttribute('data-library-layout') : null;
    if (attr) return attr;
    if (typeof VibeLightThemes !== 'undefined' && VibeLightThemes && typeof VibeLightThemes.layoutMode === 'function') {
      return VibeLightThemes.layoutMode();
    }
    return 'grid-classic';
  }
  function isHorizontalLayout(explicitMode) {
    var mode = layoutMode(explicitMode);
    return mode === 'showcase-rail' || mode === 'carousel';
  }
  function pickControlInGroup(group, fallback) {
    var names = controls();
    if (group === 'filters') {
      for (var f = 0; f < FILTER_CONTROLS.length; f++) {
        var fn = FILTER_CONTROLS[f];
        if (names.indexOf(fn) !== -1 && el(fn) && typeof el(fn).getAttribute === 'function' && el(fn).getAttribute('aria-pressed') === 'true') {
          return fn;
        }
      }
      for (var f2 = 0; f2 < FILTER_CONTROLS.length; f2++) {
        if (names.indexOf(FILTER_CONTROLS[f2]) !== -1) return FILTER_CONTROLS[f2];
      }
    } else if (group === 'actions') {
      var order = ['libraryPlay', 'libraryWake'];
      for (var a = 0; a < order.length; a++) {
        if (names.indexOf(order[a]) !== -1) return order[a];
      }
    } else if (group === 'header') {
      for (var h = 0; h < HEADER_CONTROLS.length; h++) {
        if (names.indexOf(HEADER_CONTROLS[h]) !== -1) return HEADER_CONTROLS[h];
      }
    }
    return fallback && names.indexOf(fallback) !== -1 ? fallback : names[0];
  }
  function controlGroup(name) {
    if (HEADER_CONTROLS.indexOf(name) !== -1) return 'header';
    if (ACTION_CONTROLS.indexOf(name) !== -1) return 'actions';
    if (FOOTER_CONTROLS.indexOf(name) !== -1) return 'footer';
    if (FILTER_CONTROLS.indexOf(name) !== -1) return 'filters';
    return 'other';
  }
  function controls() {
    return allControls.filter(function(name) {
      var node = el(name); return node && !node.disabled && node.style.display !== 'none' && !node.hidden;
    });
  }
  function focusNav(step, control) {
    var names = controls();
    if (!names.length) return;
    if (control && names.indexOf(control) !== -1) navIndex = names.indexOf(control);
    navIndex = Math.max(0, Math.min(names.length - 1, navIndex + (step || 0)));
    names.forEach(function(name) { el(name).classList.remove('hovered'); });
    el(names[navIndex]).classList.add('hovered');
    section = names[navIndex];
    actionHint();
    focusElement(section);
  }
  // Screen position of every visible control, or null when the page cannot be measured (then the old
  // linear order is used).
  function stops() {
    // Fixed footer actions are outside the grid's spatial navigation.
    var items = controls().filter(function(name) { return controlGroup(name) !== 'footer'; }).map(function(name) {
      var node = el(name), r = node && typeof node.getBoundingClientRect === 'function' ? node.getBoundingClientRect() : null;
      return r && r.width > 0 && r.height > 0 ? { name: name, cx: r.left + r.width / 2, cy: r.top + r.height / 2, h: r.height } : null;
    });
    return items.length && items.every(Boolean) ? items : null;
  }
  // The caller already knows the destination. Do not focus a default control first.
  function changeSection(view) {
    Navigation.change(view, {focusByCaller: true});
  }
  function returnToCards() {
    changeSection(Views.Apps);
    focusCards();
  }
  function enterFooter() {
    if (controls().indexOf('libraryProfile') === -1) return;
    if (!section || !viewIs(Views.AppsNav)) changeSection(Views.AppsNav);
    focusNav(0, 'libraryProfile');
  }
  function navMove(direction) {
    var names = controls();
    if (!names.length) return;
    var mode = layoutMode();
    var current = names[Math.max(0, Math.min(navIndex, names.length - 1))];
    var group = controlGroup(current);
    if (group === 'footer') {
      if (direction === 'up') returnToCards();
      if (direction === 'left') focusNav(0, 'libraryProfile');
      if (direction === 'right') focusNav(0, 'libraryFavorite');
      return;
    }
    var hasCards = !!(el('game-grid') && el('game-grid').children && el('game-grid').children.length);
    if (mode === 'showcase-rail') {
      if (direction === 'down' && group === 'actions') return enterFooter();
      if (direction === 'up' && group === 'actions') {
        if (hasCards) { returnToCards(); }
        else focusNav(0, pickControlInGroup('filters'));
        return;
      }
      if (direction === 'down' && group === 'filters') {
        if (hasCards) { returnToCards(); }
        else focusNav(0, pickControlInGroup('actions'));
        return;
      }
    } else if (mode === 'carousel') {
      if (direction === 'down' && group === 'filters') return enterFooter();
      if (direction === 'up' && group === 'actions') {
        if (hasCards) { returnToCards(); }
        else focusNav(0, pickControlInGroup('header'));
        return;
      }
      if (direction === 'up' && group === 'filters') {
        var actionTarget = pickControlInGroup('actions');
        focusNav(0, controlGroup(actionTarget) === 'actions' ? actionTarget : pickControlInGroup('header'));
        return;
      }
      if (direction === 'down' && group === 'actions') { focusNav(0, pickControlInGroup('filters')); return; }
      if (direction === 'down' && group === 'header') {
        if (hasCards) { returnToCards(); }
        else focusNav(0, pickControlInGroup('filters'));
        return;
      }
    } else if (mode === 'dashboard-tiles') {
      if (direction === 'down' && current === 'libraryPlay') return enterFooter();
      if (direction === 'right' && group === 'actions') {
        if (hasCards) { returnToCards(); }
        else focusNav(0, pickControlInGroup('filters'));
        return;
      }
      if (direction === 'down' && group === 'filters') {
        if (hasCards) { returnToCards(); }
        else focusNav(0, pickControlInGroup('actions'));
        return;
      }
      if (direction === 'left' && group === 'actions') return;
    }
    var items = stops();
    if (!items) {
      if (direction === 'down') {
        if (!isHorizontalLayout() && hasCards) { returnToCards(); }
      }
      else if (direction === 'up' && mode === 'showcase-rail' && group === 'filters') focusNav(0, pickControlInGroup('header'));
      else focusNav(direction === 'right' ? 1 : -1);
      return;
    }
    var target = LibraryGeometry.nearest(items, current, direction);
    if (!target && direction === 'down' && !isHorizontalLayout() && hasCards) return returnToCards();
    if (target) focusNav(0, target.name);
  }
  // The bar and the remote's view follow the control that really got the focus, by pointer or by code:
  // the next arrow starts from it, OK presses it, and the view matches where the focus is.
  function viewIs(view) { return typeof Navigation.isCurrent !== 'function' || Navigation.isCurrent(view); }
  function followFocus(event) {
    if (!ui.active || isInGame || isDialogOpen) return;
    if (!viewIs(Views.Apps) && !viewIs(Views.AppsNav)) return;
    var node = event && event.target;
    if (node && node.dataset && node.dataset.appId && node.parentNode === el('game-grid')) {
      if (viewIs(Views.AppsNav)) Navigation.change(Views.Apps);
      return;
    }
    var names = controls(), at = node && node.id ? names.indexOf(node.id) : -1;
    if (at !== -1) {
      section = node.id;
      actionHint();
      navIndex = at;
      if (!viewIs(Views.AppsNav)) changeSection(Views.AppsNav);
    }
  }
  // Up/down from the grid: respects per-theme control placement (rail filters/actions, carousel header/dock, or classic nearest row).
  function navFromGrid(card, targetGroup) {
    changeSection(Views.AppsNav);
    if (targetGroup) {
      focusNav(0, pickControlInGroup(targetGroup, 'libraryPlay'));
      return;
    }
    var items = stops(), r = card && typeof card.getBoundingClientRect === 'function' ? card.getBoundingClientRect() : null;
    if (!items || !r || !r.width) { navIndex = controls().indexOf('libraryPlay'); focusNav(0); return; }
    var bottom = Math.max.apply(null, items.map(function(item) { return item.cy; })), x = r.left + r.width / 2, target = null;
    items.forEach(function(item) {
      if (bottom - item.cy <= item.h / 2 && (!target || Math.abs(item.cx - x) < Math.abs(target.cx - x))) target = item;
    });
    focusNav(0, target.name);
  }
  function focusCards() {
    section = '';
    actionHint();
    var grid = el('game-grid');
    var card = ui.cards[positions.get(ui.selected)];
    if (!card) {
      changeSection(Views.AppsNav);
      focusNav(0, 'library' + ui.filter.charAt(0).toUpperCase() + ui.filter.slice(1));
      return;
    }
    if (typeof card.focus === 'function' && typeof card.scrollIntoView === 'function') {
      try { card.focus({preventScroll:true}); } catch (e) { focusElement(card); }
    } else focusElement(card);
    LibraryGeometry.reveal(card, grid, layoutMode());
  }
  function canWrapHorizontal(grid, count) {
    if (count <= 1 || !grid) return false;
    return typeof grid.scrollWidth === 'number' && typeof grid.clientWidth === 'number' &&
      grid.clientWidth > 0 && grid.scrollWidth > grid.clientWidth;
  }
  function moveTo(card, stride) {
    if (document.activeElement === card && Number(card.dataset.appId) === ui.selected) return;
    select(card.dataset.appId, true);
    var neighbor = stride && ui.cards[positions.get(ui.selected) + stride];
    ui.predict(neighbor);
    focusCards();
  }
  function move(dx,dy) {
    var grid = el('game-grid');
    var cards = ui.cards, index = positions.get(ui.selected);
    if (index === undefined) { changeSection(Views.AppsNav); focusNav(0); return; }
    var mode = layoutMode();
    if (mode === 'showcase-rail' || mode === 'carousel') {
      if (dy < 0) { navFromGrid(cards[index], mode === 'carousel' ? 'header' : 'filters'); return; }
      if (dy > 0) { navFromGrid(cards[index], 'actions'); return; }
      var nextIndex;
      if (canWrapHorizontal(grid, cards.length)) {
        nextIndex = ((index + dx) % cards.length + cards.length) % cards.length;
      } else {
        nextIndex = Math.max(0, Math.min(cards.length - 1, index + dx));
      }
      moveTo(cards[nextIndex], Math.sign(dx));
      return;
    }
    var columns = gridColumns(grid);
    if (dy === 1 && Math.floor(index / columns) === Math.floor((cards.length - 1) / columns)) return enterFooter();
    if (mode === 'dashboard-tiles') {
      if (dy < 0 && index < columns) { navFromGrid(cards[index], 'filters'); return; }
      if (dx < 0 && index % columns === 0) { navFromGrid(cards[index], 'actions'); return; }
      if (dx !== 0) {
        var rowStart = Math.floor(index / columns) * columns;
        var rowEnd = Math.min(cards.length - 1, rowStart + columns - 1);
        var nextTile = Math.max(rowStart, Math.min(rowEnd, index + dx));
        preferredCol = nextTile % columns;
        moveTo(cards[nextTile]);
        return;
      }
      if (dy !== 0) {
        if (preferredCol === null) preferredCol = index % columns;
        var targetRow = Math.floor(index / columns) + dy;
        var maxRow = Math.floor((cards.length - 1) / columns);
        targetRow = Math.max(0, Math.min(maxRow, targetRow));
        var dest = Math.min(cards.length - 1, targetRow * columns + Math.min(columns - 1, preferredCol));
        moveTo(cards[dest], Math.sign(dy) * columns);
        return;
      }
    }
    if (dy < 0 && index < columns) { navFromGrid(cards[index]); return; }
    var target = dy ? Math.max(0,Math.min(cards.length-1,index+dy*columns)) : Math.max(Math.floor(index/columns)*columns,Math.min(cards.length-1,Math.floor(index/columns)*columns+columns-1,index+dx));
    moveTo(cards[target], Math.sign(dy) * columns);
  }
  function pageStep(delta) {
    if (isHorizontalLayout()) move(delta * 4, 0);
    else move(0, delta * 2);
  }
  function syncControl(focusedControl, wakeEl) {
    if (focusedControl && viewIs(Views.AppsNav) && !isDialogOpen) {
      var names = controls(), index = names.indexOf(focusedControl.id);
      if (index !== -1) navIndex = index;
      else if (focusedControl === wakeEl || focusedControl.id === 'quitRunningAppBtn') focusNav(0, 'libraryPlay');
    }
  }
  function restore(name) {
    var nav = name && controls().indexOf(name) !== -1;
    changeSection(nav ? Views.AppsNav : Views.Apps);
    if (nav) focusNav(0, name); else focusCards();
  }
  function acceptNav() {
    var names = controls();
    if (names.length) el(names[Math.max(0, Math.min(navIndex, names.length - 1))]).click();
  }
  return {
    layoutMode: layoutMode, isHorizontalLayout: isHorizontalLayout, viewIs: viewIs,
    resize: function() { cachedColumns = null; },
    resetLayout: function() { preferredCol = null; cachedColumns = null; },
    get section() { return section; },
    clearSection: function() { section = ''; },
    inFooter: function() { return controlGroup(section) === 'footer'; },
    restore: restore, syncControl: syncControl, followFocus: followFocus,
    move: move, pageStep: pageStep, focusCards: focusCards, focusNav: focusNav,
    navMove: navMove, acceptNav: acceptNav, returnToCards: returnToCards
  };
}
