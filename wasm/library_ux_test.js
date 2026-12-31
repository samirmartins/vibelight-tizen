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
  const tree = buttons().find(row => row.textContent === 'Árvore');
  input.value = 'ARVO'; input.oninput();
  assert.deepEqual(buttons().map(n => n.textContent), ['Árvore']);
  assert.strictEqual(buttons()[0], tree, 'reuse search results across edits');
  f.node('pickerClose').click();
  assert.equal(buttons().length,0);
  assert.strictEqual(input.oninput,null);
  assert.equal(f.c.Views.UtilityDialog.controls.length,0);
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
  // Hiding the last favorite falls back to All. A second PC may reuse its ID.
  f.node('libraryVisibility').click();
  f.node('pickerHide').click();
  assert(!f.card(3) && f.card(1));
  f.node('librarySearch').click();
  input.value = 'agua'; input.oninput();
  assert.equal(buttons().length, 0);
  assert.equal(f.node('pickerEmpty').hidden, false);
  f.node('pickerClose').click();
  const other = {...f.host, serverUid:'second'};
  f.c.hosts.second = other;
  await lib.open(other);
  assert(f.card(3));
  f.node('libraryVisibility').click();
  assert.equal(buttons().length, 0);
  f.node('pickerClose').click();
  await f.open();
  assert(!f.card(3));
  f.node('libraryVisibility').click();
  buttons()[0].click();
  f.node('libraryFavorites').click();
  assert(f.card(3));
  assert(!f.c.isInGame);
}

async function deviceLabels() {
  const f = fixture();
  f.host.hostname = '';
  await f.open();
  assert.equal(f.node('libraryAll').textContent, 'All games');
  assert.equal(f.node('console-panel')['aria-label'], 'Game library');
  assert.equal(f.node('game-grid')['aria-label'], 'Games');
  assert.equal(f.node('libraryHost').textContent, 'PC');
}

async function effectiveSummary() {
  const f = fixture(), c = f.c, vm = require('vm'), fs = require('fs');
  vm.runInContext(fs.readFileSync('wasm/platform/high-refresh.js', 'utf8'), c);
  c._mlDisplayRefreshX100 = 6000;
  const settings = Object.freeze({resolution:'1920:1080', frameRate:'120', bitrate:45, codec:'HEVC', hdr:true, audio:'Stereo'});
  c.currentStreamSettings = () => settings;
  await f.open();
  assert.equal(f.node('libraryVideo').textContent, '1080p · 120→60 FPS · HEVC · HDR');
  assert(!c.localStorage.getItem('vibelight.high-refresh.pending'));
  c._mlDisplayRefreshX100 = 12000;
  c.ConsoleLibrary.profileChanged();
  assert.equal(f.node('libraryVideo').textContent, '1080p · 120 FPS · HEVC · HDR');
  assert(!c.localStorage.getItem('vibelight.high-refresh.pending'), 'preview never arms the launch guard');
  vm.runInContext(fs.readFileSync('wasm/platform/stream-profiles.js', 'utf8'), c);
  c.maxSupportedWidth = 1920;
  assert(c.StreamProfiles.setHost(f.host.serverUid, {bitrate:50, resolution:'3840:2160', audio:'71Surround'}));
  assert(c.StreamProfiles.setGame(f.host.serverUid, 1, {bitrate:25, codec:'H264'}));
  c._mlDisplayRefreshX100 = 6000;
  c.ConsoleLibrary.profileChanged();
  assert.equal(f.node('libraryVideo').textContent, '4K→1080p · 120→60 FPS · H264 · HDR→SDR');
  assert.equal(f.node('libraryAudio').textContent, '25 Mbps · Audio 7.1');
  const plan = c.resolveStreamSettings(f.host, 1, settings, 'wasm');
  assert.deepStrictEqual({...plan.origins}, {resolution:'host',frameRate:'global',bitrate:'game',
    codec:'game',hdr:'global',audio:'host'});
  assert.deepStrictEqual(Array.from(plan.notes), ['resolution-over-panel-limit','hdr-needs-hevc-or-av1','display-rate-limit']);
  assert.equal(plan.requested.bitrate, 25);
  assert.equal(plan.values.resolution, settings.resolution);
  assert.equal(plan.values.frameRate, '60');
  f.host.external = true;
  f.host.play = () => {};
  c.ConsoleLibrary.profileChanged();
  assert(!f.node('libraryVideo').textContent.includes('→60'), 'WebRTC rejects 120 instead of starting at 60');
}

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
  assert.equal(f.node('keyFilter').textContent,'↓');
  f.c.ConsoleLibrary.onThemeLayoutChange('grid-classic');
  assert.equal(f.node('keyFilter').textContent,'↑');
  f.c.ControllerIdentity = {familyAt:()=> 'playstation', labels:()=>({accept:'✕',back:'○',lb:'L1',rb:'R1',lt:'L2',rt:'R2'})};
  f.c.ConsoleLibrary.input(0);
  assert.equal(f.node('keyAccept').textContent,'✕');
  assert.equal(f.node('keyPage').textContent,'L2');
  assert.equal(f.node('keyPageNext').textContent,'R2');
}

Promise.all([pending(), favorites(), browse(), deviceLabels(), summary(), effectiveSummary()]).then(() => {
  console.log('library_ux_test: launch cancellation, favorites, browsing, PC labels and profiles PASS');
}).catch(error => { console.error(error); process.exitCode = 1; });
