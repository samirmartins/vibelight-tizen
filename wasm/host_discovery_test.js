'use strict';
// Finding a PC: all its candidate addresses are asked at once in one native request (the native side asks
// them concurrently), the first valid answer wins, an answer from another PC is dropped and the others are
// asked again, and the PC is declared unreachable only once every address failed. The PC's internet address
// goes last and is not preferred: its answer counts only once every local address has failed, so the stream
// never goes through the router while the PC answers on the local network. Real NvHTTP.connect on a fake
// clock with a fake native transport that answers like http_request_first. The PC's name with ".local" is
// not asked: the TV cannot resolve mDNS names and resolves names synchronously with no time limit, so
// that candidate could only delay the check.
const assert = require('assert'), fs = require('fs'), vm = require('vm');

function world() {
  const timers = []; let now = 0, serial = 0;
  const batches = [];
  const c = {Promise, console: {log() {}, warn() {}, error() {}}, navigator: {}, isInGame: false, hosts: {},
    setTimeout(fn, ms) { const timer = {id: ++serial, due: now + (ms || 0), fn}; timers.push(timer); return timer.id; },
    clearTimeout(id) { const at = timers.findIndex(t => t.id === id); if (at >= 0) timers.splice(at, 1); },
    document: {getElementById: () => ({classList: {remove() {}}, style: {}})}, saveHosts() {}, updateHostStatusIndicator() {}};
  c.window = c; vm.createContext(c);
  vm.runInContext(fs.readFileSync('wasm/platform/menu-tools.js', 'utf8'), c);
  vm.runInContext(fs.readFileSync('wasm/static/js/utils.js', 'utf8'), c);
  const xmlQuery = (xml, tag = 'root') => ({find: name => xmlQuery(xml, name),
    text() { const m = xml.match(new RegExp('<' + tag + '>([^<]*)</' + tag + '>')); return m ? m[1] : ''; }, html() { return this.text(); }, each() {}, attr: () => '200'});
  c.$ = xml => xmlQuery(xml); c.$.parseXML = xml => xml;
  const reply = uid => '<root status_code="200"><uniqueid>' + uid + '</uniqueid><hostname>pc</hostname><LocalIP>192.0.2.6</LocalIP><HttpsPort>47984</HttpsPort>' +
    '<appversion>7.1.431.-1</appversion><state>SUNSHINE_SERVER_BUSY</state><currentgame>5</currentgame><PairStatus>1</PairStatus><mac>12:34:56:78:9A:BC</mac></root>';
  const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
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
  // behavior: address -> {after: ms, ok: true | false | 'hang' | 'other-pc' | 'mismatch' | 'unreachable'}
  // (false: reached but no good answer; 'unreachable': not even reached, like a PC that is off)
  function host(behavior) {
    const h = new c.NvHTTP('192.0.2.5', 'client'); h.serverUid = 'pc'; h.ppkstr = 'pinned'; h.paired = true; h.hostname = 'pc';
    h.httpPort = 47989; h.httpsPort = 47984; h.localAddress = '192.0.2.6'; h.userEnteredAddress = 'pc.lan'; h.externalIP = '203.0.113.9';
    h._parseXML = x => xmlQuery(x);
    c.sendMessage = (name, args) => {
      assert.strictEqual(name, 'openUrlsFirstScoped', 'one request for all the addresses');
      const [urls, ppk, timeout, preferred] = args;
      assert.strictEqual(ppk, 'pinned');
      const addresses = Array.from(urls, url => url.match(/^https?:\/\/\[?([^\]/]+?)\]?:\d+\//)[1]);
      assert(Array.from(urls).every(url => url.startsWith('https://') && url.includes('/serverinfo?')), 'a paired PC is asked over HTTPS only');
      const batch = {addresses, at: now, timeout, preferred, cancelled: false};
      const split = preferred > 0 && preferred < addresses.length ? preferred : addresses.length;
      batches.push(batch);
      // Like http_request_first: the first success among the preferred addresses wins; a later address's
      // answer is kept until every preferred one failed; failure once every address failed.
      let settled = false, failures = 0, preferredFailures = 0, kept = null, mismatch = false, reached = false, finish;
      const promise = new Promise((resolve, reject) => {
        finish = (ok, value) => { if (settled || batch.cancelled) return; settled = true; (ok ? resolve : reject)(value); };
        addresses.forEach((address, index) => {
          const rule = behavior[address] || {ok: 'hang'};
          if (rule.ok === 'hang') return;
          c.setTimeout(() => {
            if (rule.ok === true || rule.ok === 'other-pc') {
              const value = index + '\n' + reply(rule.ok === true ? 'pc' : 'someone-else');
              if (index < split || preferredFailures === split) finish(true, value);
              else if (kept === null) kept = value;
            } else {
              if (rule.ok === 'mismatch') mismatch = true;
              if (rule.ok !== 'unreachable') reached = true;
              if (index < split && ++preferredFailures === split && kept !== null) finish(true, kept);
              if (++failures === addresses.length) finish(false, mismatch ? -100 : reached ? -1 : '-7');
            }
          }, rule.after || 0);
        });
      });
      promise.cancel = () => { batch.cancelled = true; };
      return promise;
    };
    return h;
  }
  const outcome = promise => { const o = {done: false}; promise.then(v => { o.done = true; o.value = v; o.at = now; }, e => { o.done = true; o.error = e; o.at = now; }); return o; };
  return {c, host, advance, batches, outcome, timers};
}
const A = '192.0.2.5', B = '192.0.2.6', C = 'pc.lan', E = '203.0.113.9';

(async () => {
  // Every address is in one request, in order of preference, with the shared time limit.
  {
    const w = world(), h = w.host({[A]: {ok: true, after: 100}});
    const o = w.outcome(h.connect(w.c.createMenuRequestScope()));
    await w.advance(2000);
    assert(o.done && o.value === A, 'resolved with the answering address');
    assert.strictEqual(w.batches.length, 1, 'one request');
    assert.deepStrictEqual(w.batches[0].addresses, [A, B, C, E], 'saved, local and typed addresses, then the internet one; no .local name');
    assert.strictEqual(w.batches[0].preferred, 3, 'the internet address is the only one not preferred');
    assert.strictEqual(w.batches[0].timeout, 24000);
    assert.strictEqual(w.timers.length, 0, 'no timer left behind');
  }
  // A dead first address does not delay the one that answers: found as soon as it answers.
  {
    const w = world(), h = w.host({[A]: {ok: 'hang'}, [B]: {ok: true, after: 50}});
    const o = w.outcome(h.connect(w.c.createMenuRequestScope()));
    await w.advance(1000);
    assert(o.done && o.value === B);
    assert.strictEqual(o.at, 50, 'no wait for the dead address');
  }
  // A PC that is alive but slow (6 s) is found; its state is read.
  {
    const w = world(), h = w.host({[A]: {ok: true, after: 6000}});
    const o = w.outcome(h.connect(w.c.createMenuRequestScope()));
    await w.advance(6500);
    assert(o.done && o.value === A);
    assert.strictEqual(h.online, true); assert.strictEqual(h.currentGame, 5);
  }
  // The fastest valid answer wins.
  {
    const w = world(), h = w.host({[A]: {ok: true, after: 1000}, [B]: {ok: true, after: 100}});
    const o = w.outcome(h.connect(w.c.createMenuRequestScope()));
    await w.advance(2000);
    assert(o.done && o.value === B);
  }
  // An address that now belongs to another PC is dropped and the remaining addresses are asked again.
  {
    const w = world(), h = w.host({[A]: {ok: 'other-pc', after: 10}, [B]: {ok: true, after: 30}});
    const o = w.outcome(h.connect(w.c.createMenuRequestScope()));
    await w.advance(1000);
    assert(o.done && o.value === B, 'this PC is found at its other address');
    assert.strictEqual(w.batches.length, 2);
    assert.deepStrictEqual(w.batches[1].addresses, [B, C, E], 'the other PC is not asked again');
    assert.strictEqual(w.batches[1].preferred, 2, 'still every address but the internet one');
  }
  // Every address refuses: unreachable at once (no per-address waits added up).
  {
    const w = world(), h = w.host({[A]: {ok: false, after: 20}, [B]: {ok: false, after: 40}, [C]: {ok: false, after: 10}, [E]: {ok: false, after: 25}});
    const o = w.outcome(h.connect(w.c.createMenuRequestScope()));
    await w.advance(1000);
    assert(o.done && o.error && o.error.message === 'PC did not respond');
    assert.strictEqual(o.error.tried, 4);
    assert.strictEqual(o.at, 40, 'declared unreachable when the slowest failure came, not after their sum');
    assert.strictEqual(h.online, false);
  }
  // No address was even reached (the PC is off): the failure says so, for the after-game check.
  {
    const w = world(), h = w.host({[A]: {ok: 'unreachable', after: 3000}, [B]: {ok: 'unreachable', after: 3000}, [C]: {ok: 'unreachable', after: 10}, [E]: {ok: 'unreachable', after: 3000}});
    const o = w.outcome(h.connect(w.c.createMenuRequestScope()));
    await w.advance(4000);
    assert(o.done && o.error && o.error.message === 'PC did not respond');
    assert.strictEqual(o.error.unreachable, true, 'not reached at any address');
  }
  // One address reached but answered badly: not "unreachable" (the PC may still be closing a game).
  {
    const w = world(), h = w.host({[A]: {ok: false, after: 20}, [B]: {ok: 'unreachable', after: 3000}, [C]: {ok: 'unreachable', after: 10}, [E]: {ok: 'unreachable', after: 3000}});
    const o = w.outcome(h.connect(w.c.createMenuRequestScope()));
    await w.advance(4000);
    assert(o.done && o.error);
    assert.notStrictEqual(o.error.unreachable, true);
  }
  // Nobody answers: it fails once, at about the shared deadline, having asked every candidate.
  {
    const w = world(), h = w.host({});
    const o = w.outcome(h.connect(w.c.createMenuRequestScope()));
    await w.advance(30000);
    assert(o.done && o.error && o.error.message === 'PC did not respond');
    assert(o.at >= 20000 && o.at <= 26500, 'fails near the deadline: ' + o.at);
    assert.strictEqual(o.error.tried, 4);
    assert.strictEqual(w.timers.length, 0);
  }
  // Never "unreachable" while an address is still being asked: one dead and one slow answer → found.
  {
    const w = world(), h = w.host({[A]: {ok: false, after: 10}, [B]: {ok: true, after: 5000}});
    const o = w.outcome(h.connect(w.c.createMenuRequestScope()));
    await w.advance(4000);
    assert(!o.done, 'still checking while one address has not answered');
    await w.advance(2000);
    assert(o.done && o.value === B);
  }
  // Cancelling stops the request; nothing is asked afterwards.
  {
    const w = world(), h = w.host({});
    const scope = w.c.createMenuRequestScope();
    const o = w.outcome(h.connect(scope));
    await w.advance(100);
    scope.cancel();
    await w.advance(30000);
    assert(o.done && o.error, 'cancelled');
    assert.strictEqual(w.batches.length, 1); assert.strictEqual(w.batches[0].cancelled, true, 'the native request is cancelled');
  }
  // The internet address answers first but the local one wins: the stream stays on the local network.
  {
    const w = world(), h = w.host({[E]: {ok: true, after: 10}, [A]: {ok: true, after: 300}});
    const o = w.outcome(h.connect(w.c.createMenuRequestScope()));
    await w.advance(1000);
    assert(o.done && o.value === A, 'local address chosen');
    assert.strictEqual(o.at, 300);
    assert.strictEqual(h.address, A);
  }
  // Every local address fails: the internet answer is used as soon as the last local one failed.
  {
    const w = world(), h = w.host({[E]: {ok: true, after: 10}, [A]: {ok: false, after: 20}, [B]: {ok: false, after: 40}, [C]: {ok: false, after: 10}});
    const o = w.outcome(h.connect(w.c.createMenuRequestScope()));
    await w.advance(1000);
    assert(o.done && o.value === E, 'reachable over the internet only');
    assert.strictEqual(o.at, 40, 'no wait beyond the last local failure');
  }
  // A PC last reached over the internet: that address still goes last and is not preferred.
  {
    const w = world(), h = w.host({[E]: {ok: true, after: 10}, [B]: {ok: true, after: 200}});
    h.address = E;
    const o = w.outcome(h.connect(w.c.createMenuRequestScope()));
    await w.advance(1000);
    assert.deepStrictEqual(w.batches[0].addresses, [B, C, E]);
    assert.strictEqual(w.batches[0].preferred, 2);
    assert(o.done && o.value === B, 'back on the local network');
  }
  // Duplicates and loopback stay out.
  {
    const w = world(), h = w.host({});
    h.localAddress = h.address; h.userEnteredAddress = '127.0.0.1'; h.externalIP = '';
    const o = w.outcome(h.connect(w.c.createMenuRequestScope()));
    await w.advance(30000);
    assert(o.done && o.error);
    assert.deepStrictEqual(w.batches[0].addresses, [A]);
  }
  console.log('host_discovery_test: one concurrent request, first valid answer wins, no .local name, local addresses before the internet one, other PC dropped, unreachable only when all failed, cancel PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
