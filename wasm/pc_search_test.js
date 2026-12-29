'use strict';
// "Find PCs" on the PC list: the same local network scan as the first start, on request and also
// when PCs are saved. New PCs appear on the grid to be paired, PCs already on the grid are not added
// again, one search at a time, never during a stream, and the card reports what it found. Real
// mdns-browser/main.js, index.js card handler and navigation.js on a fake clock and network.
const assert = require('assert'), fs = require('fs'), vm = require('vm');
const loadIndexApp = require('./fixtures/index-app.cjs'), {load: loadNavigation} = require('./fixtures/navigation-fixture.cjs');

const TV = '192.0.2.20', KNOWN = '192.0.2.5', NEW = '192.0.2.7', SECOND = '192.0.2.9';

function element(id) {
  const classes = new Set(), attrs = {};
  return {id, children: [], nodeType: 1, textContent: '', focused: 0, clicked: 0,
    classList: {add: c => classes.add(c), remove: c => classes.delete(c), contains: c => classes.has(c), toggle(c, on) { if (on === undefined ? !classes.has(c) : on) classes.add(c); else classes.delete(c); }},
    setAttribute(k, v) { attrs[k] = String(v); }, getAttribute: k => (k in attrs ? attrs[k] : null),
    focus() { this.focused++; }, blur() {}, click() { this.clicked++; if (this.onclick) this.onclick(); }, scrollIntoView() {},
    querySelector: () => null};
}

function world(options = {}) {
  const timers = []; let now = 0, serial = 0;
  const fetched = [], added = [], snack = [];
  const network = Object.assign({[NEW]: 'answer', [KNOWN]: 'answer'}, options.network || {});
  const nodes = {scanHostsContainer: element('scanHostsContainer'), addHostContainer: element('addHostContainer')};
  const c = {Promise, Array, Object, String, Number, Set, console: {log() {}, warn() {}, error() {}},
    isInGame: false, myUniqueid: 'client', hosts: {}, document: {hidden: false, getElementById: id => nodes[id] || null},
    setTimeout(fn, ms) { const timer = {id: ++serial, due: now + (ms || 0), fn}; timers.push(timer); return timer.id; },
    clearTimeout(id) { const at = timers.findIndex(t => t.id === id); if (at >= 0) timers.splice(at, 1); },
    webapis: {network: {getIp: () => TV}},
    saveHosts() {}, beginBackgroundPollingOfHost() {},
    addHostToGrid(host) { added.push(host.address); c.hosts[host.serverUid] = host; },
    snackbarLog(text) { snack.push(text); }, snackbarLogLong(text) { snack.push(text); }};
  c.AbortController = class { constructor() { this.signal = {listeners: []}; } abort() { this.signal.listeners.splice(0).forEach(fn => fn()); } };
  c.fetch = (url, init) => {
    const ip = url.match(/^http:\/\/([^:/]+):47989\/serverinfo$/)[1];
    fetched.push(ip);
    return new Promise((resolve, reject) => {
      if (init && init.signal) init.signal.listeners.push(() => reject(new Error('aborted')));
      if (network[ip] === 'answer') c.setTimeout(() => resolve({ok: true}), 20);
      else c.setTimeout(() => reject(new Error('refused')), 5);
    });
  };
  // The PC behind each answering address (its check runs through the normal NvHTTP poll).
  const uidOf = {[KNOWN]: 'known', [NEW]: 'new-pc', [SECOND]: 'second-pc'};
  c.NvHTTP = function(address) { this.address = address; this.online = false; this.serverUid = ''; };
  c.NvHTTP.prototype.pollServer = function(done) {
    c.setTimeout(() => { this.online = true; this.serverUid = uidOf[this.address]; done(this); }, 50);
  };
  c.window = c; vm.createContext(c);
  vm.runInContext(fs.readFileSync('wasm/static/js/mdns-browser/main.js', 'utf8'), c);
  loadIndexApp.into(c, ['searchForPcsCard']);
  c.hosts.known = {address: KNOWN, serverUid: 'known'};
  const flush = async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); };
  async function advance(ms) {
    const end = now + ms;
    for (;;) {
      await flush();
      const next = timers.filter(t => t.due <= end).sort((a, b) => a.due - b.due || a.id - b.id)[0];
      if (!next) break;
      timers.splice(timers.indexOf(next), 1); now = Math.max(now, next.due); next.fn();
    }
    now = end; await flush();
  }
  return {c, nodes, advance, fetched, added, snack, timers};
}

