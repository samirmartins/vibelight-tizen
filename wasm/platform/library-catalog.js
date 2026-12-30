// Each library owns its ordering cache. No DOM or navigation state is retained here.
var LibraryCatalog = (function() {
  var collator;
  var titleOptions = {numeric: true, sensitivity: 'base'};
  try { collator = new Intl.Collator(undefined, titleOptions); } catch (e) { /* Older TV engines. */ }
  function create() {
    var orderCache;
    return function(apps, r, filter, current, descending, changedIndex) {
      var reuse = orderCache && orderCache.apps === apps && orderCache.filter === filter &&
        orderCache.current === current && orderCache.descending === descending && orderCache.recent === r.recent;
      if (reuse && changedIndex === undefined) return orderCache.items;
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
        var removed = items.splice(changedIndex,1)[0];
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
    };
  }
  return {create:create};
})();
