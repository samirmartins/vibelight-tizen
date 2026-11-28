'use strict';
// A paired PC that got a new IP from the router is found again on the local network instead of staying
// "unavailable" while it is on. The new address is kept only after the PC proves over HTTPS, with its
// pinned key, that it is the same PC; one search at a time, never during a stream, and after a search
// that did not find it (most likely the PC is off) the next one waits a minute. Real utils.js, menu
// scopes and mdns-browser/main.js on a fake clock, network and native transport.
const assert = require('assert'), fs = require('fs'), vm = require('vm');

const TV = '192.0.2.20', OLD = '192.0.2.5', NEW = '192.0.2.7', OTHER = '192.0.2.8';

function world(options = {}) {
  const timers = []; let now = 1000000, serial = 0;
  const fetched = [], verified = [], saves = [];
  // ip -> 'answer' (a GameStream host answers on the default port) | 'hang'; anything else refuses at once.
  const network = Object.assign({[NEW]: 'answer', [OTHER]: 'answer'}, options.network || {});
  // ip -> uid that answers the pinned HTTPS check ('pc' is our PC); absent: the pinned check fails.
  const identity = Object.assign({[NEW]: 'pc'}, options.identity || {});
  const c = {Promise, Array, Object, String, Number, console: {log() {}, warn() {}, error() {}}, navigator: {},
    isInGame: false, myUniqueid: 'client', hosts: {}, document: {hidden: false},
    Date: {now: () => now},
    setTimeout(fn, ms) { const timer = {id: ++serial, due: now + (ms || 0), fn}; timers.push(timer); return timer.id; },
    clearTimeout(id) { const at = timers.findIndex(t => t.id === id); if (at >= 0) timers.splice(at, 1); },
    webapis: {network: {getIp: () => TV}},
    saveHosts() { saves.push(now); }, addHostToGrid() {}, beginBackgroundPollingOfHost() {},
    updateHostStatusIndicator() {}};
  c.AbortController = class { constructor() { this.signal = {aborted: false, listeners: []}; }
    abort() { this.signal.aborted = true; this.signal.listeners.splice(0).forEach(fn => fn()); } };
  c.fetch = (url, init) => {
    const ip = url.match(/^http:\/\/([^:/]+):47989\/serverinfo$/)[1];
    fetched.push(ip);
    return new Promise((resolve, reject) => {
      const kind = network[ip];
      const signal = init && init.signal;
      if (signal) signal.listeners.push(() => reject(new Error('aborted')));
      if (kind === 'answer') c.setTimeout(() => resolve({ok: true}), 20);
      else if (kind !== 'hang') c.setTimeout(() => reject(new Error('refused')), 5);
    });
  };
  c.window = c; vm.createContext(c);
  vm.runInContext(fs.readFileSync('wasm/platform/menu-tools.js', 'utf8'), c);
  vm.runInContext(fs.readFileSync('wasm/static/js/utils.js', 'utf8'), c);
  vm.runInContext(fs.readFileSync('wasm/static/js/mdns-browser/main.js', 'utf8'), c);
  const xmlQuery = (xml, tag = 'root') => ({find: name => xmlQuery(xml, name),
    text() { const m = xml.match(new RegExp('<' + tag + '>([^<]*)</' + tag + '>')); return m ? m[1] : ''; }, html() { return this.text(); }, each() {}, attr: () => '200'});
  c.$ = xml => xmlQuery(xml); c.$.parseXML = xml => xml;
  c.NvHTTP.prototype._parseXML = x => xmlQuery(x);
  const reply = uid => '<root status_code="200"><uniqueid>' + uid + '</uniqueid><hostname>pc</hostname><HttpsPort>47984</HttpsPort>' +
    '<appversion>7.1.431.-1</appversion><state>SUNSHINE_SERVER_FREE</state><currentgame>0</currentgame><PairStatus>1</PairStatus></root>';
  c.sendMessage = (name, args) => {
    assert.strictEqual(name, 'openUrlScoped', 'the candidate is checked with the normal menu request');
    const [url, ppk] = args;
    const ip = url.match(/^https:\/\/([^:/]+):47984\/serverinfo\?/);
    assert(ip, 'only HTTPS with the pinned key proves the identity: ' + url);
    assert.strictEqual(ppk, 'pinned');
    verified.push(ip[1]);
    const uid = identity[ip[1]];
    const p = new Promise((resolve, reject) => c.setTimeout(() => uid ? resolve(reply(uid)) : reject(-100), 30));
    p.cancel = () => {};
    return p;
  };
  const host = new c.NvHTTP(OLD, 'client', '', '');
  Object.assign(host, {serverUid: 'pc', ppkstr: 'pinned', paired: true, hostname: 'pc', httpPort: 47989, httpsPort: 47984,
    localAddress: OLD, externalIP: '203.0.113.9'});
  c.hosts.pc = host;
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
  return {c, host, advance, fetched, verified, saves, timers};
}

