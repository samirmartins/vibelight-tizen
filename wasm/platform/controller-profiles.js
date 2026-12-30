// One storage operation commits all controller families, including their analog settings.
var ControllerProfiles = (function(mapping, tuning) {
  var key = 'moonlight.controller-profiles.v1';
  var readable = true;
  function read(name) {
    var value;
    try { value = localStorage.getItem(name); }
    catch (e) { readable = false; return null; }
    try { return JSON.parse(value); } catch (e) { return null; }
  }
  function legacy(name, engine) {
    var value = read(name + '.v2');
    if (engine.valid(value)) return engine.copy(value);
    return engine.migrate(read(name + '.v1')) || engine.defaults();
  }
  function load() {
    var record = read(key);
    if (record && record.version === 1 && mapping.valid(record.mapping) && tuning.valid(record.tuning)) {
      return record;
    }
    // Keep both pre-upgrade keys intact for older clients. Never mix halves of a damaged record.
    return {version: 1, mapping: legacy('moonlight.controller-mapping', mapping),
      tuning: legacy('moonlight.controller-tuning', tuning)};
  }
  var saved = load();
  function save(layout, response) {
    if (!readable || (typeof isInGame !== 'undefined' && isInGame) ||
        !mapping.valid(layout) || !tuning.valid(response)) return false;
    var next = {version: 1, mapping: mapping.copy(layout), tuning: tuning.copy(response)};
    try { localStorage.setItem(key, JSON.stringify(next)); } catch (e) { return false; }
    saved = next;
    return true;
  }
  return {
    save: save,
    getMapping: function() { return mapping.copy(saved.mapping); },
    getTuning: function() { return tuning.copy(saved.tuning); }
  };
})(ControllerMapping, ControllerTuning);
