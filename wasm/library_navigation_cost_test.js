'use strict';
const assert = require('assert');
const {fixture} = require('./fixtures/console-library.cjs');
async function check(test) {
  const f = fixture(10);
  await f.open();
  await test(f, f.c.ConsoleLibrary);
}
check((f, lib) => {
  const play = f.node('libraryPlay');
  f.c.MenuI18n = {text: value => value === 'Play' ? 'Jogar' : value};
  play.textContent = 'Jogar';
  lib.select(2);
  assert.equal(play.textContent, 'Jogar');
});
check((f, lib) => {
  let reads = 0;
  f.c.currentStreamSettings = () => ({bitrate: ++reads});
  lib.select(2); lib.select(3);
  assert.equal(reads, 1);
  lib.profileChanged();
  assert.equal(reads, 2);
});
check((f, lib) => {
  let writes = 0;
  Object.defineProperty(f.node('libraryWake'), 'hidden', {set(){writes++;}});
  lib.select(2);
  assert.equal(writes, 0);
});
check((f, lib) => {
  let options;
  f.card(1).focus = value => {options = value;};
  lib.focusCards();
  assert(options && options.preventScroll);
});
(async () => {
  const f = fixture();
  let focus, reads = 0;
  f.c.document.addEventListener = (name, fn) => { if (name === 'focusin') focus = fn; };
  await f.open();
  Object.defineProperty(f.node('libraryRefresh'), 'hidden', {get(){reads++;return false;}});
  f.c.Navigation.isCurrent = view => view === f.c.Views.Apps;
  focus({target:f.card(1)});
  assert.equal(reads, 0);
})();