(async () => {
  // The PC moved: found at its new address, proven over HTTPS, saved once, and the caller is told.
  {
    const w = world(); let found = 0;
    assert.strictEqual(w.c.findMovedPc(w.host, h => { found++; assert.strictEqual(h, w.host); }), true);
    await w.advance(5000);
    assert.strictEqual(found, 1);
    assert.strictEqual(w.host.address, NEW, 'the new address is kept');
    assert.deepStrictEqual(w.saves.length, 1, 'saved once');
    assert(w.verified.includes(NEW));
    assert(!w.fetched.includes(TV), 'the TV itself is not asked');
    assert(!w.fetched.includes(OLD), 'an address the PC already failed on is not asked again');
    assert.strictEqual(w.fetched.length, 252, 'the rest of the local /24 network is asked once');
    assert.strictEqual(w.timers.length, 0, 'nothing left running');
  }
  // Another PC that answers on the network never takes this PC's place.
  {
    const w = world({identity: {[NEW]: undefined}, network: {[NEW]: 'refused'}}); let found = 0;
    w.c.findMovedPc(w.host, () => found++);
    await w.advance(5000);
    assert(w.verified.includes(OTHER), 'the other PC was asked to prove its identity');
    assert.strictEqual(found, 0);
    assert.strictEqual(w.host.address, OLD, 'address unchanged');
    assert.strictEqual(w.saves.length, 0);
  }
  // A PC that answers with another identity over HTTPS is not taken either.
  {
    const w = world({identity: {[NEW]: 'someone-else'}}); let found = 0;
    w.c.findMovedPc(w.host, () => found++);
    await w.advance(5000);
    assert.strictEqual(found, 0); assert.strictEqual(w.host.address, OLD); assert.strictEqual(w.saves.length, 0);
  }
  // Not found (the PC is off): nothing changes, and the next search waits a minute.
  {
    const w = world({network: {[NEW]: 'refused', [OTHER]: 'refused', '192.0.2.99': 'hang'}}); let found = 0;
    w.c.findMovedPc(w.host, () => found++);
    await w.advance(2000);
    assert(w.timers.length > 0, 'a silent address is still being asked');
    await w.advance(2000);
    assert.strictEqual(w.timers.length, 0, 'a silent address is given up after 3 s');
    assert.strictEqual(found, 0); assert.strictEqual(w.host.address, OLD);
    const asked = w.fetched.length;
    assert.strictEqual(w.c.findMovedPc(w.host, () => found++), false, 'no new search right away');
    await w.advance(50000);
    assert.strictEqual(w.c.findMovedPc(w.host, () => found++), false, 'still within the minute');
    assert.strictEqual(w.fetched.length, asked);
    await w.advance(11000);
    assert.strictEqual(w.c.findMovedPc(w.host, () => found++), true, 'searched again after a minute');
  }
  // One search at a time: a second request joins the running one.
  {
    const w = world(); let first = 0, second = 0;
    w.c.findMovedPc(w.host, () => first++);
    await w.advance(10);
    assert.strictEqual(w.c.findMovedPc(w.host, () => second++), true);
    await w.advance(5000);
    assert.deepStrictEqual([first, second], [1, 1]);
    assert.strictEqual(w.fetched.length, 252, 'the network was asked once');
  }
  // Never during a stream; a stream that starts stops the search without changing anything.
  {
    const w = world(); let found = 0;
    w.c.isInGame = true;
    assert.strictEqual(w.c.findMovedPc(w.host, () => found++), false);
    assert.strictEqual(w.fetched.length, 0);
  }
  {
    const w = world(); let found = 0;
    w.c.findMovedPc(w.host, () => found++);
    await w.advance(10);
    w.c.isInGame = true; w.c.stopSubnetScanner();
    await w.advance(5000);
    assert.strictEqual(found, 0); assert.strictEqual(w.host.address, OLD); assert.strictEqual(w.saves.length, 0);
    assert.strictEqual(w.timers.length, 0, 'every request was stopped');
    w.c.isInGame = false;
    assert.strictEqual(w.c.findMovedPc(w.host, () => found++), true, 'an interrupted search does not start the one-minute wait');
  }
  // Only a paired PC with a pinned key is searched for.
  {
    const w = world(); w.host.ppkstr = null;
    assert.strictEqual(w.c.findMovedPc(w.host, () => {}), false);
    assert.strictEqual(w.fetched.length, 0);
  }
  console.log('moved_pc_test: a paired PC with a new IP is found and proven over HTTPS, other PCs never taken, one search at a time, one-minute wait when not found, never during a stream PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
