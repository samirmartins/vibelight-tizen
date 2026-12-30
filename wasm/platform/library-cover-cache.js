function createLibraryCoverCache() {
  // Menu cover reuse: bounded compressed bytes/URLs, never detached image nodes.
  var coverBytes = 0;
  var coverCache = new Map();
  var maxCoverEntries = 64, maxCoverBytes = 4 * 1024 * 1024;
  function forgetCover(appId) {
    var cached = coverCache.get(appId);
    if (cached) { coverBytes -= cached.bytes; coverCache.delete(appId); }
  }
  function clear() {
    coverCache.clear();
    coverBytes = 0;
  }
  function prepare(apps) {
    // A removed/renamed app must not resurrect an old cover on a later visit.
    var titles = new Map();
    apps.forEach(function(app) { titles.set(app.id, app.title); });
    coverCache.forEach(function(cached, appId) {
      if (titles.get(appId) !== cached.title) forgetCover(appId);
    });
  }
  function cachedCover(app, forCard) {
    var cached = coverCache.get(app.id);
    if (!cached || cached.title !== app.title) return null;
    coverCache.delete(app.id); coverCache.set(app.id, cached);
    if (cached.data) {
      // Only card owners can release these URLs. Other callers need a standalone string.
      if (forCard && typeof Blob === 'function' && typeof Image === 'function' &&
          typeof URL !== 'undefined' && URL && URL.createObjectURL && URL.revokeObjectURL) {
        try { return {url: URL.createObjectURL(new Blob([cached.data], {type:'image/png'}))}; }
        catch (e) { /* Fall back to an inline PNG on older engines. */ }
      }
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
  return {clear: clear, prepare: prepare, get: cachedCover, remember: rememberCover};
}
