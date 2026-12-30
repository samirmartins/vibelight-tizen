// Search, letter jumps and hidden titles share a dialog. Only the current
// dialog owns its buttons. Normalized titles follow the lifetime of each app.
function createLibraryPicker(ui) {
  var el = ui.el, record = ui.record, picked = ui.picked, list = ui.list;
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
      ui.visibilityChanged(r);
    }
    hideButton.onclick = function() { visibility(target, true); };
    results.textContent = '';
    var buttons = new Map(), pickerControls;
    function populate() {
      var names = search ? ['pickerInput'] : hideButton.hidden ? [] : ['pickerHide'];
      var hidden = manage && new Set(r.hidden);
      var rows = manage ? ui.apps.filter(function(app) { return hidden.has(app.id); }) : list();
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
          if (!ui.positions.has(app.id)) return;
          ui.select(app.id);
          ui.returnToCards();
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
  return openPicker;
}
