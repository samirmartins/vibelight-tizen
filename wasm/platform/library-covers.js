// One cover queue per library. Request callbacks belong to the PC and menu
// session that started them, even when two PCs share the same game IDs.
function createLibraryCovers(view) {
  var el = view.el, valid = view.valid, positions = view.positions, byId = view.byId;
  var coverHost = null, coverCache = createLibraryCoverCache();
  function invalidateCovers(pc) {
    if (coverHost !== pc) return;
    stopCoverRun();
    coverCache.clear();
    coverHost = null;
  }
  function prepareCovers(host, apps) {
    var reuseCards = coverHost === host;
    if (!reuseCards) {
      dropThumbs();
      coverCache.clear();
      coverHost = host;
    }
    coverCache.prepare(apps);
    return reuseCards;
  }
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
    if (entry && entry.owned) {
      try { URL.revokeObjectURL(entry.full); } catch (e) {}
    }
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
  function showCover(card, image, app, sourceUrl) {
    var owned = typeof sourceUrl === 'object' && sourceUrl !== null;
    var url = owned ? sourceUrl.url : sourceUrl;
    card._mlFullCover = url;
    var entry = thumbs.get(app.id);
    if (entry && entry.full === url) { if (entry.done) image.src = entry.url || url; return; }
    // A replacement must never leave an image pointing at a revoked URL.
    if (entry && entry.url && image.src === entry.url) image.src = url;
    dropThumb(app.id);
    if (typeof Image !== 'function' || typeof URL === 'undefined' || !URL || typeof URL.createObjectURL !== 'function') {
      image.src = url; return;
    }
    entry = {full: url, owned: owned, url: null, bytes: 0, done: false}; thumbs.set(app.id, entry);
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
  function resetCard(card, image, appId) {
    dropThumb(appId);
    card._mlFullCover = null;
    card._mlCoverTitle = null;
    image.src = placeholderCover;
  }
  function start(token, forceCovers, cacheOnly) {
    // Two covers at a time, in viewport order. Subsequent scrolling reuses the same menu scope.
    stopCoverRun(true);
    coverRun = {scope: createMenuRequestScope(), host: coverHost, token: token, cacheOnly: cacheOnly === true,
      force: forceCovers === true, attempted: new Map(), inFlight: new Set(), pending: 0, queue: [], waiters: []};
    return planCovers(true);
  }
  function stopCoverRun(keepDecodes) {
    nextCover = 0;
    clearTimeout(prefetchTimer); prefetchTimer = 0;
    clearTimeout(coverTimer); coverTimer = 0;
    if (coverRun) coverRun.scope.cancel();
    coverRun = null; coverWanted = null;
    // Do not allow late decodes to restore artwork after a refresh, a host change or gameplay.
    if (!keepDecodes) thumbs.forEach(function(entry, key) { if (!entry.done) dropThumb(key, true); });
  }
  function coverPriorities(cards) {
    var selected = view.selected, wanted = new Map(), grid = el('game-grid');
    var geometry = typeof window !== 'undefined' && window.innerWidth > 0 && window.innerHeight > 0 &&
      typeof grid.getBoundingClientRect === 'function';
    var frame = geometry && grid.getBoundingClientRect();
    var left = frame ? Math.max(0, frame.left) : 0, right = frame ? Math.min(window.innerWidth, frame.right) : 0;
    var top = frame ? Math.max(0, frame.top) : 0, bottom = frame ? Math.min(window.innerHeight, frame.bottom) : 0;
    // All four layouts advance monotonically along the scrolling axis.
    var rail = view.isHorizontalLayout(), low = 0, high = cards.length;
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
    var wanted = coverPriorities(view.cards);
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
        var url = coverCache.get(app, true);
        if (url) {
          showCover(card, card.querySelector('img'), app, url);
          card._mlCoverTitle = app.title;
          if (app.id === view.selected) view.onCachedSelection(waitForBatch);
        }
      }
      if (run.force || card._mlCoverTitle !== app.title) run.queue.push(app);
    });
    view.onPlanned();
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
    run.host.getBoxArt(app.id, run.scope, run.cacheOnly || !view.hostReady(), run.force).then(function(url) {
      if (valid(run.token) && run.scope.active && card && card.isConnected && coverWanted && coverWanted.has(app.id)) {
        coverCache.remember(app, url);
        showCover(card, card.querySelector('img'), app, url);
        card._mlCoverTitle = app.title;
        if (app.id === view.selected) view.onLoadedSelection();
      }
    }, function() {}).then(function() {
      run.inFlight.delete(app.id); run.pending--; pumpCovers(run);
    });
  }
  function scheduleCovers() {
    if (!coverRun || !valid(coverRun.token) || coverTimer ||
        typeof window === 'undefined' || !(window.innerHeight > 0) || typeof el('game-grid').getBoundingClientRect !== 'function') return;
    coverTimer = setTimeout(function() {
      coverTimer = 0; planCovers();
    }, COVER_SCROLL_MS);
  }
  function selectionChanged(deferArt, selectedCard) {
    nextCover = 0;
    if (deferArt && coverRun && typeof el('game-grid').getBoundingClientRect === 'function') {
      clearTimeout(prefetchTimer);
      prefetchTimer = setTimeout(function() { prefetchTimer = 0; nextCover = 0; planCovers(); }, COVER_REST_MS);
    }
    // A loaded card needs no cover work on focus alone. Scrolling triggers its own coalesced update.
    if (!selectedCard || !selectedCard._mlCoverTitle) scheduleCovers();
  }
  function predict(neighbor) {
    nextCover = neighbor ? Number(neighbor.dataset.appId) : 0;
    if (neighbor && !neighbor._mlCoverTitle) scheduleCovers();
  }
  return {
    prepare: prepareCovers, resetCard: resetCard, cached: coverCache.get,
    start: start, stop: stopCoverRun, invalidate: invalidateCovers, release: dropThumbs,
    schedule: scheduleCovers, selectionChanged: selectionChanged, predict: predict,
    drop: dropThumb, replan: function() { if (coverRun) planCovers(false); }
  };
}
