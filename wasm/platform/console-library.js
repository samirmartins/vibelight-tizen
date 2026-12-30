// Menu-only console launcher. No polling, animation or per-frame work on load.
var ConsoleLibrary = (function() {
  var key = 'moonlight.console.v1';
  var prefs = { preferred: '', hosts: {} };
  var host = null, apps = [], selected = 0, filter = 'all';
  var active = false, settingsReturn = false;
  var runtimeReady = false, hostsReady = false, started = false, bound = false;
  var currentRecord = null;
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
  var focus = createLibraryFocus({
    el: el, positions: positions, select: select, actionHint: actionHint,
    get active() { return active; },
    get selected() { return selected; },
    get filter() { return filter; },
    get cards() { return cardsInOrder; },
    predict: function(card) { covers.predict(card); }
  });
  var session = createLibrarySession({
    el: el, id: id, select: select, picked: picked,
    get active() { return active; },
    get host() { return host; },
    get apps() { return apps; },
    render: render, updateSelection: updateSelection,
    storeCatalog: storeCatalog, recordLaunch: recordLaunch,
    stopCovers: function() { covers.stop(); }
  });
  var covers = createLibraryCovers({
    el: el, valid: session.valid, hostReady: session.hostReady, positions: positions, byId: byId,
    get cards() { return cardsInOrder; },
    get selected() { return selected; },
    isHorizontalLayout: focus.isHorizontalLayout,
    onCachedSelection: function(immediate) {
      if (!heroArtShown()) return;
      if (immediate) syncHeroArtNow(); else scheduleHeroArt();
    },
    onPlanned: function() {
      if (picked() && heroArtShown() && !lastHeroArtSrc) scheduleHeroArt();
    },
    onLoadedSelection: scheduleHeroArt
  });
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
  function scrollNode() {
    return focus.layoutMode() === 'grid-classic' && document.scrollingElement || el('game-grid');
  }
  function rememberView() {
    if (!active || !host) return;
    var scroller = scrollNode(), r = record();
    var state = [filter, focus.section, scroller.scrollLeft || 0, scroller.scrollTop || 0];
    if (selected) r.focus = selected;
    if (JSON.stringify(state) !== JSON.stringify(r.view || ['all','',0,0])) {
      r.view = state;
      save();
    }
  }
  function restoreView(view) {
    if (isDialogOpen) {
      if (document.activeElement === document.body && el('libraryPicker').open && focus.viewIs(Views.UtilityDialog))
        Views.UtilityDialog.switch();
    } else {
      focus.restore(view[1]);
    }
    if (view[0] === filter && positions.has(selected)) {
      scrollNode().scrollLeft = Number(view[2]) || 0;
      scrollNode().scrollTop = Number(view[3]) || 0;
      covers.schedule();
    }
  }
  function hide(preserveLaunch) {
    rememberView();
    flushFocus();
    session.leave(!preserveLaunch);
    if (active && !preserveLaunch && host && host.external && host.close) host.close();
    active = false;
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
    lastHeroArtSrc = '';
    var art = el('libraryHeroArt');
    if (art) {
      art.hidden = true;
      if (art.removeAttribute) art.removeAttribute('src');
      else art.src = '';
    }
    covers.release(); // no cover thumbnail is kept during gameplay
    selectedCard = null;
  }
  function pause() {
    rememberView();
    flushFocus();
    session.leave();
    if (active && !isInGame && host && host.external && host.close) host.close();
    cancelHeroArt();
  }
  function resume() {
    if (document.hidden) return;
    if (active) {
      session.refresh();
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
  var lastHeroArtSrc = '';
  var heroArtTimer = 0, heroArtToken = 0;
  // Longer than the 90 ms repeat. A held first step also waits for release.
  var HERO_ART_REST_MS = 120, waitingForRelease = false;
  function cancelHeroArt() { clearTimeout(heroArtTimer); heroArtTimer = 0; waitingForRelease = false; heroArtToken++; }
  if (typeof window !== 'undefined' && window && typeof window.addEventListener === 'function') {
    window.addEventListener('resize', function() { focus.resize(); covers.schedule(); });
  }
  function syncGridDisplay(explicitMode) {
    var mode = focus.layoutMode(explicitMode);
    if (!padLabels) setTextIfChanged(el('keyFilter'), mode === 'carousel' ? '↓' : '↑');
    var horiz = focus.isHorizontalLayout(mode);
    var grid = el('game-grid');
    if (grid && grid.style) grid.style.display = horiz ? 'flex' : 'grid';
    var panel = el('console-panel');
    if (panel && panel.style) panel.style.display = mode === 'grid-classic' ? 'block' : 'contents';
  }
  function onThemeLayoutChange(explicitMode) {
    if (!active || isInGame) return;
    focus.resetLayout();
    syncGridDisplay(explicitMode);
    updateSelection();
    covers.schedule();
    var card = el('game-container-' + selected);
    if (card && card.parentNode === el('game-grid') && typeof card.scrollIntoView === 'function') {
      card.scrollIntoView(focus.isHorizontalLayout(explicitMode)
        ? { inline: 'nearest', block: 'nearest', behavior: 'auto' }
        : { block: 'nearest', behavior: 'auto' });
    }
  }
  function picked() { return byId.get(selected) || apps.find(function(app) { return app.id === selected; }); }
  function heroArtShown() {
    var modeNow = focus.layoutMode();
    return modeNow === 'showcase-rail' || modeNow === 'dashboard-tiles';
  }
  function heroArtSource() {
    var app = picked();
    var card = el('game-container-' + selected);
    if (card && card.parentNode !== el('game-grid')) card = null;
    var coverImg = card && typeof card.querySelector === 'function' ? card.querySelector('img') : null;
    return (card && card._mlFullCover) || (coverImg && (coverImg.getAttribute && coverImg.getAttribute('src') || coverImg.src)) ||
      (app ? covers.cached(app) : '') || '';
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
    setTextIfChanged(el('keyFilter'), labels ? labels.lb : focus.layoutMode() === 'carousel' ? '↓' : '↑');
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
    setTextIfChanged(el('keyAction'), focus.section || !selected ? 'Select' : play.textContent);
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
    if (app && !host.online && session.wakeMode() !== 'play') label = 'Wake and play';
    setTextIfChanged(playEl, label);
    actionHint();
    profileSummary(app);
    // Availability is advisory. Play never wakes a PC or waits for a probe.
    var playDisabled = !app;
    if (playEl.disabled !== playDisabled) playEl.disabled = playDisabled;
    var favEl = el('libraryFavorite');
    var favDisabled = !app;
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
    if (wakeEl.disabled !== session.waking) wakeEl.disabled = session.waking;
    if (el('libraryRefresh').disabled) el('libraryRefresh').disabled = false;
    var quitDisplay = host.online && Number(host.currentGame) > 0 ? '' : 'none';
    if (el('quitRunningAppBtn').style.display !== quitDisplay) el('quitRunningAppBtn').style.display = quitDisplay;
    focus.syncControl(focusedControl, wakeEl);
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
    selected = id(appId); record().focus = selected; queueFocus(); updateSelection(!!deferArt, true);
    covers.selectionChanged(deferArt, selectedCard);
  }
  var catalog = LibraryCatalog.create();
  function list(changedFavorite) {
    return catalog(apps, record(), filter, Number(host.currentGame) || 0,
      el('sortAppsListSwitch').checked, positions.get(changedFavorite));
  }
  function render(forceCovers, cacheOnly) {
    if (!active || isInGame) return;
    var r = record(), items = list(), grid = el('game-grid'), token = session.epoch, fragment = document.createDocumentFragment();
    var reuseCards = covers.prepare(host, apps);
    var previous = new Map(), cards = [], favorites = new Set(r.favorites);
    if (reuseCards) {
      Array.from(grid.children).forEach(function(card) { previous.set(Number(card.dataset.appId), card); });
    }
    if (!items.some(function(app) { return app.id === selected; })) selected = items.length ? items[0].id : 0;
    items.forEach(function(app) {
      var card = previous.get(app.id), image, label, badge;
      var badgeText = host.online && Number(host.currentGame) === app.id ? 'Resume' : favorites.has(app.id) ? '★' : '';
      if (card && card._mlLabel === app.title && card._mlBadge === badgeText) {
        cards.push(card);
        return;
      }
      if (!card) {
        card = document.createElement('button');
        card.type = 'button'; card.id = 'game-container-' + app.id;
        card.tabIndex = -1;
        card.className = 'game-container console-card'; card.dataset.appId = app.id;
        image = document.createElement('img'); image.alt = '';
        label = document.createElement('span'); label.className = 'console-card-title';
        badge = document.createElement('span'); badge.className = 'console-card-badge';
        card.appendChild(image); card.appendChild(label); card.appendChild(badge);
        card.onclick = function() { select(app.id); session.play(app.id); };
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
      card._mlBadge = badgeText;
      if (badge.textContent !== badgeText) badge.textContent = badgeText;
      if (!previous.has(app.id) || (card._mlCoverTitle && card._mlCoverTitle !== app.title)) {
        covers.resetCard(card, image, app.id);
      }
      cards.push(card);
    });
    // Status-only refreshes retain the exact cards/images and their decoding.
    var unchanged = grid.children.length === cards.length && cards.every(function(card, index) { return grid.children[index] === card; });
    if (!unchanged && previous.size && grid.insertBefore) {
      var keep = new Set(cards), focused = document.activeElement;
      var lostCard = focused && focused === selectedCard && !keep.has(focused);
      previous.forEach(function(card) { if (!keep.has(card)) grid.removeChild(card); });
      cards.forEach(function(card,i) {
        if (grid.children[i] !== card) grid.insertBefore(card,grid.children[i] || null);
      });
      if (keep.has(focused) && document.activeElement !== focused) focused.focus({preventScroll:true});
    } else if (!unchanged) {
      cards.forEach(function(card) { fragment.appendChild(card); });
      grid.textContent = ''; grid.appendChild(fragment);
    }
    indexCards(cards, items);
    el('libraryEmpty').hidden = items.length !== 0;
    el('libraryEmpty').textContent = apps.length ? 'No games in this section. Choose All games.' : 'Start the PC and Sunshine, then use Refresh PC and library.';
    ['All','Favorites','Recent'].forEach(function(name) {
      el('library'+name).setAttribute('aria-pressed', filter === name.toLowerCase());
    });
    updateSelection();
    if (lostCard && focus.viewIs(Views.Apps) && !isDialogOpen) focus.focusCards();
    return covers.start(token, forceCovers, cacheOnly);
  }
  function storeCatalog(value) {
    var fresh = cleanApps(value);
    var changed = apps.length !== fresh.length || fresh.some(function(app,i) {
      return apps[i].id !== app.id || apps[i].title !== app.title;
    });
    if (changed) apps = fresh;
    record().apps = apps; host._memCachedApplist = apps;
    save();
    return changed;
  }
  function favorite() {
    if (!active || !picked() || isInGame) return;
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
      covers.drop(Number(card.dataset.appId));
    } else {
      if (Number(host.currentGame) !== selected || !host.online) {
        card._mlBadge = at === -1 ? '★' : '';
        card.querySelector('.console-card-badge').textContent = card._mlBadge;
      }
      if (index !== target) grid.insertBefore(card, cardsInOrder[target > index ? target + 1 : target] || null);
    }
    indexCards(cards, items);
    save(); updateSelection();
    if (focused) focus.focusCards();
    covers.replan();
  }
  function recordLaunch(appId) {
    var r = record();
    if (r.focus !== appId) { r.focus = appId; saveFocus(); }
    r.recent = [appId].concat(r.recent.filter(function(old) { return old !== appId; })).slice(0,20);
    save();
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
    function close() {
      closeUtilityDialog('libraryPicker');
      input.oninput = hideButton.onclick = el('pickerClose').onclick = null;
      input.value = preview.textContent = results.textContent = '';
      buttons.clear();
      if (Views.UtilityDialog.controls === pickerControls) Views.UtilityDialog.controls = [];
    }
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
      catalog = LibraryCatalog.create();
      if (!list().length) filter = 'all';
      render();
      r.focus = selected;
      save();
    }
    hideButton.onclick = function() { visibility(target, true); };
    results.textContent = '';
    var buttons = new Map(), pickerControls;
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
          focus.returnToCards();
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
      Views.UtilityDialog.controls = pickerControls = names;
      return names;
    }
    input.oninput = populate;
    openUtilityDialog('libraryPicker', populate(), 'pickerClose', name);
  }
  function openProfile() {
    var app = picked();
    if (!active || !app || isInGame || isDialogOpen || typeof openStreamProfileEditor !== 'function') return;
    openStreamProfileEditor('game', host, app, focus.section || 'game-container-' + app.id);
  }
  function bind() {
    if (bound) return; bound = true;
    if (typeof document.addEventListener === 'function') {
      document.addEventListener('focusin', focus.followFocus);
      document.addEventListener('scroll', covers.schedule, true);
    }
    el('libraryPlay').onclick = function() { session.play(selected); };
    el('libraryWake').onclick = session.wake;
    el('libraryFavorite').onclick = favorite;
    el('libraryProfile').onclick = openProfile;
    ['librarySearch','libraryAZ','libraryVisibility'].forEach(function(name) {
      var button = el(name);
      if (button) button.onclick = function() { openPicker(name); };
    });
    el('libraryRefresh').onclick = function(){return session.refresh(false);};
    el('libraryPCsBtn').onclick = showHosts;
    el('libraryHomeBtn').onclick = function() { var pc = preferred(); if (pc) showApps(pc); };
    ['All','Favorites','Recent'].forEach(function(name) {
      el('library'+name).onclick = function() {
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
      return active && !isInGame && !document.hidden && !isDialogOpen && !session.launching;
    });
  }
  function open(pc) {
    if (!pc || isDialogOpen || document.hidden) return Promise.resolve();
    rememberView();
    flushFocus();
    session.leave();
    if (active && host && host !== pc && host.external && host.close) host.close();
    stopPollingHosts(); stopSubnetScanner();
    cancelHeroArt();
    byId.clear();
    summarySettings = null;
    host = pc; api = pc; active = true;
    prefs.preferred = String(pc.serverUid); filter = 'all';
    catalog = LibraryCatalog.create();
    var r = record(); apps = cleanApps(pc._memCachedApplist || r.apps);
    var view = Array.isArray(r.view) ? r.view : [];
    if (view[0] === 'favorites' || view[0] === 'recent') filter = view[0];
    if (apps.length && filter !== 'all' && !list().length) filter = 'all';
    focus.clearSection();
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
    // session.refresh() owns the single initial render/cache pass and its cancellation.
    var opening = session.refresh();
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
    invalidateCovers: covers.invalidate,
    pause: pause, resume: resume,
    open: open, ready: ready, hide: hide, suspend: suspend, visible: function() { return active; },
    input: input, directionEnded: directionEnded, openProfile: openProfile,
    profileChanged: function() { summarySettings = null; if (active && !isInGame) updateSelection(); },
    move: focus.move, pageStep: focus.pageStep, select: select, selectedId: function() { return selected; },
    onThemeLayoutChange: onThemeLayoutChange, flushHeroArt: syncHeroArtNow,
    focusCards: focus.focusCards, focusNav: focus.focusNav, navMove: focus.navMove,
    __testSeed: function(pc, list, initialId) { host = pc; apps = list; indexCards(Array.from(el('game-grid').children), apps); selected = initialId || (list[0] ? list[0].id : 0); active = true; focus.resetLayout(); updateSelection(); },
    acceptNav: focus.acceptNav,
    accept: function() { session.play(selected); }, favorite: favorite,
    showHomeButton: function() { if (preferred()) { bind(); el('libraryHomeBtn').style.display = 'inline-flex'; } },
    settings: function() { settingsReturn = active; hide(); },
    backAction: function() {
      if (session.cancelWaiting()) return;
      if (focus.inFooter()) return focus.returnToCards();
      exitAppDialog();
    },
    back: function() { if (!settingsReturn) return false; settingsReturn = false; var pc = preferred(); if (!pc) return false; Navigation.pop(); open(pc); return true; }
  };
})();
