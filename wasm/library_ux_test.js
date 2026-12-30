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
  grid.scrollLeft = 0;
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

async function browse() {
  const f = fixture(), lib = f.c.ConsoleLibrary;
  f.apps[0].title = 'Árvore';
  f.apps[1].title = '2 players';
  f.apps[2].title = 'Água';
  f.c.Views.UtilityDialog = {};
  f.c.openUtilityDialog = (id, controls) => { f.c.Views.UtilityDialog.controls = controls; };
  f.c.closeUtilityDialog = () => {};
  await f.open();
  const buttons = () => f.node('pickerResults').children;
  f.node('librarySearch').click();
  const input = f.node('pickerInput');
  input.value = 'ARVO'; input.oninput();
  assert.deepEqual(buttons().map(n => n.textContent), ['Árvore']);
  f.node('pickerClose').click();
  f.node('libraryAZ').click();
  assert.deepEqual(buttons().map(n => n.textContent), ['#','A','G']);
  buttons()[1].onfocus();
  assert(f.node('pickerPreview').textContent.includes('Água'));
  buttons()[1].click();
  assert.equal(lib.selectedId(),3);
  assert(!f.c.isInGame);
  lib.favorite();
  f.node('libraryVisibility').click();
  f.node('pickerHide').click();
  assert(!f.card(3));
  await f.open();
  assert(!f.card(3));
  f.node('libraryAZ').click();
  buttons()[1].click();
  assert.equal(lib.selectedId(),1);
  f.node('libraryVisibility').click();
  buttons()[0].click();
  assert(f.card(3));
  f.node('libraryFavorites').click();
  assert(f.card(3));
}
browse().catch(e => {console.error(e); process.exitCode = 1;});

async function deviceLabels() {
  const f = fixture();
  f.host.deviceKind = 'android';
  f.host.hostname = '';
  await f.open();
  assert.equal(f.node('libraryAll').textContent, 'All apps');
  assert.equal(f.node('console-panel')['aria-label'], 'App library');
  assert.equal(f.node('game-grid')['aria-label'], 'Apps');
  assert.equal(f.node('libraryHost').textContent, 'Android');
  f.node('libraryFavorites').click();
  assert(!f.node('libraryEmpty').hidden);
  assert.match(f.node('libraryEmpty').textContent, /All apps/);
  f.host.deviceKind = 'pc';
  await f.open();
  assert.equal(f.node('libraryAll').textContent, 'All games');
  assert.equal(f.node('console-panel')['aria-label'], 'Game library');
  assert.equal(f.node('game-grid')['aria-label'], 'Games');
  assert.equal(f.node('libraryHost').textContent, 'PC');
}
deviceLabels().catch(e => {console.error(e); process.exitCode = 1;});

async function android() {
  const f = fixture();
  f.host.deviceKind = 'android';
  f.host.appIdFor = id => id === 1 ? '1' : 'app.example';
  await f.open();
  assert.equal(f.node('libraryPlay').textContent,'Mirror screen');
  assert(f.node('libraryWake').hidden);
  assert(!f.node('libraryStatus').textContent.includes('PC'));
  f.c.ConsoleLibrary.select(2);
  assert.equal(f.node('libraryPlay').textContent,'Open app');
  f.host.captureRequired = true;
  await f.open();
  assert.match(f.node('libraryStatus').textContent, /Allow screen capture on the phone/);
  f.host.captureRequired = false;
  f.host.online=false;
  await f.open();
  assert(!/PC|Sunshine/.test(f.node('libraryStatus').textContent));
}
android().catch(e => {console.error(e); process.exitCode = 1;});

async function summary() {
  const f = fixture();
  f.c.currentStreamSettings = () => ({resolution:'3840:2160',frameRate:'60',bitrate:80,codec:'HEVC',audio:'51Surround',hdr:true});
  f.c.effectiveStreamProfile = (host,id) => id === 2 ? {values:{bitrate:35,codec:'Auto'}} : null;
  await f.open();
  assert.match(f.node('libraryVideo').textContent,/4K.*60 FPS.*HEVC.*HDR/);
  assert.match(f.node('libraryAudio').textContent,/80 Mbps.*5.1/);
  f.c.ConsoleLibrary.select(2);
  assert.match(f.node('libraryAudio').textContent,/35 Mbps/);
  assert.match(f.node('libraryVideo').textContent,/Auto/);
  assert.equal(f.node('keyAccept').textContent,'OK');
  f.c.ConsoleLibrary.onThemeLayoutChange('carousel');
  assert.equal(f.node('keyFilter').textContent,'↓ ↓');
  f.c.ConsoleLibrary.onThemeLayoutChange('grid-classic');
  assert.equal(f.node('keyFilter').textContent,'↑');
  f.c.ControllerIdentity = {familyAt:()=> 'playstation', labels:()=>({accept:'✕',back:'○',lb:'L1',rb:'R1',lt:'L2',rt:'R2'})};
  f.c.ConsoleLibrary.input(0);
  assert.equal(f.node('keyAccept').textContent,'✕');
  assert.equal(f.node('keyPage').textContent,'L2 R2');
}
summary().catch(e => {console.error(e); process.exitCode = 1;});
