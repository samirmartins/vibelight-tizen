// Menu geometry only. The library owns focus and view transitions.
var LibraryGeometry = (function() {
  function nearest(items, current, direction) {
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
      if (rowDistance === null) return null;
      items.forEach(function(item) {
        if (Math.abs((item.cy - here.cy) * sign - rowDistance) <= tolerance && closer(item)) target = item;
      });
    }
    return target;
  }
  function reveal(card, grid, mode) {
    if (typeof card.scrollIntoView === 'function') {
      // Match the 8vh scroll margin and allow one CSS pixel of viewport rounding.
      if (card.getBoundingClientRect && grid.getBoundingClientRect && window.innerHeight) {
        var box = card.getBoundingClientRect(), frame = grid.getBoundingClientRect();
        var header = mode === 'grid-classic' && document.getElementById('main-header');
        var top = header && header.getBoundingClientRect ? header.getBoundingClientRect().bottom : 0;
        if (box.width && box.height && box.left >= Math.max(0, frame.left) - 1 &&
            box.right <= Math.min(window.innerWidth, frame.right) + 1 && box.top >= Math.max(top, frame.top) - 1 &&
            box.bottom <= Math.min(window.innerHeight * 0.92, frame.bottom) + 1) return;
      }
      if (mode === 'carousel' || mode === 'showcase-rail') {
        if (!(typeof grid.clientWidth === 'number' && grid.clientWidth > 0 && typeof grid.scrollWidth === 'number' && grid.scrollWidth <= grid.clientWidth)) {
          card.scrollIntoView({ inline: 'nearest', block: 'nearest', behavior: 'auto' });
        }
      } else {
        card.scrollIntoView({ block: 'nearest', behavior: 'auto' });
      }
    }
  }
  return {nearest: nearest, reveal: reveal};
})();
