'use strict';
const assert = require('assert');
const {fixture} = require('./fixtures/console-library.cjs');
const checks = [];
async function check(test) {
  const f = fixture(10);
  await f.open();
  await test(f, f.c.ConsoleLibrary);
}
checks.push(check((f, lib) => {
  const play = f.node('libraryPlay');
  f.c.MenuI18n = {text: value => value === 'Play' ? 'Jogar' : value};
  play.textContent = 'Jogar';
  lib.select(2);
  assert.equal(play.textContent, 'Jogar');
}));
checks.push(check((f, lib) => {
  let reads = 0;
  f.c.currentStreamSettings = () => ({bitrate: ++reads});
  lib.select(2); lib.select(3);
  assert.equal(reads, 1);
  lib.profileChanged();
  assert.equal(reads, 2);
}));
checks.push(check((f, lib) => {
  let writes = 0;
  Object.defineProperty(f.node('libraryWake'), 'hidden', {set(){writes++;}});
  lib.select(2);
  assert.equal(writes, 0);
}));
checks.push(check((f, lib) => {
  let options;
  f.card(1).focus = value => {options = value;};
  lib.focusCards();
  assert(options && options.preventScroll);
}));
checks.push((async () => {
  const f = fixture();
  let focus, reads = 0;
  f.c.document.addEventListener = (name, fn) => { if (name === 'focusin') focus = fn; };
  await f.open();
  Object.defineProperty(f.node('libraryRefresh'), 'hidden', {get(){reads++;return false;}});
  f.c.Navigation.isCurrent = view => view === f.c.Views.Apps;
  focus({target:f.card(1)});
  assert.equal(reads, 0);
})());
checks.push((async () => {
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
  f.c.VibeLightThemes = {layoutMode: () => 'carousel'};
  f.calls.length = 0;
  first = 7;
  lib.move(1,0);
  lib.move(1,0);
  first = 8;
  fire(50); await f.flush();
  assert(f.calls.some(call => call.appId === 9),'load one title ahead during a held direction');
})());
checks.push(check((f,lib) => {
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
}));

checks.push((async () => {
  const f = fixture(120);
  await f.open();
  let labels = 0;
  const card = f.card(1), set = card.setAttribute.bind(card);
  card.setAttribute = (key,value) => {if(key === 'aria-label') labels++; set(key,value);};
  f.node('libraryRefresh').click(); await f.flush();
  assert.equal(labels,0,'unchanged refresh must not rewrite labels');
  f.apps[0].title = 'Changed';
  f.node('libraryRefresh').click(); await f.flush();
  assert.equal(card['aria-label'],'Changed');
  assert.equal(labels,1);
  f.c.ConsoleLibrary.select(60); f.c.ConsoleLibrary.favorite();
  assert.equal(f.node('game-grid').children[0],f.card(60));
  f.c.ConsoleLibrary.favorite();
  assert.equal(f.node('game-grid').children[59],f.card(60));
})());

checks.push((async () => {
  for (const layout of ['grid-classic', 'dashboard-tiles', 'carousel', 'showcase-rail']) {
    const f = fixture(120), lib = f.c.ConsoleLibrary;
    f.c.VibeLightThemes = {layoutMode: () => layout};
    await f.open();
    const horizontal = layout === 'carousel' || layout === 'showcase-rail';
    const initialCalls = f.calls.length;
    f.writes.length = f.mutations.classes = f.mutations.tabs = 0;
    for (let i = 0; i < 500; i++) {
      const direction = i % 100 < 50 ? 1 : -1;
      const previous = lib.selectedId();
      if (horizontal) lib.move(direction, 0);
      else lib.move(0, direction);
      assert.equal(lib.selectedId(), previous + direction * (horizontal ? 1 : 2), layout);
    }
    assert.deepStrictEqual(f.mutations, {classes:1000, tabs:1000}, layout);
    assert.equal(f.calls.length, initialCalls, layout);
    assert.equal(f.writes.length, 0, layout);
    const saves = [...f.timers.values()].filter(t => t.ms === 200);
    assert.equal(saves.length, 1, layout);
    saves[0].fn();
    assert.deepStrictEqual(f.writes.map(w => w.key), ['moonlight.console.v1.focus'], layout);
  }
})());

Promise.all(checks).then(() => {
  console.log('library_navigation_cost_test: selection, settings reads and targeted updates PASS');
}).catch(error => { console.error(error); process.exitCode = 1; });
