// Pure rules for the menu and the isolated WebRTC bundle. The WASM publisher
// owns its numeric device types; controller-parity.test.mjs checks both paths.
var ControllerRules = (function() {
  'use strict';
  var families = Object.freeze(['xbox', 'playstation', 'nintendo']);

  function detect(value) {
    var id = String(value || '').toLowerCase();
    var vendor = id.match(/\bvendor\s*:\s*(?:0x)?([0-9a-f]{4})\b/) ||
      id.match(/^([0-9a-f]{4})[-:]([0-9a-f]{4})(?:[-:\s]|$)/) ||
      id.match(/\bvid_([0-9a-f]{4})(?:&|\b)/);
    if (vendor) {
      if (vendor[1] === '054c') return 'playstation';
      if (vendor[1] === '045e') return 'xbox';
      if (vendor[1] === '057e') return 'nintendo';
    }
    if (/playstation|dualsense|dualshock|sony/.test(id)) return 'playstation';
    if (/xbox|xinput|x-box|microsoft|360/.test(id)) return 'xbox';
    if (/nintendo|switch|joy-con|pro controller/.test(id)) return 'nintendo';
    return null;
  }

  function identity() {
    return Array.from({length: 17}, function(_, index) { return index; });
  }

  function isTrigger(index) {
    return index === 6 || index === 7;
  }

  function assign(map, source, target) {
    if (!Number.isInteger(source) || !Number.isInteger(target) ||
        source < 0 || source > 15 || target < 0 || target > 15 ||
        isTrigger(source) !== isTrigger(target)) return false;
    var other = map.indexOf(target), previous = map[source];
    map[source] = target;
    map[other] = previous;
    return true;
  }

  return Object.freeze({families: families, detect: detect, identity: identity,
    isTrigger: isTrigger, assign: assign});
})();
if (typeof module !== 'undefined' && module.exports) module.exports = ControllerRules;
