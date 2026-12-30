'use strict';
const assert = require('assert');
const {fixture} = require('./fixtures/console-library.cjs');

async function pending() {
  for (const wait of [false,true]) {
    const f = fixture();
    let reply, started = 0;
    f.host.connect = () => new Promise(resolve => { reply = resolve; });
    f.c.prepareStreamAudio = () => {};
    f.c.startGame = () => started++;
    const opening = f.open();
    await f.flush();
    f.c.ConsoleLibrary.accept();
    const notice = f.node('libraryWaiting');
    const timeout = [...f.timers.values()].find(t => t.ms === 200);
    assert(timeout && notice.hidden, 'delay pending feedback');
    if (wait) {
      timeout.fn();
      assert(!notice.hidden && notice.textContent.includes('Game 001'));
    }
    f.c.ConsoleLibrary.backAction();
    reply('fixture.invalid');
    await opening;
    assert(notice.hidden);
    assert.equal(started, 0);
  }
}
pending().catch(e => {console.error(e); process.exitCode = 1;});

async function favorites() {
  const f = fixture(), lib = f.c.ConsoleLibrary;
  await f.open();
  const grid = f.node('game-grid');
  for(const id of [1,2,3]) { lib.select(id); lib.favorite(); }
  f.node('libraryFavorites').click();
  lib.select(2);
  const keep = f.card(1);
  lib.favorite();
  assert.equal(lib.selectedId(),3);
  assert.equal(f.card(1),keep);
  lib.focusNav(0,'libraryFavorite');
  grid.scrollLeft = 120;
  f.suspend();
  await f.open();
  assert.equal(grid.children.length,2);
  assert.equal(grid.scrollLeft,120);
  assert(f.node('libraryFavorite').classList.contains('hovered'));
  lib.favorite();
  assert.equal(lib.selectedId(),1);
  lib.favorite();
  assert.equal(grid.children.length,4);
  assert.equal(lib.selectedId(),1);
}
favorites().catch(e => {console.error(e); process.exitCode = 1;});
