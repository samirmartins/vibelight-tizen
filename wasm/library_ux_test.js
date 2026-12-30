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
