// Menu-only console launcher. No polling, animation or per-frame work on load.
var ConsoleLibrary = (function() {
  var key = 'moonlight.console.v1';
  var prefs = { preferred: '', hosts: {} };
  var host = null, apps = [], selected = 0, filter = 'all';
  var active = false, scope = null, coverScope = null, epoch = 0, busy = false, checking = false;
  var settingsReturn = false, wakeScope = null;
  // What the last finished check found: 'online', 'offline' or 'unknown' (not checked, or checking).
  var reachState = 'unknown', wakePlay = null;
  // Play pressed while the PC is being checked: decided once that check has finished, so nothing ever says
  // "the PC is off" from an older answer. {appId}; the click already prepared the audio.
  var pendingPlay = null;
  // After a stream the host may still be closing its session: one more check before "unavailable".
  var afterStream = null, retryTimer = 0, stopGatewayWatch = null;
  var runtimeReady = false, hostsReady = false, started = false, bound = false;
  var navIndex = 0, currentRecord = null;
  var launchPending = false, launchTimer = 0;
  var refreshPending = null, refreshCovers = false;
  try {
    var saved = JSON.parse(localStorage.getItem(key));
    if (saved && typeof saved.preferred === 'string' && saved.hosts && typeof saved.hosts === 'object') prefs = saved;
  } catch (e) {} // A missing/corrupt/full store must never prevent playing.

  // Compact focus persistence: merge before opening any PC, not just its owner.
  // A single bounded record avoids serializing every cached app on each move.
  var selectedCard = null, focusTimer = 0;
  var cardsInOrder = [], positions = new Map(), byId = new Map();
  function indexCards(cards, items) {
    cardsInOrder = cards;
    positions.clear();
    cards.forEach(function(card, index) { positions.set(Number(card.dataset.appId), index); });
    byId.clear();
    items.forEach(function(app) { byId.set(app.id, app); });
  }
  function queueFocus() {
    clearTimeout(focusTimer);
    focusTimer = setTimeout(saveFocus, 200);
  }
  function flushFocus() {
    if (focusTimer) saveFocus();
  }
  try {
    var savedFocus = JSON.parse(localStorage.getItem(key + '.focus'));
    if (Array.isArray(savedFocus) && savedFocus.length === 2 &&
        typeof savedFocus[0] === 'string' && id(savedFocus[1]) &&
        savedFocus[0] !== '__proto__' && savedFocus[0] !== 'constructor' && savedFocus[0] !== 'prototype' &&
        Object.prototype.hasOwnProperty.call(prefs.hosts, savedFocus[0]) &&
        prefs.hosts[savedFocus[0]] && typeof prefs.hosts[savedFocus[0]] === 'object') {
      prefs.hosts[savedFocus[0]].focus = id(savedFocus[1]);
    }
  } catch (e) {} // Keep the legacy focus when compact storage is unavailable.
  function saveFocus() {
    clearTimeout(focusTimer); focusTimer = 0;
    try { localStorage.setItem(key + '.focus', JSON.stringify([String(host.serverUid), record().focus])); }
    catch (e) { save(); } // Keep the last good focus if every write fails.
  }
  // End compact focus persistence.

  function el(id) { return document.getElementById(id); }
  function id(value) { var n = Number(value); return Number.isInteger(n) && n > 0 && n <= 0xffffffff ? n : 0; }
  function cleanApps(list) {
    var seen = {};
    return (Array.isArray(list) ? list : []).filter(function(app) {
      if (!app || !id(app.id) || typeof app.title !== 'string' || seen[app.id]) return false;
      seen[app.id] = true; return true;
    }).map(function(app) { return { id: id(app.id), title: app.title }; });
  }
  // Menu cover reuse: bounded compressed bytes/URLs, never detached image nodes.
  var coverHost = null, renderedHost = null, coverBytes = 0;
  var coverCache = new Map();
  var maxCoverEntries = 64, maxCoverBytes = 4 * 1024 * 1024;
  function forgetCover(appId) {
    var cached = coverCache.get(appId);
    if (cached) { coverBytes -= cached.bytes; coverCache.delete(appId); }
  }
  function invalidateCovers(pc) {
    if (coverHost !== pc) return;
    // An old in-flight decode must not refill the explicitly cleared cache.
    stopCoverRun();
    coverCache.clear(); coverBytes = 0; renderedHost = null;
  }
  function prepareCovers() {
    if (coverHost !== host) {
      coverCache.clear(); coverBytes = 0; renderedHost = null; coverHost = host;
    }
    // A removed/renamed app must not resurrect an old cover on a later visit.
    var titles = new Map();
    apps.forEach(function(app) { titles.set(app.id, app.title); });
    coverCache.forEach(function(cached, appId) {
      if (titles.get(appId) !== cached.title) forgetCover(appId);
    });
  }
  function cachedCover(app) {
    var cached = coverCache.get(app.id);
    if (!cached || cached.title !== app.title) return null;
    coverCache.delete(app.id); coverCache.set(app.id, cached);
    if (cached.data) {
      var parts = [];
      for (var i = 0; i < cached.data.length; i += 8192)
        parts.push(String.fromCharCode.apply(null, cached.data.subarray(i, i + 8192)));
      return 'data:image/png;base64,' + btoa(parts.join(''));
    }
    return cached.url;
  }
  function rememberCover(app, url) {
    if (typeof url !== 'string' || !url) return;
    var bytes = (url.length + app.title.length) * 2;
    var data = null;
    // Retain PNG bytes rather than UTF-16 base64: the same 4 MiB budget holds
    // more covers. Rebuild URLs only in the visible menu, never during a game.
    if (url.indexOf('data:image/png;base64,') === 0 && typeof atob === 'function' && typeof btoa === 'function') {
      var payload = url.slice(22);
      var size = payload.length * 3 / 4 - (payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0);
      if (size + app.title.length * 2 > maxCoverBytes) { forgetCover(app.id); return; }
      try {
        var binary = atob(payload);
        data = new Uint8Array(binary.length);
        for (var i = 0; i < binary.length; i++) data[i] = binary.charCodeAt(i);
        bytes = data.byteLength + app.title.length * 2;
      } catch (e) { data = null; } // Keep the string fallback for other URL formats.
    }
    forgetCover(app.id);
    // Large images can still be displayed; they must not defeat the budget.
    if (bytes > maxCoverBytes) return;
    while (coverCache.size &&
           (coverCache.size >= maxCoverEntries || coverBytes + bytes > maxCoverBytes)) {
      forgetCover(coverCache.keys().next().value);
    }
    coverCache.set(app.id, { title: app.title, url: data ? null : url, data: data, bytes: bytes });
    coverBytes += bytes;
  }
  // End menu cover reuse.
  // A cover larger than the biggest box any layout shows it in is drawn once at that size, so drawing it when it
  // enters the screen decodes far fewer pixels. Boxes (index CSS): Split card 20% of the viewport wide, Grid card up
  // to 16% of it (max 330 px) tall, Carousel 276 px square. The big cover keeps the original.
  var thumbs = new Map(), thumbBytes = 0, maxThumbBytes = 32 * 1024 * 1024;
  var nextCover = 0;
  var COVER_SCROLL_MS = 50, COVER_REST_MS = 160;
  var coverRun = null, prefetchTimer = 0, coverTimer = 0, coverWanted = null;
  var placeholderCover = 'static/res/placeholder_error.svg';
  function clearCardCover(card) {
    if (!card || !card._mlCoverTitle) return;
    card.querySelector('img').src = placeholderCover;
    card._mlFullCover = null;
    card._mlCoverTitle = null;
  }
  function coverThumbSize(width, height) {
    var viewport = typeof window !== 'undefined' && window && window.innerWidth > 0 ? window.innerWidth : 1920;
    var needW = Math.max(276, Math.ceil(viewport * 0.2)), needH = Math.max(276, Math.min(330, Math.ceil(viewport * 0.16)));
    var scale = Math.max(needW / width, needH / height);
    return scale > 0 && scale < 1 ? {width: Math.round(width * scale), height: Math.round(height * scale)} : null;
  }
  function dropThumb(appId, clearCard) {
    var entry = thumbs.get(appId);
    thumbs.delete(appId);
    // Replace a displayed URL before revoking it; an offscreen card can be loaded again on demand.
    if (clearCard) clearCardCover(el('game-container-' + appId));
    if (entry && entry.url) {
      thumbBytes -= entry.bytes;
      try { URL.revokeObjectURL(entry.url); } catch (e) {}
    }
  }
  function makeThumbRoom(bytes, appId) {
    if (bytes > maxThumbBytes) return false;
    var rank = coverWanted && coverWanted.get(appId);
    // Prefer releasing offscreen or prefetched artwork, never evict a visible cover for a prefetch.
    while (thumbBytes + bytes > maxThumbBytes) {
      var victim = null, worst = -1;
      thumbs.forEach(function(entry, key) {
        var priority = coverWanted && coverWanted.has(key) ? coverWanted.get(key) : 3;
        if (key !== appId && entry.url && priority >= 2 && priority > worst) { victim = key; worst = priority; }
      });
      if (victim === null || worst < rank) return false;
      dropThumb(victim, true);
    }
    return true;
  }
  function dropThumbs() { Array.from(thumbs.keys()).forEach(function(appId) { dropThumb(appId); }); }
  function showCover(card, image, app, url) {
    card._mlFullCover = url;
    var entry = thumbs.get(app.id);
    if (entry && entry.full === url) { if (entry.done) image.src = entry.url || url; return; }
    // A replacement must never leave an image pointing at a revoked URL.
    if (entry && entry.url && image.src === entry.url) image.src = url;
    dropThumb(app.id);
    if (typeof Image !== 'function' || typeof URL === 'undefined' || !URL || typeof URL.createObjectURL !== 'function') {
      image.src = url; return;
    }
    entry = {full: url, url: null, bytes: 0, done: false}; thumbs.set(app.id, entry);
    var settle = function(blob) {
      if (thumbs.get(app.id) !== entry) return;
      var bytes = blob && Number(blob.size);
      if (bytes > 0 && makeThumbRoom(bytes, app.id)) {
        try { entry.url = URL.createObjectURL(blob); entry.bytes = bytes; thumbBytes += bytes; } catch (e) {}
      }
      entry.done = true;
      var current = el('game-container-' + app.id), currentImage = current && current.querySelector('img');
      if (currentImage && current._mlFullCover === url) currentImage.src = entry.url || url;
    };
    var source = new Image();
    source.onerror = function() { settle(null); };
    source.onload = function() {
      if (thumbs.get(app.id) !== entry) return;
      var size = coverThumbSize(source.naturalWidth, source.naturalHeight);
      if (!size) { settle(null); return; }
      try {
        var canvas = document.createElement('canvas'); canvas.width = size.width; canvas.height = size.height;
        var context = canvas.getContext('2d'); context.imageSmoothingQuality = 'high';
        context.drawImage(source, 0, 0, size.width, size.height);
        canvas.toBlob(settle, 'image/png');
      } catch (e) { settle(null); }
    };
    source.src = url;
  }
  function record() {
    var uid = String(host.serverUid);
    if (uid === '__proto__' || uid === 'constructor' || uid === 'prototype') throw new Error('Invalid PC identifier');
    if (!Object.prototype.hasOwnProperty.call(prefs.hosts, uid) || !prefs.hosts[uid] || typeof prefs.hosts[uid] !== 'object') prefs.hosts[uid] = {};
    var r = prefs.hosts[uid];
    if (r === currentRecord) return r;
    r.apps = cleanApps(r.apps);
    r.favorites = Array.isArray(r.favorites) ? r.favorites.map(id).filter(Boolean) : [];
    r.recent = Array.isArray(r.recent) ? r.recent.map(id).filter(Boolean).slice(0, 20) : [];
    r.hidden = Array.isArray(r.hidden) ? r.hidden.map(id).filter(Boolean) : [];
    r.focus = id(r.focus);
    currentRecord = r;
    return r;
  }
  function save() {
    clearTimeout(focusTimer); focusTimer = 0;
    try {
      localStorage.setItem(key, JSON.stringify(prefs));
      // Only retire the compact override after every host's focus is saved.
      localStorage.removeItem(key + '.focus');
      if (typeof reportSaveResult === 'function') reportSaveResult('library',{status:'ok'});
    } catch (e) {
      if (typeof reportSaveResult === 'function') reportSaveResult('library',{status:'error'});
    }
  }
  function valid(token) { return active && !isInGame && !document.hidden && token === epoch && host && (host.external === true || hosts[host.serverUid] === host); }
  function status(text) { el('libraryStatus').textContent = text; }
  function cancel() {
    if (typeof ReleaseUpdate !== 'undefined') ReleaseUpdate.cancel();
    if (typeof LibraryNavigation !== 'undefined') LibraryNavigation.viewChanged();
    epoch++;
    if (stopGatewayWatch) { stopGatewayWatch(); stopGatewayWatch = null; }
    if (scope) scope.cancel();
    stopCoverRun();
    scope = null;
    checking = false; busy = false;
    refreshPending = null; refreshCovers = false;
    if (wakeScope) wakeScope.cancel();
    wakeScope = null;
    abortWakePlay();
    clearTimeout(retryTimer); retryTimer = 0;
  }
  var section = '';
  function scrollNode() {
    return layoutMode() === 'grid-classic' && document.scrollingElement || el('game-grid');
  }
  function rememberView() {
    if (!active || !host) return;
    var scroller = scrollNode(), r = record();
    var state = [filter, section, scroller.scrollLeft || 0, scroller.scrollTop || 0];
    if (selected) r.focus = selected;
    if (JSON.stringify(state) !== JSON.stringify(r.view || ['all','',0,0])) {
      r.view = state;
      save();
    }
  }
  function restoreView(view) {
    if (isDialogOpen) {
      if (document.activeElement === document.body && el('libraryPicker').open && viewIs(Views.UtilityDialog))
        Views.UtilityDialog.switch();
    } else {
      var nav = view[1] && controls().indexOf(view[1]) !== -1;
      changeSection(nav ? Views.AppsNav : Views.Apps);
      if (nav) focusNav(0, view[1]); else focusCards();
    }
    if (view[0] === filter && positions.has(selected)) {
      scrollNode().scrollLeft = Number(view[2]) || 0;
      scrollNode().scrollTop = Number(view[3]) || 0;
      scheduleCovers();
    }
  }
  function hide(preserveLaunch) {
    rememberView();
    flushFocus();
    dropPendingPlay(); // leaving the library: a Play still waiting for the check starts nothing
    if (!preserveLaunch && typeof startGame === 'function' && startGame.pending) startGame.pending.cancel();
    cancel();
    if (active && !preserveLaunch && host && host.external && host.close) host.close();
    active = false;
    clearTimeout(launchTimer); launchTimer = 0; launchPending = false;
    cancelHeroArt();
    document.body.classList.remove('console-library');
    el('console-panel').style.display = 'none';
    el('libraryPCsBtn').style.display = 'none';
    el('libraryHomeBtn').style.display = 'none';
    if (typeof TransportRouter !== 'undefined') TransportRouter.clearHost();
  }
  function suspend() {
    // Called before streaming. Late replies cannot render, save or start tasks.
    hide(true);
    el('game-grid').textContent = '';
    indexCards([], []);
    dropThumbs(); // no cover thumbnail is kept during gameplay
    selectedCard = null;
  }
  function pause() {
    rememberView();
    flushFocus();
    dropPendingPlay();
    cancel();
    if (active && !isInGame && host && host.external && host.close) host.close();
    clearTimeout(launchTimer); launchTimer = 0; launchPending = false;
    cancelHeroArt();
  }
  function resume() {
    if (document.hidden) return;
    if (active) {
      refresh();
      restoreView(record().view || []);
      checkRelease();
    } else if (!started && runtimeReady && hostsReady) ready('runtime');
  }
  function preferred() {
    if (Object.prototype.hasOwnProperty.call(hosts, prefs.preferred)) return hosts[prefs.preferred];
    var bridge = typeof WebRtcBridge !== 'undefined' ? WebRtcBridge : null;
    var remote = bridge && bridge.preferredHost ? bridge.preferredHost(prefs.preferred) : null;
    if (remote) return remote;
    var values = Object.keys(hosts).map(function(uid) { return hosts[uid]; });
    if (bridge && bridge.preferredHost && !values.length) return bridge.preferredHost(null);
    return values.length === 1 ? values[0] : null;
  }
  var HEADER_CONTROLS = ['libraryPCsBtn', 'transportBadge', 'themeBtn', 'languageBtn', 'settingsBtn', 'quitRunningAppBtn'];
  var ACTION_CONTROLS = ['libraryWake', 'libraryPlay'];
  var FOOTER_CONTROLS = ['libraryProfile','libraryFavorite'];
  var FILTER_CONTROLS = ['libraryAll', 'libraryFavorites', 'libraryRecent', 'librarySearch', 'libraryAZ', 'libraryVisibility', 'libraryRefresh'];
  var preferredCol = null;
  var cachedColumns = null;
  var lastHeroArtSrc = '';
  var heroArtTimer = 0, heroArtToken = 0;
  // Longer than the 90 ms repeat. A held first step also waits for release.
  var HERO_ART_REST_MS = 120, waitingForRelease = false;
  function cancelHeroArt() { clearTimeout(heroArtTimer); heroArtTimer = 0; waitingForRelease = false; heroArtToken++; }
  if (typeof window !== 'undefined' && window && typeof window.addEventListener === 'function') {
    window.addEventListener('resize', function() { cachedColumns = null; scheduleCovers(); });
  }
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
  function syncGridDisplay(explicitMode) {
    var mode = layoutMode(explicitMode);
    if (!padLabels) setTextIfChanged(el('keyFilter'), mode === 'carousel' ? '↓' : '↑');
    var horiz = mode === 'showcase-rail' || mode === 'carousel';
    var grid = el('game-grid');
    if (grid && grid.style) grid.style.display = horiz ? 'flex' : 'grid';
    var panel = el('console-panel');
    if (panel && panel.style) panel.style.display = mode === 'grid-classic' ? 'block' : 'contents';
  }
  function onThemeLayoutChange(explicitMode) {
    if (!active || isInGame) return;
    preferredCol = null;
    cachedColumns = null;
    syncGridDisplay(explicitMode);
    updateSelection();
    scheduleCovers();
    syncHeroArtNow();
    var card = el('game-container-' + selected);
    if (card && card.parentNode === el('game-grid') && typeof card.scrollIntoView === 'function') {
      card.scrollIntoView(isHorizontalLayout(explicitMode)
        ? { inline: 'nearest', block: 'nearest', behavior: 'auto' }
        : { block: 'nearest', behavior: 'auto' });
    }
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
    return ['libraryPCsBtn','transportBadge','themeBtn','languageBtn','settingsBtn','quitRunningAppBtn','libraryWake','libraryPlay','libraryAll','libraryFavorites','libraryRecent','librarySearch','libraryAZ','libraryVisibility','libraryRefresh'].concat(FOOTER_CONTROLS).filter(function(name) {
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
    var here = items.filter(function(item) { return item.name === current; })[0] || items[0];
    var tolerance = here.h / 2, target = null;
    function closer(item) { return !target || Math.abs(item.cx - here.cx) < Math.abs(target.cx - here.cx); }
    if (direction === 'left' || direction === 'right') {
      items.forEach(function(item) {
        var d = item.cx - here.cx;
        if (Math.abs(item.cy - here.cy) <= tolerance && (direction === 'right' ? d > 0 : d < 0) && closer(item)) target = item;
      });
    } else {
      var sign = direction === 'down' ? 1 : -1, rowDistance = null;
      items.forEach(function(item) {
        var dy = (item.cy - here.cy) * sign;
        if (dy > tolerance && (rowDistance === null || dy < rowDistance)) rowDistance = dy;
      });
      if (rowDistance === null) { if (direction === 'down' && !isHorizontalLayout() && hasCards) Navigation.change(Views.Apps); return; }
      items.forEach(function(item) {
        if (Math.abs((item.cy - here.cy) * sign - rowDistance) <= tolerance && closer(item)) target = item;
      });
    }
    if (target) focusNav(0, target.name);
  }
  // The bar and the remote's view follow the control that really got the focus, by pointer or by code:
  // the next arrow starts from it, OK presses it, and the view matches where the focus is.
  function viewIs(view) { return typeof Navigation.isCurrent !== 'function' || Navigation.isCurrent(view); }
  function followFocus(event) {
    if (!active || isInGame || isDialogOpen) return;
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
  function picked() { return byId.get(selected) || apps.find(function(app) { return app.id === selected; }); }
  function hostReady() { return host.online && (!host.ppkstr || host._authenticatedOnline === true); }
  function heroArtShown() {
    var modeNow = layoutMode();
    return modeNow === 'showcase-rail' || modeNow === 'dashboard-tiles';
  }
  function heroArtSource() {
    var app = picked();
    var card = el('game-container-' + selected);
    if (card && card.parentNode !== el('game-grid')) card = null;
    var coverImg = card && typeof card.querySelector === 'function' ? card.querySelector('img') : null;
    return (card && card._mlFullCover) || (coverImg && (coverImg.getAttribute && coverImg.getAttribute('src') || coverImg.src)) ||
      (app ? cachedCover(app) : '') || '';
  }
  function syncHeroArtNow() {
    cancelHeroArt();
    var heroArt = el('libraryHeroArt');
    if (!heroArt) return;
    if (!heroArtShown()) {
      if (!heroArt.hidden) heroArt.hidden = true;
      return;
    }
    var coverSrc = heroArtSource();
    if (coverSrc) {
      if (coverSrc !== lastHeroArtSrc) {
        lastHeroArtSrc = coverSrc;
        if (typeof heroArt.setAttribute === 'function') heroArt.setAttribute('src', coverSrc);
        else heroArt.src = coverSrc;
      }
      if (heroArt.hidden) heroArt.hidden = false;
    } else if (!heroArt.hidden) {
      heroArt.hidden = true;
    }
  }
  // Once the focus rests, the new cover is decoded off the page and only then shown, so the swap never waits on a decode.
  function restHeroArt() {
    heroArtTimer = 0;
    var src = heroArtSource();
    if (!src || src === lastHeroArtSrc || typeof Image !== 'function') { syncHeroArtNow(); return; }
    var token = heroArtToken, probe = new Image();
    var show = function() { if (token === heroArtToken && active && !isInGame) syncHeroArtNow(); };
    probe.src = src;
    if (typeof probe.decode === 'function') probe.decode().then(show, show);
    else { probe.onload = probe.onerror = show; }
  }
  function scheduleHeroArt() {
    cancelHeroArt();
    if (!heroArtShown()) {
      var heroArt = el('libraryHeroArt');
      if (heroArt && !heroArt.hidden) heroArt.hidden = true;
      return;
    }
    heroArtTimer = setTimeout(function() {
      heroArtTimer = 0;
      if (typeof LibraryNavigation !== 'undefined' && LibraryNavigation.holdingDirection()) {
        waitingForRelease = true;
        return;
      }
      restHeroArt();
    }, HERO_ART_REST_MS);
  }
  function directionEnded() {
    if (!waitingForRelease) return;
    waitingForRelease = false;
    // A reversal in this poll cancels the old selection before any decode starts.
    if (active && !isInGame && !document.hidden) heroArtTimer = setTimeout(restHeroArt, 0);
  }
  function setTextIfChanged(node, text) {
    if (node && node.textContent === text) return;
    if (node && node.id !== 'libraryTitle' && typeof MenuI18n !== 'undefined' && MenuI18n.text)
      text = MenuI18n.text(text);
    if (node && node.textContent !== text) node.textContent = text;
  }
  var padLabels;
  function input(index) {
    var family = index == null || typeof ControllerIdentity === 'undefined' ? null : ControllerIdentity.familyAt(index);
    if (family === padLabels) return;
    padLabels = family;
    if (!el('keyAccept')) return;
    var labels = family && ControllerIdentity.labels(family);
    setTextIfChanged(el('keyAccept'), labels ? labels.accept : 'OK');
    setTextIfChanged(el('keyBack'), labels ? labels.back : '↩');
    setTextIfChanged(el('keyProfile'), labels ? labels.face2 : 'CH−');
    setTextIfChanged(el('keyFavorite'), labels ? labels.face3 : 'CH+');
    setTextIfChanged(el('filterHint'), labels ? 'Switch filters' : 'Go to filters');
    setTextIfChanged(el('keyFilter'), labels ? labels.lb : layoutMode() === 'carousel' ? '↓' : '↑');
    el('keyFilterNext').hidden = !labels;
    if (labels) setTextIfChanged(el('keyFilterNext'), labels.rb);
    el('pageHint').hidden = !labels;
    if (labels) {
      setTextIfChanged(el('keyPage'), labels.lt);
      setTextIfChanged(el('keyPageNext'), labels.rt);
    }
    el('libraryHints').dataset.family = family || 'remote';
  }
  function actionHint() {
    var play = el('libraryPlay');
    setTextIfChanged(el('keyAction'), section || !selected ? 'Select' : play.textContent);
  }
  var summarySettings;
  function profileSummary(app) {
    var summary = el('librarySummary');
    if (!summary) return;
    var hidden = !app || typeof currentStreamSettings !== 'function';
    if (summary.hidden !== hidden) summary.hidden = hidden;
    if (summary.hidden) return;
    if (!summarySettings) summarySettings = currentStreamSettings();
    var current = summarySettings;
    var profile = typeof effectiveStreamProfile === 'function' && effectiveStreamProfile(host, app.id, current);
    var s = Object.assign({}, current, profile && profile.values);
    var size = String(s.resolution).split(':');
    var resolution = s.resolution === '3840:2160' ? '4K' : size[1] ? size[1] + 'p' : 'Auto';
    var audio = {Stereo:'Stereo', '51Surround':'5.1', '71Surround':'7.1'}[s.audio] || 'Auto';
    setTextIfChanged(el('libraryVideo'), [resolution, s.frameRate ? s.frameRate + ' FPS' : 'Auto',
      s.codec || 'Auto', s.hdr ? 'HDR' : 'SDR'].join(' · '));
    setTextIfChanged(el('libraryAudio'), (s.bitrate ? s.bitrate + ' Mbps' : 'Auto') + ' · Audio ' + audio);
  }
  function updateSelection(deferArt, selectionOnly) {
    var app = picked(), r = record();
    var titleEl = el('libraryTitle');
    if (!titleEl.getAttribute || titleEl.getAttribute('data-i18n-skip') !== String(!!app))
      titleEl.setAttribute('data-i18n-skip', String(!!app));
    setTextIfChanged(titleEl, app ? app.title : 'Your library');
    var playEl = el('libraryPlay');
    var label = app && host.online && Number(host.currentGame) === app.id ? 'Resume' : 'Play';
    if (app && !host.online && wakeMode() !== 'play') label = 'Wake and play';
    setTextIfChanged(playEl, label);
    actionHint();
    profileSummary(app);
    // Availability is advisory. Play never wakes a PC or waits for a probe.
    var playDisabled = !app;
    if (playEl.disabled !== playDisabled) playEl.disabled = playDisabled;
    var favEl = el('libraryFavorite');
    var favDisabled = !app || busy;
    if (favEl.disabled !== favDisabled) favEl.disabled = favDisabled;
    var isFav = !!app && r.favorites.indexOf(app.id) !== -1;
    setTextIfChanged(el('favoriteLabel'), isFav ? 'Unfavorite' : 'Favorite');
    if (!favEl.getAttribute || favEl.getAttribute('aria-pressed') !== String(isFav))
      favEl.setAttribute('aria-pressed', isFav);
    var profEl = el('libraryProfile');
    if (profEl.disabled !== favDisabled) profEl.disabled = favDisabled;
    setTextIfChanged(el('profileLabel'), app && typeof StreamProfiles !== 'undefined' &&
      StreamProfiles.hasGame(String(host.serverUid), app.id) ? 'Profile ●' : 'Profile');
    if (!selectionOnly) updateDeviceControls();
    updateCardFocus(deferArt);
  }
  function updateDeviceControls() {
    setTextIfChanged(el('libraryRefresh'), 'Refresh PC and library');
    var wakeEl = el('libraryWake');
    var focusedControl = document.activeElement;
    wakeEl.hidden = !!host.online;
    if (wakeEl.disabled !== !!wakeScope) wakeEl.disabled = !!wakeScope;
    if (el('libraryRefresh').disabled) el('libraryRefresh').disabled = false;
    var quitDisplay = host.online && Number(host.currentGame) > 0 ? '' : 'none';
    if (el('quitRunningAppBtn').style.display !== quitDisplay) el('quitRunningAppBtn').style.display = quitDisplay;
    if (focusedControl && viewIs(Views.AppsNav) && !isDialogOpen) {
      var names = controls(), index = names.indexOf(focusedControl.id);
      if (index !== -1) navIndex = index;
      else if (focusedControl === wakeEl || focusedControl.id === 'quitRunningAppBtn') focusNav(0, 'libraryPlay');
    }
  }
  function updateCardFocus(deferArt) {
    var card = el('game-container-' + selected);
    if (card && card.parentNode !== el('game-grid')) card = null;
    if (selectedCard !== card) {
      if (selectedCard) { selectedCard.classList.toggle('hovered', false); selectedCard.tabIndex = -1; }
      selectedCard = card;
    }
    if (card && !card.classList.contains('hovered')) card.classList.toggle('hovered', true);
    if (card && card.tabIndex !== 0) card.tabIndex = 0;
    if (deferArt) scheduleHeroArt();
    else syncHeroArtNow();
  }
  function select(appId, deferArt) {
    if (!active || isInGame || !id(appId) || id(appId) === selected) return;
    nextCover = 0;
    selected = id(appId); record().focus = selected; queueFocus(); updateSelection(!!deferArt, true);
    if (deferArt && coverRun && typeof el('game-grid').getBoundingClientRect === 'function') {
      clearTimeout(prefetchTimer);
      prefetchTimer = setTimeout(function() { prefetchTimer = 0; nextCover = 0; planCovers(); }, COVER_REST_MS);
    }
    // A loaded card needs no cover work on focus alone. Scrolling triggers its own coalesced update.
    if (!selectedCard || !selectedCard._mlCoverTitle) scheduleCovers();
  }
  var collator, orderCache;
  var titleOptions = {numeric: true, sensitivity: 'base'};
  try { collator = new Intl.Collator(undefined, titleOptions); } catch (e) { /* Older TV engines. */ }
  function list(changedFavorite) {
    var r = record(), descending = el('sortAppsListSwitch').checked;
    var current = Number(host.currentGame) || 0;
    var reuse = orderCache && orderCache.apps === apps && orderCache.filter === filter &&
      orderCache.current === current && orderCache.descending === descending && orderCache.recent === r.recent;
    if (reuse && !changedFavorite) return orderCache.items;
    var favorites = new Set(r.favorites), hidden = new Set(r.hidden);
    function included(app) {
      return !hidden.has(app.id) && (filter === 'all' ||
        (filter === 'favorites' ? favorites.has(app.id) : r.recent.indexOf(app.id) !== -1));
    }
    function rank(app) { return current === app.id ? 0 : favorites.has(app.id) ? 1 : 2; }
    function compare(a,b) {
      if (filter === 'recent') return r.recent.indexOf(a.id) - r.recent.indexOf(b.id);
      var priority = rank(a) - rank(b);
      if (priority) return priority;
      var result = collator ? collator.compare(a.title,b.title) : a.title.localeCompare(b.title, undefined, titleOptions);
      return descending ? -result : result;
    }
    var items;
    if (reuse) {
      // Only the changed game's rank can have moved. Keep equal titles in catalog order.
      items = orderCache.items.slice();
      var removed = items.splice(positions.get(changedFavorite),1)[0];
      if (included(removed)) {
        var lo = 0, hi = items.length;
        while (lo < hi) {
          var mid = (lo + hi) >> 1;
          var cmp = compare(items[mid],removed) || apps.indexOf(items[mid]) - apps.indexOf(removed);
          if (cmp < 0) lo = mid + 1; else hi = mid;
        }
        items.splice(lo,0,removed);
      }
    } else items = apps.filter(included).sort(compare);
    orderCache = {apps:apps, filter:filter, current:current, descending:descending, recent:r.recent, items:items};
    return items;
  }
  function render(forceCovers, cacheOnly) {
    if (!active || isInGame) return;
    var r = record(), items = list(), grid = el('game-grid'), token = epoch, fragment = document.createDocumentFragment();
    if (renderedHost !== host) dropThumbs(); // another PC: its covers never reuse this one's thumbnails
    prepareCovers();
    var previous = new Map(), cards = [];
    if (renderedHost === host) {
      Array.from(grid.children).forEach(function(card) { previous.set(Number(card.dataset.appId), card); });
    }
    if (!items.some(function(app) { return app.id === selected; })) selected = items.length ? items[0].id : 0;
    items.forEach(function(app) {
      var card = previous.get(app.id), image, label, badge;
      if (!card) {
        card = document.createElement('button');
        card.type = 'button'; card.id = 'game-container-' + app.id;
        card.tabIndex = -1;
        card.className = 'game-container console-card'; card.dataset.appId = app.id;
        image = document.createElement('img'); image.alt = '';
        label = document.createElement('span'); label.className = 'console-card-title';
        badge = document.createElement('span'); badge.className = 'console-card-badge';
        card.appendChild(image); card.appendChild(label); card.appendChild(badge);
        card.onclick = function() { select(app.id); play(app.id); };
        card.onfocus = function() { select(app.id); };
      } else {
        image = card.querySelector('img');
        label = card.querySelector('.console-card-title');
        badge = card.querySelector('.console-card-badge');
      }
      if (card._mlLabel !== app.title) {
        card.setAttribute('aria-label', app.title);
        card._mlLabel = app.title;
      }
      if (label.textContent !== app.title) label.textContent = app.title;
      var badgeText = host.online && Number(host.currentGame) === app.id ? 'Resume' : r.favorites.indexOf(app.id) !== -1 ? '★' : '';
      if (badge.textContent !== badgeText) badge.textContent = badgeText;
      if (card._mlCoverTitle !== app.title) {
        dropThumb(app.id);
        card._mlFullCover = null;
        card._mlCoverTitle = null;
        image.src = placeholderCover;
      }
      cards.push(card);
    });
    // Status-only refreshes retain the exact cards/images and their decoding.
    var unchanged = grid.children.length === cards.length && cards.every(function(card, index) { return grid.children[index] === card; });
    if (!unchanged) {
      cards.forEach(function(card) { fragment.appendChild(card); });
      grid.textContent = ''; grid.appendChild(fragment);
    }
    indexCards(cards, items);
    renderedHost = host;
    el('libraryEmpty').hidden = items.length !== 0;
    el('libraryEmpty').textContent = apps.length ? 'No games in this section. Choose All games.' : 'Start the PC and Sunshine, then use Refresh PC and library.';
    ['All','Favorites','Recent'].forEach(function(name) {
      el('library'+name).setAttribute('aria-pressed', filter === name.toLowerCase());
    });
    updateSelection();
    // Two covers at a time, in viewport order. Subsequent scrolling reuses the same menu scope.
    stopCoverRun(true);
    coverScope = createMenuRequestScope();
    coverRun = {scope: coverScope, token: token, items: items, cacheOnly: cacheOnly === true,
      force: forceCovers === true, attempted: new Map(), inFlight: new Set(), pending: 0, queue: [], waiters: []};
    return planCovers(true);
  }
  function stopCoverRun(keepDecodes) {
    nextCover = 0;
    clearTimeout(prefetchTimer); prefetchTimer = 0;
    clearTimeout(coverTimer); coverTimer = 0;
    if (coverScope) coverScope.cancel();
    coverScope = null; coverRun = null; coverWanted = null;
    // Do not allow late decodes to restore artwork after a refresh, a host change or gameplay.
    if (!keepDecodes) thumbs.forEach(function(entry, key) { if (!entry.done) dropThumb(key, true); });
  }
  function coverPriorities(cards) {
    var wanted = new Map(), grid = el('game-grid');
    var geometry = typeof window !== 'undefined' && window.innerWidth > 0 && window.innerHeight > 0 &&
      typeof grid.getBoundingClientRect === 'function';
    var frame = geometry && grid.getBoundingClientRect();
    var left = frame ? Math.max(0, frame.left) : 0, right = frame ? Math.min(window.innerWidth, frame.right) : 0;
    var top = frame ? Math.max(0, frame.top) : 0, bottom = frame ? Math.min(window.innerHeight, frame.bottom) : 0;
    // All four layouts advance monotonically along the scrolling axis.
    var rail = isHorizontalLayout(), low = 0, high = cards.length;
    if (geometry && frame.width && frame.height) {
      while (low < high) {
        var mid = (low + high) >> 1;
        var rect = cards[mid].getBoundingClientRect();
        if (rail ? rect.right + rect.width < left : rect.bottom + rect.height < top) low = mid + 1;
        else high = mid;
      }
    }
    if (positions.has(selected)) wanted.set(selected, 0);
    for (var index = low; index < cards.length; index++) {
      var card = cards[index], appId = Number(card.dataset.appId);
      if (appId === selected) continue;
      var r = geometry && card.getBoundingClientRect && card.getBoundingClientRect();
      if (!r || !r.width || !r.height) { wanted.set(appId, 1); continue; }
      if (rail ? r.left - r.width > right : r.top - r.height > bottom) break;
      var dx = Math.max(left - r.right, r.left - right, 0);
      var dy = Math.max(top - r.bottom, r.top - bottom, 0);
      if (r.right > left && r.left < right && r.bottom > top && r.top < bottom) wanted.set(appId, 1);
      else if (dx <= r.width && dy <= r.height) wanted.set(appId, 2);
    }
    return wanted;
  }
  function planCovers(waitForBatch) {
    var run = coverRun;
    if (!run || !valid(run.token) || !run.scope.active) return Promise.resolve();
    var wanted = coverPriorities(cardsInOrder);
    // Keep at most one predicted neighbor across layout gaps larger than the normal margin.
    if (prefetchTimer && nextCover && positions.has(nextCover) && !wanted.has(nextCover)) wanted.set(nextCover, 2);
    var previous = coverWanted || positions;
    coverWanted = wanted;
    previous.forEach(function(priority, appId) {
      if (!wanted.has(appId)) { dropThumb(appId, true); run.attempted.delete(appId); }
    });
    thumbs.forEach(function(entry, appId) { if (!wanted.has(appId)) dropThumb(appId); });
    var remaining = Array.from(wanted.keys(), function(appId) { return byId.get(appId); });
    remaining.sort(function(a, b) { return wanted.get(a.id) - wanted.get(b.id); });
    run.queue = [];
    remaining.forEach(function(app) {
      var card = el('game-container-' + app.id);
      if (!card || run.inFlight.has(app.id)) return;
      if (prefetchTimer && app.id !== nextCover && wanted.get(app.id) === 2) return;
      // A prefetched card evicted for budget can become visible: retry at the higher priority.
      if (run.attempted.has(app.id) && (card._mlCoverTitle === app.title || run.attempted.get(app.id) <= wanted.get(app.id))) return;
      if (card._mlCoverTitle !== app.title) {
        var url = cachedCover(app);
        if (url) {
          showCover(card, card.querySelector('img'), app, url);
          card._mlCoverTitle = app.title;
        }
      }
      if (run.force || card._mlCoverTitle !== app.title) run.queue.push(app);
    });
    if (picked() && heroArtShown() && !lastHeroArtSrc) scheduleHeroArt();
    var done = waitForBatch ? new Promise(function(resolve) { run.waiters.push(resolve); }) : null;
    pumpCovers(run);
    return done;
  }
  function pumpCovers(run) {
    while (valid(run.token) && run.scope.active && run.pending < 2 && run.queue.length) {
      loadCover(run, run.queue.shift());
    }
    if (!run.pending && (!run.scope.active || !valid(run.token) || !run.queue.length)) {
      run.waiters.splice(0).forEach(function(resolve) { resolve(); });
    }
  }
  function loadCover(run, app) {
    run.attempted.set(app.id, coverWanted.get(app.id)); run.inFlight.add(app.id); run.pending++;
    var card = el('game-container-' + app.id);
    host.getBoxArt(app.id, run.scope, run.cacheOnly || !hostReady(), run.force).then(function(url) {
      if (valid(run.token) && run.scope.active && card && card.isConnected && coverWanted && coverWanted.has(app.id)) {
        rememberCover(app, url);
        showCover(card, card.querySelector('img'), app, url);
        card._mlCoverTitle = app.title;
        if (app.id === selected) scheduleHeroArt();
      }
    }, function() {}).then(function() {
      run.inFlight.delete(app.id); run.pending--; pumpCovers(run);
    });
  }
  function scheduleCovers() {
    if (!coverRun || !active || isInGame || document.hidden || coverTimer ||
        typeof window === 'undefined' || !(window.innerHeight > 0) || typeof el('game-grid').getBoundingClientRect !== 'function') return;
    coverTimer = setTimeout(function() {
      coverTimer = 0; planCovers();
    }, COVER_SCROLL_MS);
  }
  function connect(current, token) {
    return host.connect(current).then(function(address) {
      if (!valid(token) || !current.active) throw new Error('Menu request cancelled');
      return address;
    });
  }
  function scheduleReturnCheck(token) {
    if (host.webrtcOnly) {
      host.online = false;
      reachState = 'unknown';
    }
    status('Checking PC...');
    clearTimeout(retryTimer);
    retryTimer = setTimeout(function() {
      retryTimer = 0;
      if (valid(token)) refresh(false);
    }, 4000);
  }
  function watchGateway(token, returning) {
    var gateway = host.webrtcOnly && host.gateway && host.gateway();
    if (!gateway) return;
    // A late disconnect can follow a successful catalog response. Only the
    // first connection after streaming gets a second try, never a retry loop.
    function disconnected() {
      if (!valid(token) || retryTimer) return;
      host.online = false;
      if (returning) scheduleReturnCheck(token);
      else {
        reachState = 'offline';
        status('Not connected to this host. Use Refresh PC and library.');
      }
      updateSelection();
    }
    if (gateway.ready === false) disconnected();
    else stopGatewayWatch = gateway.subscribe(function(message) {
      if (message.type === 'connection-closed') disconnected();
    });
  }
  function refresh(forceCovers) {
    if (!active || isInGame || document.hidden) return Promise.resolve();
    if (refreshPending) {
      refreshCovers = refreshCovers || forceCovers === true;
      return refreshPending;
    }
    cancel(); scope = createMenuRequestScope();
    var current = scope, token = epoch, reached = false;
    if (afterStream !== host) afterStream = null;
    var returningGateway = afterStream === host && host.webrtcOnly === true;
    if (returningGateway) afterStream = null;
    refreshCovers = forceCovers === true;
    checking = true; reachState = 'unknown';
    status('Checking PC...'); updateSelection();
    // Disk-only artwork is independent of network discovery, including a cold
    // menu/offline PC. Never queue downloads in front of the status request.
    var cached = render(false, true);
    // One bounded startup/return check only. No retry loop or wake intent.
    refreshPending = current.request(function() {
      return connect(current,token);
    }, 26000).then(function() {
        reached = true; reachState = 'online'; afterStream = null;
        if (!hostReady()) throw new Error('Sunshine is still starting.');
        if (!host.paired) throw new Error('Pair the device to access its library.');
        checking = host.webrtcOnly === true;
        status('PC online · Loading games...'); updateSelection();
        return host.getAppListWithCacheFlush(current);
    }).then(function(value) {
      if (!valid(token)) return;
      var fresh = cleanApps(value);
      if (apps.length !== fresh.length || fresh.some(function(app,i) {
        return apps[i].id !== app.id || apps[i].title !== app.title;
      })) apps = fresh;
      record().apps = apps; host._memCachedApplist = apps;
      save(); checking = false;
      status('PC online · ' + apps.length + ' games');
      watchGateway(token, returningGateway);
      if (host.online) resumePendingPlay();
      else if (!retryTimer) dropPendingPlay();
      return cached.then(function() {
        if (valid(token)) return render(refreshCovers);
      });
    }, function(error) {
      if (!valid(token)) return;
      checking = false;
      current.cancel();
      // A reachable unpaired PC is different from an offline PC.
      var closing = error && error.clientStreamStopping;
      if (!reached && !closing) { host.online = false; reachState = 'offline'; }
      // No response cannot distinguish a powered-off PC from a slow Sunshine,
      // firewall or network failure. Do not claim to have measured its power.
      // A gateway can still be releasing media when authentication or the first list request runs.
      var retryGateway = returningGateway && (reached || !error || !error.code || error.unreachable || error.code === 'gateway-websocket');
      if (!closing && (retryGateway || (!reached && afterStream && !(error && error.unreachable)))) {
        afterStream = null;
        scheduleReturnCheck(token);
        return cached;
      }
      if (reached && !host.paired) status('Pairing required · Open Devices.');
      else status(closing ? 'Previous stream is still closing. Retry shortly.' : !reached ? 'PC unavailable. Turn it on or use Wake PC, then use Refresh PC and library.' : 'Games unavailable · Use Refresh PC and library.');
      if (host.webrtcOnly) dropPendingPlay();
      else resumePendingPlay();
      // The PC may have a new IP from the router: search the local network, then check it again.
      if (!reached && !closing && host.external === true) {
        // A gateway is found again by its own identity, not by the WASM subnet search.
        if (typeof WebRtcBridge !== 'undefined' && typeof WebRtcBridge.followMovedHost === 'function') {
          WebRtcBridge.followMovedHost(host, function() { if (active && !isInGame && valid(token)) refresh(false); });
        }
      } else if (!reached && !closing && typeof findMovedPc === 'function') {
        findMovedPc(host, function() { if (active && !isInGame && valid(token)) refresh(false); });
      }
      return cached;
    }).then(function() {
      if (!valid(token)) return;
      refreshPending = null; refreshCovers = false; updateSelection();
    });
    updateSelection();
    return refreshPending;
  }
  function focusCards() {
    section = '';
    actionHint();
    var grid = el('game-grid');
    var card = cardsInOrder[positions.get(selected)];
    if (!card) { changeSection(Views.AppsNav); focusNav(0); return; }
    if (typeof card.focus === 'function' && typeof card.scrollIntoView === 'function') {
      try { card.focus({preventScroll:true}); } catch (e) { focusElement(card); }
    } else focusElement(card);
    if (typeof card.scrollIntoView === 'function') {
      // Focus has already flushed the layout. Read only the target and its clipping frame.
      if (card.getBoundingClientRect && grid.getBoundingClientRect && window.innerHeight) {
        var box = card.getBoundingClientRect(), frame = grid.getBoundingClientRect();
        var header = layoutMode() === 'grid-classic' && el('main-header');
        var top = header && header.getBoundingClientRect ? header.getBoundingClientRect().bottom : 0;
        if (box.width && box.height && box.left >= Math.max(0, frame.left) &&
            box.right <= Math.min(window.innerWidth, frame.right) && box.top >= Math.max(top, frame.top) &&
            box.bottom <= Math.min(window.innerHeight * 0.92, frame.bottom)) return;
      }
      if (isHorizontalLayout()) {
        if (!(typeof grid.clientWidth === 'number' && grid.clientWidth > 0 && typeof grid.scrollWidth === 'number' && grid.scrollWidth <= grid.clientWidth)) {
          card.scrollIntoView({ inline: 'nearest', block: 'nearest', behavior: 'auto' });
        }
      } else {
        card.scrollIntoView({ block: 'nearest', behavior: 'auto' });
      }
    }
  }
  function canWrapHorizontal(grid, count) {
    if (count <= 1 || !grid) return false;
    return typeof grid.scrollWidth === 'number' && typeof grid.clientWidth === 'number' &&
      grid.clientWidth > 0 && grid.scrollWidth > grid.clientWidth;
  }
  function moveTo(card, stride) {
    if (document.activeElement === card && Number(card.dataset.appId) === selected) return;
    select(card.dataset.appId, true);
    var neighbor = stride && cardsInOrder[positions.get(selected) + stride];
    nextCover = neighbor ? Number(neighbor.dataset.appId) : 0;
    if (neighbor && !neighbor._mlCoverTitle) scheduleCovers();
    focusCards();
  }
  function move(dx,dy) {
    var grid = el('game-grid');
    var cards = cardsInOrder, index = positions.get(selected);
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
  function favorite() {
    if (!active || !picked() || busy || isInGame) return;
    var r = record(), at = r.favorites.indexOf(selected);
    if (at === -1) r.favorites.push(selected); else r.favorites.splice(at,1);
    var grid = el('game-grid'), index = positions.get(selected), card = cardsInOrder[index];
    if (filter === 'favorites' && at !== -1) {
      var neighbor = cardsInOrder[index + 1] || cardsInOrder[index - 1];
      if (!neighbor) { filter = 'all'; save(); render(); return; }
      selected = r.focus = Number(neighbor.dataset.appId);
    }
    var items = list(Number(card.dataset.appId));
    var cards = items.map(function(app) { return cardsInOrder[positions.get(app.id)]; });
    var target = cards.indexOf(card);
    var focused = document.activeElement === card;
    if (target === -1) {
      grid.removeChild(card);
      dropThumb(Number(card.dataset.appId));
    } else {
      if (Number(host.currentGame) !== selected || !host.online)
        card.querySelector('.console-card-badge').textContent = at === -1 ? '★' : '';
      if (index !== target) grid.insertBefore(card, cardsInOrder[target > index ? target + 1 : target] || null);
    }
    indexCards(cards, items);
    save(); updateSelection();
    if (focused) focusCards();
    if (coverRun) planCovers(false);
  }
  function launch(appId, audioReady) {
    var chosenHost = host;
    afterStream = chosenHost;
    var r = record();
    if (r.focus !== appId) { r.focus = appId; saveFocus(); }
    r.recent = [appId].concat(r.recent.filter(function(old) { return old !== appId; })).slice(0,20);
    save(); cancel(); updateSelection();
    launchPending = true;
    clearTimeout(launchTimer);
    launchTimer = setTimeout(function() { launchPending = false; launchTimer = 0; },2000);
    // Keep the original manual launcher in the user's audio gesture.
    // A host that is not a WASM PC (a WebRTC gateway) starts the stream itself.
    if (chosenHost.external === true && typeof chosenHost.play === 'function') chosenHost.play(appId, audioReady);
    else startGame(chosenHost,appId,audioReady);
  }
  function play(appId) {
    if (!active || isInGame || launchPending || !apps.some(function(app) { return app.id === id(appId); })) return;
    appId = id(appId); select(appId);
    if (!host.paired) { snackbarLog('Pair this PC in Devices before playing.'); return; }
    if (wakePlay || pendingPlay) return;
    if ((checking && refreshPending) || (host.webrtcOnly && retryTimer)) {
      // A check is running: wait for its answer. This click is the gesture that lets the audio start.
      prepareStreamAudio();
      var notice = el('libraryWaiting'), title = picked().title;
      if (notice) notice.hidden = true;
      pendingPlay = { appId: appId, timer: setTimeout(function() {
        if (!pendingPlay || !notice) return;
        notice.textContent = 'Preparing ' + title + '… Checking connection. Back to cancel.';
        notice.hidden = false;
      }, 200) };
      return;
    }
    decidePlay(appId, false);
  }
  function decidePlay(appId, audioPrepared) {
    var mode = wakeMode();
    if (mode === 'ask') { askWakePlay(appId, audioPrepared); return; }
    if (mode === 'wake') { if (!audioPrepared) prepareStreamAudio(); startWakePlay(appId, true); return; }
    launch(appId, audioPrepared);
  }
  function releasePlayAudio() {
    if (typeof stopAudioScheduler === 'function') stopAudioScheduler(true);
  }
  // The check that Play was waiting for has an answer (or the library is leaving).
  function clearWaiting() {
    clearTimeout(pendingPlay.timer);
    pendingPlay = null;
    var notice = el('libraryWaiting');
    if (notice) notice.hidden = true;
  }
  function resumePendingPlay() {
    var pending = pendingPlay;
    if (!pending) return;
    clearWaiting();
    if (!active || isInGame || !apps.some(function(app) { return app.id === pending.appId; })) { releasePlayAudio(); return; }
    decidePlay(pending.appId, true);
  }
  function dropPendingPlay() {
    if (!pendingPlay) return;
    clearWaiting();
    releasePlayAudio();
  }
  // Wake and play. Only a finished check that found the PC off, with a MAC to wake, changes what
  // Play does; everything else starts the game exactly as before. This runs before a stream.
  function wakeMode() {
    if (typeof WakeAndPlay === 'undefined') return 'play';
    return WakeAndPlay.decide({ policy: WakeAndPlay.policy(localStorage), state: reachState,
      mac: normalizeWakeMac(host.wakeMacOverride || host.macAddress) });
  }
  // Where the focus returns when the wake dialog closes: the chosen game's card, or Play when the
  // card is not on screen.
  function wakeOpener(appId) {
    var card = el('game-container-' + appId);
    return card && card.parentNode === el('game-grid') ? 'game-container-' + appId : 'libraryPlay';
  }
  function askWakePlay(appId, audioPrepared) {
    if (isDialogOpen) return;
    var answered = false;
    function answer(kind) {
      if (answered) return;
      answered = true;
      var saved = WakeAndPlay.remembered(kind, el('wakePlayRemember').checked === true);
      if (saved) WakeAndPlay.setPolicy(localStorage, saved);
      if (kind === 'wake') {
        // This click is the user gesture that lets the audio start later.
        prepareStreamAudio(); startWakePlay(appId, false); return;
      }
      closeUtilityDialog('wakePlayDialog');
      if (kind === 'try') launch(appId,false);
      else if (audioPrepared) releasePlayAudio();
    }
    el('wakePlayTitle').textContent = 'The PC is off';
    el('wakePlayStatus').textContent = 'Turn the PC on and start the game?';
    el('wakePlayNote').textContent = 'It only works if the PC is set up to turn on over the network (Wake-on-LAN).';
    el('wakePlayStatus').hidden = false; el('wakePlayNote').hidden = false; el('wakePlaySteps').hidden = true;
    ['wakePlayWake','wakePlayTry'].forEach(function(name) { el(name).style.display = ''; });
    el('wakePlayRememberRow').style.display = '';
    el('wakePlayRemember').checked = false;
    el('wakePlayWake').onclick = function() { answer('wake'); };
    el('wakePlayTry').onclick = function() { answer('try'); };
    el('wakePlayCancel').onclick = function() { answer('cancel'); };
    openUtilityDialog('wakePlayDialog', ['wakePlayWake','wakePlayTry','wakePlayCancel','wakePlayRemember'], 'wakePlayCancel', wakeOpener(appId));
  }
  function endWakePlay(result, current) {
    if (wakePlay !== current) return;
    wakePlay = null;
    clearTimeout(current.tick);
    current.scope.cancel();
    closeUtilityDialog('wakePlayDialog');
    if (result === 'ready') {
      // The PC answered: show it as on before the game starts.
      reachState = 'online'; host.online = true;
      status('PC online'); updateSelection();
      launch(current.appId, true); return;
    }
    // Nothing starts: give the prepared audio back.
    if (typeof stopAudioScheduler === 'function') stopAudioScheduler(true);
    if (result === 'timeout') {
      // The wait is WakeAndPlay.LIMIT_MS (120 s), told here as 2 minutes.
      status('The PC did not respond in 2 minutes. Check that it is on the network by cable and that Wake-on-LAN is enabled.');
      snackbarLog('The PC did not respond in 2 minutes. Check that it is on the network by cable and that Wake-on-LAN is enabled.');
    } else if (result === 'send-failed') {
      snackbarLog('Could not send the wake signal. Check the saved MAC and the local network.');
    }
    updateSelection();
  }
  function startWakePlay(appId, openDialog) {
    var current = { appId: appId, scope: createMenuRequestScope(), handle: null, tick: 0 };
    wakePlay = current;
    el('wakePlayTitle').textContent = 'Waking the PC';
    // The steps of the wait: what is done, what is being waited for (with the clock) and what comes next.
    el('wakePlayStatus').hidden = true; el('wakePlayNote').hidden = true; el('wakePlaySteps').hidden = false;
    el('wakePlayStepSent').textContent = '… Sending the wake signal';
    el('wakePlayStepStart').textContent = '○ Start the game';
    // The seconds count one by one, from the real time, and the screen shows the longest wait.
    var started = Date.now(), longest = Math.round(WakeAndPlay.LIMIT_MS / 1000);
    function showElapsed() {
      el('wakePlayStepWait').textContent = '… Waiting for the PC to answer: ' +
        Math.max(0, Math.floor((Date.now() - started) / 1000)) + ' s of a maximum of ' + longest + ' s';
    }
    function tick() { showElapsed(); current.tick = setTimeout(tick, 1000); }
    showElapsed();
    current.tick = setTimeout(tick, 1000);
    ['wakePlayWake','wakePlayTry','wakePlayRememberRow'].forEach(function(name) { el(name).style.display = 'none'; });
    el('wakePlayCancel').onclick = function() { if (current.handle) current.handle.cancel(); };
    if (openDialog) {
      openUtilityDialog('wakePlayDialog', ['wakePlayCancel'], 'wakePlayCancel', wakeOpener(appId));
    } else {
      Views.UtilityDialog.controls = ['wakePlayCancel'];
    }
    focusElement('wakePlayCancel');
    current.handle = WakeAndPlay.wait({
      send: function() {
        return current.scope.request(function() { return host.sendWOL(); }, 8000).then(function(value) {
          if (wakePlay === current) el('wakePlayStepSent').textContent = '✔ Wake signal sent';
          return value;
        });
      },
      // The PC counts as ready once Sunshine answers and the saved pairing is accepted.
      probe: function() {
        var check = createMenuRequestScope();
        return check.request(function() { return host.connect(check); }, 8000).then(function() {
          check.cancel(); return hostReady();
        }, function() { check.cancel(); return false; });
      },
      setTimeout: function(fn, ms) { return setTimeout(fn, ms); },
      clearTimeout: function(id) { clearTimeout(id); },
      now: function() { return Date.now(); }
    });
    current.handle.promise.then(function(outcome) { endWakePlay(outcome.result, current); });
  }
  function abortWakePlay() {
    if (wakePlay && wakePlay.handle) wakePlay.handle.cancel();
  }
  function wake() {
    if (!active || isInGame || wakeScope) return;
    if (!normalizeWakeMac(host.wakeMacOverride || host.macAddress)) {
      WakeHost.open(host); return;
    }
    var current = createMenuRequestScope(), token = epoch;
    wakeScope = current; updateSelection();
    current.request(function() { return host.sendWOL(); },8000).then(function() {
      if (valid(token) && wakeScope === current) {
        status('Wake signal sent. Press Play when the PC is ready.');
        snackbarLog('Wake signal sent. This does not confirm the PC is awake.');
      }
    },function() {
      if (valid(token) && wakeScope === current) snackbarLog('Could not send the wake signal. Check the saved MAC and the local network.');
    }).then(function() {
      if (wakeScope !== current) return;
      current.cancel(); wakeScope = null;
      if (valid(token)) updateSelection();
    });
  }
  function folded(title) {
    return title.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().trim();
  }
  var searchTitles = new WeakMap();
  function searchTitle(app) {
    if (!searchTitles.has(app)) searchTitles.set(app, folded(app.title));
    return searchTitles.get(app);
  }
  function openPicker(name) {
    var search = name === 'librarySearch', alphabet = name === 'libraryAZ', manage = !search && !alphabet;
    var input = el('pickerInput'), results = el('pickerResults'), preview = el('pickerPreview');
    var hideButton = el('pickerHide'), r = record(), target = picked();
    var close = function() { closeUtilityDialog('libraryPicker'); };
    el('pickerClose').onclick = close;
    el('pickerTitle').textContent = search ? 'Search by title' : alphabet ? 'Go to letter' : 'Manage hidden titles';
    input.hidden = !search;
    input.value = '';
    hideButton.hidden = !manage || !target;
    preview.textContent = manage && target ? target.title : '';
    results.className = alphabet ? 'letters' : '';
    function visibility(app, hide) {
      if (hide) r.hidden.push(app.id);
      else r.hidden = r.hidden.filter(function(value) { return value !== app.id; });
      close();
      orderCache = null;
      if (!list().length) filter = 'all';
      render();
      r.focus = selected;
      save();
    }
    hideButton.onclick = function() { visibility(target, true); };
    results.textContent = '';
    var buttons = new Map();
    function populate() {
      var names = search ? ['pickerInput'] : hideButton.hidden ? [] : ['pickerHide'];
      var hidden = manage && new Set(r.hidden);
      var rows = manage ? apps.filter(function(app) { return hidden.has(app.id); }) : list();
      var matches = [];
      var restore = manage && typeof MenuI18n !== 'undefined' ? MenuI18n.text('Restore') : 'Restore';
      var seen = new Set(), query = folded(input.value);
      if (alphabet) rows = rows.slice().sort(function(a,b) { return searchTitle(a).localeCompare(searchTitle(b)); });
      rows.forEach(function(app) {
        var title = searchTitle(app), letter = /^[A-Z]/.test(title) ? title[0] : '#';
        if ((alphabet && seen.has(letter)) || (search && title.indexOf(query) < 0)) return;
        if (alphabet) seen.add(letter);
        matches.push(app);
        names.push('pickerItem' + app.id);
        if (buttons.has(app)) return;
        var button = document.createElement('button');
        button.id = 'pickerItem' + app.id;
        button.className = 'console-button';
        button.type = 'button';
        button.textContent = alphabet ? letter : manage ? restore + ' · ' + app.title : app.title;
        if (alphabet) button.onfocus = function() { preview.textContent = letter + ' · ' + app.title; };
        button.onclick = function() {
          if (manage) return visibility(app, false);
          close();
          if (!positions.has(app.id)) return;
          select(app.id);
          returnToCards();
        };
        buttons.set(app, button);
      });
      var wanted = new Set(matches);
      buttons.forEach(function(button,app) {
        if (!wanted.has(app)) { results.removeChild(button); buttons.delete(app); }
      });
      matches.forEach(function(app,i) {
        var button = buttons.get(app);
        if (results.children[i] !== button) results.insertBefore(button, results.children[i] || null);
      });
      el('pickerEmpty').hidden = !!results.children.length;
      names.push('pickerClose');
      Views.UtilityDialog.controls = names;
      return names;
    }
    input.oninput = populate;
    openUtilityDialog('libraryPicker', populate(), 'pickerClose', name);
  }
  function openProfile() {
    var app = picked();
    if (!active || !app || busy || isInGame || isDialogOpen || typeof openStreamProfileEditor !== 'function') return;
    openStreamProfileEditor('game', host, app, section || 'game-container-' + app.id);
  }
  function bind() {
    if (bound) return; bound = true;
    if (typeof document.addEventListener === 'function') {
      document.addEventListener('focusin', followFocus);
      document.addEventListener('scroll', scheduleCovers, true);
    }
    el('libraryPlay').onclick = function() { play(selected); };
    el('libraryWake').onclick = wake;
    el('libraryFavorite').onclick = favorite;
    el('libraryProfile').onclick = openProfile;
    ['librarySearch','libraryAZ','libraryVisibility'].forEach(function(name) {
      var button = el(name);
      if (button) button.onclick = function() { openPicker(name); };
    });
    el('libraryRefresh').onclick = function(){return refresh(false);};
    el('libraryPCsBtn').onclick = showHosts;
    el('libraryHomeBtn').onclick = function() { var pc = preferred(); if (pc) showApps(pc); };
    ['All','Favorites','Recent'].forEach(function(name) {
      el('library'+name).onclick = function() {
        if (busy) return;
        filter = name.toLowerCase(); render();
      };
    });
  }
  function decorate() {
    $('#main-header').children().show();
    el('console-panel').style.display = 'block';
    el('libraryPCsBtn').style.display = 'inline-flex';
    el('libraryHomeBtn').style.display = 'none';
    el('settingsBtn').style.display = '';
    el('goBackBtn').style.display = 'none';
    document.body.classList.add('console-library');
    el('header-title').textContent = 'Library';
    el('libraryHost').textContent = host.hostname || 'PC';
    el('libraryAll').textContent = 'All games';
    el('console-panel').setAttribute('aria-label', 'Game library');
    el('game-grid').setAttribute('aria-label', 'Games');
  }
  function checkRelease() {
    if (typeof ReleaseUpdate === 'undefined') return;
    ReleaseUpdate.check(function() {
      return active && !isInGame && !document.hidden && !isDialogOpen && !launchPending;
    });
  }
  function open(pc) {
    if (!pc || isDialogOpen || document.hidden) return Promise.resolve();
    rememberView();
    flushFocus();
    dropPendingPlay();
    cancel();
    if (active && host && host !== pc && host.external && host.close) host.close();
    stopPollingHosts(); stopSubnetScanner();
    clearTimeout(launchTimer); launchTimer = 0; launchPending = false;
    cancelHeroArt();
    byId.clear();
    summarySettings = null;
    host = pc; api = pc; active = true; busy = checking = false;
    prefs.preferred = String(pc.serverUid); filter = 'all';
    orderCache = null;
    var r = record(); apps = cleanApps(pc._memCachedApplist || r.apps);
    var view = Array.isArray(r.view) ? r.view : [];
    if (view[0] === 'favorites' || view[0] === 'recent') filter = view[0];
    if (apps.length && filter !== 'all' && !list().length) filter = 'all';
    section = '';
    selected = r.focus || id(pc.currentGame) || r.recent[0] || 0;
    save(); bind();
    if (padLabels === undefined) input(null);
    showAppsMode(); decorate();
    if (pc.external === true && typeof DualHostStore !== 'undefined' && typeof TransportRouter !== 'undefined') {
      TransportRouter.setHost(DualHostStore.get(pc.dualId) || { id: String(pc.serverUid), defaultTransport: 'webrtc', canSwitch: false }, 'webrtc');
    } else if (typeof DualHostStore !== 'undefined' && typeof TransportRouter !== 'undefined') {
      var dualCard = DualHostStore.upsertWasm({
        serverUid: pc.serverUid,
        hostname: pc.hostname,
        address: pc.address,
        httpPort: pc.httpPort,
        paired: pc.paired
      });
      TransportRouter.setHost(dualCard || { id: String(pc.serverUid), defaultTransport: 'wasm', canSwitch: false });
    }
    syncGridDisplay(); $('#wasmSpinner').hide();
    // refresh() owns the single initial render/cache pass and its cancellation.
    status('Checking PC...');
    var opening = refresh();
    restoreView(view);
    Navigation.start();
    checkRelease();
    return opening;
  }
  function ready(part) {
    if (part === 'runtime') runtimeReady = true; else hostsReady = true;
    if (!runtimeReady || !hostsReady || started || document.hidden) return;
    started = true; bind();
    var pc = preferred();
    if (pc) open(pc); // Merely opening Moonlight never wakes or launches a PC.
  }
  return {
    invalidateCovers: invalidateCovers,
    pause: pause, resume: resume,
    open: open, ready: ready, hide: hide, suspend: suspend, visible: function() { return active; },
    input: input, directionEnded: directionEnded, openProfile: openProfile,
    profileChanged: function() { summarySettings = null; if (active && !isInGame) updateSelection(); },
    move: move, pageStep: pageStep, select: select, selectedId: function() { return selected; },
    onThemeLayoutChange: onThemeLayoutChange, flushHeroArt: syncHeroArtNow,
    focusCards: focusCards, focusNav: focusNav, navMove: navMove,
    __testSeed: function(pc, list, initialId) { host = pc; apps = list; indexCards(Array.from(el('game-grid').children), apps); selected = initialId || (list[0] ? list[0].id : 0); active = true; preferredCol = null; updateSelection(); },
    acceptNav: function() { var names = controls(); if (names.length) el(names[Math.max(0,Math.min(navIndex,names.length-1))]).click(); },
    accept: function() { play(selected); }, favorite: favorite,
    showHomeButton: function() { if (preferred()) { bind(); el('libraryHomeBtn').style.display = 'inline-flex'; } },
    settings: function() { settingsReturn = active; hide(); },
    backAction: function() {
      if (pendingPlay) return dropPendingPlay();
      if (controlGroup(section) === 'footer') return returnToCards();
      exitAppDialog();
    },
    back: function() { if (!settingsReturn) return false; settingsReturn = false; var pc = preferred(); if (!pc) return false; Navigation.pop(); open(pc); return true; }
  };
})();