(async () => {
  // A PC turned on after the app opened: found by the card, shown to pair, reported; the saved one is not re-added.
  {
    const w = world(), card = w.nodes.scanHostsContainer;
    w.c.searchForPcsCard();
    assert.deepStrictEqual(w.snack, ['Scanning the local network to discover new hosts...']);
    assert.strictEqual(card.getAttribute('aria-disabled'), 'true', 'the card is busy while searching');
    assert.strictEqual(w.fetched.length, 253, 'the local /24 network is asked once, not the TV itself');
    await w.advance(5000);
    assert.deepStrictEqual(w.added, [NEW], 'the new PC appears on the grid; the saved one is not added again');
    assert.strictEqual(w.snack[1], '1 new PC(s) found. Select one to pair.');
    assert.strictEqual(card.getAttribute('aria-disabled'), 'false');
    assert.strictEqual(w.timers.length, 0, 'nothing left running');
  }
  // Two new PCs are counted.
  {
    const w = world();
    w.c.webapis.network.getIp = () => '';
    let scans = 0;
    w.c.WebRtcBridge = {enabled: () => true, discoverGateways: async () => { scans++; return 1; }};
    w.c.searchForPcsCard(); await w.advance(5000);
    assert.strictEqual(scans, 1, 'WebRTC can discover hosts independently of the WASM scan');
    assert.strictEqual(w.snack[1], '1 new PC(s) found. Select one to pair.');
  }
  // Fast gateway results become actionable while the slower search continues; incomplete is never "none".
  {
    const w = world();w.c.webapis.network.getIp=()=> '';
    w.c.Views={Hosts:{}};
    w.c.Navigation={isCurrent:view=>view===w.c.Views.Hosts};
    let progress,finish,rechecks=0;
    w.c.WebRtcBridge = {enabled:()=>true,discoverGateways(options){if(options.automatic){rechecks++;return Promise.resolve(1);}progress=options.onProgress;return new Promise(r=>{finish=r;});},cancelDiscovery(){}};
    w.c.searchForPcsCard();await w.advance(25);
    assert.equal(typeof progress,'function');
    progress({count:1,phase:'fast'});assert.ok(w.snack.at(-1).includes('1')&&w.snack.at(-1).includes('search'));
    progress({count:1,phase:'fallback'});assert.ok(w.snack.at(-1).includes('search'));
    progress({count:1,complete:false});finish(1);await w.advance(16000);
    assert.equal(rechecks,1,'automatic refresh follows a manual search that found a host');
    assert.ok(w.snack.at(-1).toLowerCase().includes('incomplete'));
    assert.equal(w.nodes.scanHostsContainer.getAttribute('aria-disabled'),'false');
  }
  // Two new WASM PCs are counted.
  {
    const w = world({network: {[SECOND]: 'answer'}});
    w.c.searchForPcsCard(); await w.advance(5000);
    assert.strictEqual(w.added.length, 2);
    assert.strictEqual(w.snack[1], '2 new PC(s) found. Select one to pair.');
  }
  // Nothing new: a clear message, and the card is free again.
  {
    const w = world({network: {[NEW]: 'refused'}});
    w.c.searchForPcsCard(); await w.advance(5000);
    assert.deepStrictEqual(w.added, []);
    assert.strictEqual(w.snack[1], 'No new PC found. Check that the PC is on and on the same network, or use Add Host.');
    assert.strictEqual(w.nodes.scanHostsContainer.getAttribute('aria-disabled'), 'false');
  }
  // One search at a time: pressing again while it runs does nothing.
  {
    const w = world();
    w.c.searchForPcsCard(); w.c.searchForPcsCard();
    assert.strictEqual(w.fetched.length, 253);
    await w.advance(5000);
    assert.strictEqual(w.snack.length, 2);
  }
  // Never during a stream; a stream that starts stops the search and frees the card, with no report.
  {
    const w = world(); w.c.isInGame = true;
    w.c.searchForPcsCard();
    assert.strictEqual(w.fetched.length, 0); assert.deepStrictEqual(w.snack, []);
  }
  {
    const w = world();
    w.c.searchForPcsCard(); await w.advance(10);
    w.c.isInGame = true; w.c.stopSubnetScanner();
    await w.advance(5000);
    assert.deepStrictEqual(w.added, []);
    assert.strictEqual(w.snack.length, 1, 'no report after a stopped search');
    assert.strictEqual(w.nodes.scanHostsContainer.getAttribute('aria-disabled'), 'false');
    assert.strictEqual(w.timers.length, 0);
  }
  // The card is reached and pressed like "Add Host": OK presses the card itself, the PC-menu key does nothing.
  {
    const grid = [element('addHostContainer'), element('scanHostsContainer'), element('host-pc')];
    const pcCard = element('pc-card'), pcMenu = element('pc-menu'); grid[2].children = [pcCard, pcMenu];
    const timers = [];
    const {c} = loadNavigation({platformVer: '6.5',
      document: {activeElement: null, querySelectorAll: () => [],
        getElementById: id => id === 'host-grid' ? {children: grid} : grid.find(e => e.id === id) || null},
      setTimeout(fn) { timers.push(fn); return timers.length; }, clearTimeout() {}, handleIpTextFieldState() {}});
    const hosts = c.Views.Hosts;
    hosts.view.index = 1;
    hosts.accept();
    assert.strictEqual(grid[1].clicked, 1, 'OK presses the Find PCs card');
    hosts.press();
    assert.strictEqual(timers.length, 0, 'no PC menu for the card');
    hosts.switch();
    assert(grid[1].focused > 0, 'the card itself takes the focus');
    hosts.view.index = 2; hosts.accept();
    assert.strictEqual(pcCard.clicked, 1, 'a PC card still opens the PC');
  }
  // The card and its messages are translated.
  {
    const ctx = {}; vm.runInNewContext(fs.readFileSync('wasm/platform/menu-translations.js', 'utf8'), ctx);
    const rows = new Map(ctx.MenuTranslations.map(row => [row[0], row]));
    for (const text of ['Find PCs', '{0} new PC(s) found. Select one to pair.',
      'No new PC found. Check that the PC is on and on the same network, or use Add Host.']) {
      assert(rows.has(text), 'translated: ' + text);
    }
    const html = fs.readFileSync('wasm/index.html', 'utf8');
    assert(/id="scanHostsContainer"[^>]*role="button"[^>]*tabindex="0"/.test(html), 'the card is on the PC grid and focusable');
    assert(html.indexOf('id="scanHostsContainer"') > html.indexOf('id="addHostContainer"'), 'right after Add Host');
  }
  console.log('pc_search_test: Find PCs finds new PCs to pair, never re-adds saved ones, reports the result, one search at a time, stops with a stream, reachable with the remote, translated PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
