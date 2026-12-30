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

  function validMap(map) {
    if (!Array.isArray(map) || map.length !== 17 || map[16] !== 16) return false;
    var seen = new Set();
    // Array.every skips holes. Each physical button must have its own entry.
    for (var i = 0; i < 17; i++) {
      if (!Object.prototype.hasOwnProperty.call(map, i)) return false;
      var target = map[i];
      if (!Number.isInteger(target) || target < 0 || target >= 17 || seen.has(target)) return false;
      if (isTrigger(i) !== isTrigger(target)) return false;
      seen.add(target);
    }
    return true;
  }

  // Inherited fields disappear when the layout is serialized for storage.
  function hasField(record, key) {
    return record !== null && typeof record === 'object' && !Array.isArray(record) &&
      Object.prototype.propertyIsEnumerable.call(record, key);
  }

  function validMapping(config) {
    if (!hasField(config, 'version') || config.version !== 2 || !hasField(config, 'profiles')) return false;
    for (var i = 0; i < families.length; i++) {
      if (!hasField(config.profiles, families[i])) return false;
      var profile = config.profiles[families[i]];
      if (!hasField(profile, 'map') || !validMap(profile.map)) return false;
    }
    return true;
  }

  function assignMapping(config, family, source, target) {
    if (!families.includes(family) || !validMapping(config) ||
        !Number.isInteger(source) || !Number.isInteger(target) ||
        source < 0 || source > 15 || target < 0 || target > 15 ||
        isTrigger(source) !== isTrigger(target)) return false;
    var map = config.profiles[family].map;
    var other = map.indexOf(target), previous = map[source];
    map[source] = target;
    map[other] = previous;
    return true;
  }

  function resetMapping(config, family) {
    if (!families.includes(family) || !validMapping(config)) return false;
    config.profiles[family].map = identity();
    return true;
  }

  return Object.freeze({families: families, detect: detect, identity: identity,
    validMap: validMap, validMapping: validMapping, assignMapping: assignMapping, resetMapping: resetMapping});
})();
if (typeof module !== 'undefined' && module.exports) module.exports = ControllerRules;
