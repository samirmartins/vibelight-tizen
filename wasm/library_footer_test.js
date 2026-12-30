'use strict';
const assert = require('assert');
const fs = require('fs');
const {fixture} = require('./fixtures/console-library.cjs');

async function verify(mode) {
  const f = fixture(5), lib = f.c.ConsoleLibrary;
  let focus, opened, view;
  f.c.VibeLightThemes = {layoutMode: () => mode};
  f.c.focusElement = name => { focus = name; };
  f.c.Navigation.change = v => { view = v; };
  f.c.openStreamProfileEditor = (scope, host, app) => { opened = [scope, host, app.id]; };
  await f.open();
  lib.select(5);
  lib.focusCards();
  lib.move(0, 1);
  if (mode === 'carousel' || mode === 'showcase-rail') {
    assert.equal(focus, 'libraryPlay');
    lib.navMove('down');
    if (mode === 'carousel') {
      assert.equal(focus, 'libraryAll');
      lib.navMove('down');
    }
  }
  assert.equal(focus, 'libraryProfile', mode);
  assert.equal(f.node('keyAction').textContent, 'Select');
  lib.acceptNav();
  assert.deepEqual(opened, ['game', f.host, 5]);
  lib.navMove('right');
  assert.equal(focus, 'libraryFavorite');
  lib.acceptNav();
  assert.equal(f.node('favoriteLabel').textContent, 'Unfavorite');
  assert.equal(lib.selectedId(), 5);
  lib.navMove('left');
  assert.equal(focus, 'libraryProfile');
  lib.backAction();
  assert.equal(view, f.c.Views.Apps);
  assert.equal(lib.selectedId(), 5);
  lib.focusNav(0, 'libraryFavorite');
  lib.navMove('up');
  assert.equal(f.node('keyAction').textContent, 'Play');
  f.c.openStreamProfileEditor = (scope, host, app, opener) => { opened = [app.id, opener]; };
  lib.openProfile();
  assert.deepEqual(opened, [5, 'game-container-5']);
  f.suspend();
}
(async () => {
  for (const mode of ['grid-classic','dashboard-tiles','carousel','showcase-rail']) await verify(mode);
  const html = fs.readFileSync('wasm/index.html','utf8');
  const footer = html.slice(html.indexOf('id="libraryHints"'), html.indexOf('id="game-grid"'));
  for (const id of ['libraryProfile','libraryFavorite']) {
    assert.equal(html.split('id="'+id+'"').length, 2);
    assert(footer.includes('id="'+id+'"'));
  }
  console.log('library_footer_test: four layouts, focus, activation and return PASS');
})().catch(error => {console.error(error);process.exitCode=1;});
