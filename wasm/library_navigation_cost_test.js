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
(async () => {
  const f = fixture(10), lib = f.c.ConsoleLibrary;
  f.c.innerHeight = f.c.innerWidth = 100;
  let first = 1;
  const rect = top => ({left:0,right:100,width:100,height:100,top,bottom:top+100});
  f.node('game-grid').getBoundingClientRect = () => rect(0);
  const create = f.c.document.createElement;
  f.c.document.createElement = tag => {
    const card = create(tag);
    card.getBoundingClientRect = () => rect((card.dataset.appId-first)*100);
    return card;
  };
  await f.open();
  f.calls.length = 0;
  first = 6;
  lib.select(6,true);
  const fire = ms => {
    const entry = [...f.timers].find(([,t])=>t.ms===ms);
    assert(entry); f.timers.delete(entry[0]); entry[1].fn();
  };
  fire(50); await f.flush();
  assert(f.calls.some(call => call.appId === 6));
  assert(!f.calls.some(call => call.appId === 7));
  fire(160); await f.flush();
  assert(f.calls.some(call => call.appId === 7));
})();
check((f,lib) => {
  let writes = 0;
  for (const name of ['libraryTitle','libraryFavorite']) {
    const node = f.node(name);
    node.getAttribute = key => String(node[key]);
    const set = node.setAttribute.bind(node);
    node.setAttribute = (key,value) => {writes++;set(key,value);};
  }
  lib.select(2);
  assert.equal(writes,0);
  lib.favorite();
  assert.equal(writes,1);
});
