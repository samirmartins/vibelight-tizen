'use strict';
// Several addresses of one PC are asked at the same time and the first good answer wins (production
// libgamestream/http.c with the real libcurl against loopback servers). Before, each address was asked
// after the previous one had failed, so a PC that was off took the sum of all the waits.
// The first `preferred` addresses (the local ones) come first: an answer from a later address (the
// PC's internet address) is kept until every preferred one has failed, so a local answer always wins.
// Every probe runs as on the TV: the TV's libcurl is built with USE_BLOCKING_SOCKETS, so its own
// non-blocking setup does nothing and a connect blocks until the system gives up. A preloaded shim makes
// the system libcurl behave the same way (a control case proves it), so an address that never answers
// must not hold the others back: the request opens its own sockets non-blocking.
// The 3 s limit is for reaching the PC only: once a connection is made, the TLS handshake (slow on the TV,
// which runs it in WebAssembly) has the whole time of the request. When no address was reached at all the
// request says so (GS_UNREACHABLE), so the app can tell a PC that is off from one that answers badly.
const fs = require('fs'), cp = require('child_process'), path = require('path'), os = require('os'), http = require('http'), assert = require('assert');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'http-first-'));
const main = path.join(dir, 'main.c'), bin = path.join(dir, 'probe');
fs.writeFileSync(main, `
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <pthread.h>
#include <time.h>
#include <unistd.h>
#include <sys/socket.h>
#include <netinet/in.h>
#include <arpa/inet.h>
#include <curl/curl.h>
#include <openssl/ssl.h>
#include "http.h"
#include "errors.h"
X509 *g_Cert = NULL; EVP_PKEY *g_PrivateKey = NULL;
static int cancelled = 0; static int cancel_after_ms = -1;
static void* canceller(void* arg) { (void)arg; usleep(cancel_after_ms * 1000); __atomic_store_n(&cancelled, 1, __ATOMIC_RELAXED); return NULL; }
static long now_ms(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1000 + t.tv_nsec / 1000000; }
// A loopback listener whose accept queue is full: a new connection is never completed (its SYN is
// dropped), like a PC that is off. Each "blackhole" argument becomes one such address.
static int blackhole(void) {
  int l = socket(AF_INET, SOCK_STREAM, 0); struct sockaddr_in a; socklen_t n = sizeof a;
  memset(&a, 0, sizeof a); a.sin_family = AF_INET; a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  if (l < 0 || bind(l, (struct sockaddr*)&a, sizeof a) || listen(l, 0) || getsockname(l, (struct sockaddr*)&a, &n)) exit(3);
  for (int i = 0; i < 2; i++) { int c = socket(AF_INET, SOCK_STREAM | SOCK_NONBLOCK, 0); connect(c, (struct sockaddr*)&a, sizeof a); }
  usleep(200000);
  return ntohs(a.sin_port);
}
int main(int argc, char** argv) {
  int timeout = atoi(argv[1]); cancel_after_ms = atoi(argv[2]);
  int control = strcmp(argv[3], "control") == 0, preferred = control ? 0 : atoi(argv[3]);
  static char holes[8][64]; int count = argc - 4, used = 0;
  const char* urls[8];
  for (int i = 0; i < count && i < 8; i++) {
    if (strcmp(argv[4 + i], "blackhole") == 0) {
      snprintf(holes[used], sizeof holes[used], "http://127.0.0.1:%d/serverinfo", blackhole());
      urls[i] = holes[used++];
    } else urls[i] = argv[4 + i];
  }
  curl_global_init(CURL_GLOBAL_ALL);
  pthread_t thread; if (cancel_after_ms >= 0) pthread_create(&thread, NULL, canceller, NULL);
  PHTTP_DATA data = http_create_data(); int winner = -2;
  const char* ppk = getenv("PROBE_PPK");
  long start = now_ms();
  // Control: the ordinary request (unchanged, blocking on the TV) against one address.
  int ret = control ? http_request_bounded(urls[0], ppk, data, timeout, &cancelled)
                    : http_request_first(urls, count, preferred, ppk, data, timeout, &cancelled, &winner);
  long elapsed = now_ms() - start;
  if (cancel_after_ms >= 0) pthread_join(thread, NULL);
  printf("%d %d %ld %.*s\\n", ret, winner, elapsed, (int)data->size, data->memory ? data->memory : "");
  http_free_data(data); curl_global_cleanup(); return 0;
}`);

// The TV's libcurl is built with USE_BLOCKING_SOCKETS: its own non-blocking setup (fcntl O_NONBLOCK, or
// SOCK_NONBLOCK when it creates a socket) does nothing on any network socket, including one the request
// opened itself. So only a socket created non-blocking by the request stays non-blocking. The system
// libcurl's internal wake-up pair (a local socket the TV's build does not have) is left alone.
const shim = path.join(dir, 'shim.c'), shimLib = path.join(dir, 'tv-blocking.so');
fs.writeFileSync(shim, `
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <stdlib.h>
#include <stdarg.h>
#include <string.h>
#include <sys/socket.h>
static int from_curl(void* caller) {
  Dl_info info;
  return dladdr(caller, &info) && info.dli_fname && strstr(info.dli_fname, "libcurl") != NULL;
}
static int network_socket(int fd) {
  int domain = 0; socklen_t size = sizeof domain;
  return getsockopt(fd, SOL_SOCKET, SO_DOMAIN, &domain, &size) == 0 && (domain == AF_INET || domain == AF_INET6);
}
int fcntl(int fd, int cmd, ...) {
  static int (*real)(int, int, ...);
  va_list ap; va_start(ap, cmd); long arg = va_arg(ap, long); va_end(ap);
  if (!real) real = (int (*)(int, int, ...))dlsym(RTLD_NEXT, "fcntl");
  if (cmd == F_SETFL && from_curl(__builtin_return_address(0)) && network_socket(fd)) return 0;
  return real(fd, cmd, arg);
}
int socket(int domain, int type, int protocol) {
  static int (*real)(int, int, int);
  if (!real) real = (int (*)(int, int, int))dlsym(RTLD_NEXT, "socket");
  if (from_curl(__builtin_return_address(0))) type &= ~SOCK_NONBLOCK;
  // A TV that does not accept a socket created non-blocking.
  if ((type & SOCK_NONBLOCK) && getenv("TV_REJECT_NONBLOCK")) { errno = EINVAL; return -1; }
  return real(domain, type, protocol);
}`);
function compile() {
  cp.execFileSync('gcc', ['-std=gnu11', '-O1', '-g', '-fsanitize=' + (process.env.ML_NATIVE_SANITIZERS || 'address,undefined'), '-pthread',
    '-Ilibgamestream', main, 'libgamestream/http.c', '-o', bin, '-lcurl', '-lssl', '-lcrypto'], {stdio: 'inherit'});
  cp.execFileSync('gcc', ['-std=gnu11', '-O1', '-shared', '-fPIC', shim, '-o', shimLib, '-ldl'], {stdio: 'inherit'});
}
const tvEnv = Object.assign({}, process.env, {LD_PRELOAD: shimLib,
  ASAN_OPTIONS: [process.env.ASAN_OPTIONS, 'verify_asan_link_order=0'].filter(Boolean).join(':')});
// A loopback server whose answer (status, delay or a hang) is chosen per path.
function server(host) {
  return new Promise(resolve => {
    const s = http.createServer((req, res) => {
      const [, kind, ms, body] = req.url.split('/');
      if (kind === 'hang') return; // never answers
      setTimeout(() => {
        if (kind === 'close') { req.socket.destroy(); return; }
        // Close after answering: with a blocking socket the system libcurl (unlike the TV's 7.68, which reads
        // only when data is ready) would otherwise wait for the server to close an idle connection.
        res.writeHead(Number(kind), {Connection: 'close'}); res.end(body || '');
      }, Number(ms));
    });
    s.listen(0, host, () => resolve(s));
  });
}
function probe(timeout, cancelAfter, urls, preferred = 0, killAfter = 20000, extraEnv = {}) {
  return new Promise((resolve, reject) => cp.execFile(bin, [String(timeout), String(cancelAfter), String(preferred), ...urls],
    {env: Object.assign({}, tvEnv, extraEnv), timeout: killAfter, killSignal: 'SIGKILL'}, (error, stdout) => {
    if (error && error.killed) return resolve({stuck: true});
    if (error) return reject(error);
    const [ret, winner, elapsed, ...body] = stdout.trim().split('\n').pop().split(' '); // the library also logs a line
    resolve({ret: Number(ret), winner: Number(winner), elapsed: Number(elapsed), body: body.join(' ')});
  }));
}

// An HTTPS server with a pinned key whose TLS handshake starts only after `delay` ms: the TCP connection is
// made at once (the PC is reached) but the secure conversation is slow, as on the TV.
function slowTls(delay) {
  const key = path.join(dir, 'key.pem'), cert = path.join(dir, 'cert.pem');
  if (!fs.existsSync(cert)) cp.execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert,
    '-days', '1', '-subj', '/CN=fixture.invalid'], {stdio: 'ignore'});
  const pem = fs.readFileSync(cert);
  const spki = require('crypto').createPublicKey(pem).export({type: 'spki', format: 'der'});
  const pin = 'sha256//' + require('crypto').createHash('sha256').update(spki).digest('base64');
  const secure = require('https').createServer({key: fs.readFileSync(key), cert: pem}, (req, res) => {
    res.writeHead(200, {Connection: 'close'}); res.end('secure');
  });
  const front = require('net').createServer(socket => setTimeout(() => secure.emit('connection', socket), delay));
  return new Promise(resolve => front.listen(0, '127.0.0.1', () => resolve({front, pin, url: `https://127.0.0.1:${front.address().port}/serverinfo`})));
}
function closedPort() {
  return new Promise(resolve => { const s = require('net').createServer(); s.listen(0, '127.0.0.1', () => { const port = s.address().port; s.close(() => resolve(`http://127.0.0.1:${port}/serverinfo`)); }); });
}

(async () => {
  compile();
  const s4 = await server('127.0.0.1'), base = `http://127.0.0.1:${s4.address().port}`;
  const s6 = await server('::1'), base6 = `http://[::1]:${s6.address().port}`;
  const GS_OK = 0, GS_FAILED = -1, GS_UNREACHABLE = -7;
  try {
    // All asked at once: the fastest good answer wins without waiting for the slow ones.
    let r = await probe(8000, -1, [`${base}/200/1500/slow`, `${base}/200/300/fast`, `${base}/200/2000/slower`]);
    assert.deepStrictEqual([r.ret, r.winner, r.body], [GS_OK, 1, 'fast']);
    assert(r.elapsed < 1200, 'parallel, not one after the other: ' + r.elapsed + ' ms');

    // Every address fails: the answer comes after the slowest failure, not after the sum of them.
    r = await probe(8000, -1, [`${base}/500/800`, `${base}/404/800`, `${base}/close/800`]);
    assert.strictEqual(r.ret, GS_FAILED); assert.strictEqual(r.winner, -1);
    assert(r.elapsed < 1600, 'failures run together: ' + r.elapsed + ' ms (one after the other would be 2400)');

    // A quick failure does not hide a slower good answer.
    r = await probe(8000, -1, [`${base}/500/50`, `${base}/200/700/late`]);
    assert.deepStrictEqual([r.ret, r.winner, r.body], [GS_OK, 1, 'late']);

    // Nobody answers: the shared deadline ends it.
    r = await probe(1000, -1, [`${base}/hang/0`, `${base}/hang/0`]);
    assert.strictEqual(r.ret, GS_FAILED);
    assert(r.elapsed >= 900 && r.elapsed < 2500, 'deadline respected: ' + r.elapsed + ' ms');

    // Cancelled while waiting: returns soon after the cancel, as a failure.
    r = await probe(8000, 300, [`${base}/hang/0`, `${base}/hang/0`]);
    assert.strictEqual(r.ret, GS_FAILED);
    assert(r.elapsed < 1500, 'cancel is honoured: ' + r.elapsed + ' ms');

    // One address behaves like before; IPv6 literals still work; no address is a failure at once.
    r = await probe(8000, -1, [`${base}/200/10/one`]);
    assert.deepStrictEqual([r.ret, r.winner, r.body], [GS_OK, 0, 'one']);
    r = await probe(8000, -1, [`${base6}/200/10/six`, `${base}/hang/0`]);
    assert.deepStrictEqual([r.ret, r.winner, r.body], [GS_OK, 0, 'six']);
    r = await probe(8000, -1, []);
    assert.strictEqual(r.ret, GS_FAILED); assert(r.elapsed < 200);

    // Control: on the TV the ordinary blocking request is stuck on an address that never answers, far
    // beyond its own 2 s limit. This proves the probes really run with the TV's blocking sockets.
    r = await probe(2000, -1, ['blackhole'], 'control', 6000);
    assert.strictEqual(r.stuck, true, 'the TV-like blocking connect ignores the request limits');
    // A PC that is off: every address fails together after the 3 s connection limit, not one after
    // the other and not at the end of the whole deadline.
    r = await probe(20000, -1, ['blackhole', 'blackhole', 'blackhole'], 0, 15000);
    assert(!r.stuck, 'an address that never answers does not block the request');
    assert.strictEqual(r.ret, GS_UNREACHABLE, 'no address was reached: the PC is off');
    assert(r.elapsed >= 2500 && r.elapsed < 4500, 'all three gave up at the 3 s limit, together: ' + r.elapsed + ' ms');
    // An address that never answers does not delay one that answers.
    r = await probe(20000, -1, ['blackhole', `${base}/200/100/alive`], 0, 15000);
    assert.deepStrictEqual([r.ret, r.winner, r.body], [GS_OK, 1, 'alive']);
    assert(r.elapsed < 1500, 'answered without waiting for the dead address: ' + r.elapsed + ' ms');
    // The PC is reached at once but its secure conversation takes 4 s (the TV at a busy moment): it is
    // found, not given up at the 3 s limit, which is only for reaching it.
    const tls = await slowTls(4000);
    try {
      r = await probe(20000, -1, [tls.url], 0, 15000, {PROBE_PPK: tls.pin});
      assert.deepStrictEqual([r.ret, r.winner, r.body], [GS_OK, 0, 'secure'], 'a slow TLS handshake still answers');
      assert(r.elapsed >= 3900, 'it waited for the handshake: ' + r.elapsed + ' ms');
      // A dead address next to it still gives up at 3 s without holding the slow one back.
      r = await probe(20000, -1, ['blackhole', tls.url], 2, 15000, {PROBE_PPK: tls.pin});
      assert.deepStrictEqual([r.ret, r.winner, r.body], [GS_OK, 1, 'secure']);
      assert(r.elapsed < 6000, 'answered when the handshake finished: ' + r.elapsed + ' ms');
    } finally { tls.front.close(); }
    // Reached but no good answer (an error, a closed connection, no answer until the deadline): failed,
    // not unreachable, so the app can still check again (the PC may be closing a game session).
    r = await probe(8000, -1, [`${base}/500/50`, `${base}/close/50`]);
    assert.strictEqual(r.ret, GS_FAILED, 'reached: not unreachable');
    r = await probe(1000, -1, [`${base}/hang/0`]);
    assert.strictEqual(r.ret, GS_FAILED, 'reached, silent until the deadline: not unreachable');
    // A port that refuses the connection is not a reached PC either.
    r = await probe(8000, -1, [await closedPort(), 'blackhole'], 0, 15000);
    assert.strictEqual(r.ret, GS_UNREACHABLE);
    // Safety net: a TV that refuses a socket created non-blocking still gets answers (an ordinary socket,
    // as before), so a PC that is on is never reported unavailable because of the faster check.
    const refuse = {TV_REJECT_NONBLOCK: '1'};
    r = await probe(8000, -1, [`${base}/200/50/answer`], 0, 15000, refuse);
    assert.deepStrictEqual([r.ret, r.winner, r.body], [GS_OK, 0, 'answer'], 'the PC that is on is still found');
    r = await probe(8000, -1, [`${base}/500/50`, `${base}/200/100/second`, `${base}/200/20/internet`], 2, 15000, refuse);
    assert.deepStrictEqual([r.ret, r.winner, r.body], [GS_OK, 1, 'second'], 'local first, as before');
    // Cancelled while connecting: returns soon after the cancel.
    r = await probe(20000, 300, ['blackhole', 'blackhole'], 0, 15000);
    assert(!r.stuck); assert.strictEqual(r.ret, GS_FAILED);
    assert(r.elapsed < 1500, 'cancel is honoured while connecting: ' + r.elapsed + ' ms');

    // Local first: the internet address answers first, but the slower local answer wins.
    r = await probe(8000, -1, [`${base}/200/600/local`, `${base}/200/20/internet`], 1);
    assert.deepStrictEqual([r.ret, r.winner, r.body], [GS_OK, 0, 'local']);
    // With every local address failed, the kept internet answer wins as soon as the last one fails.
    r = await probe(8000, -1, [`${base}/500/400`, `${base}/close/300`, `${base}/200/20/internet`], 2);
    assert.deepStrictEqual([r.ret, r.winner, r.body], [GS_OK, 2, 'internet']);
    assert(r.elapsed < 1000, 'no extra wait after the local failures: ' + r.elapsed + ' ms');
    // The second local address may win too; order among local addresses is first answer.
    r = await probe(8000, -1, [`${base}/500/100`, `${base}/200/400/second`, `${base}/200/20/internet`], 2);
    assert.deepStrictEqual([r.ret, r.winner, r.body], [GS_OK, 1, 'second']);
    // A local address that never answers: at the deadline the kept internet answer still counts.
    r = await probe(1000, -1, [`${base}/hang/0`, `${base}/200/20/internet`], 1);
    assert.deepStrictEqual([r.ret, r.winner, r.body], [GS_OK, 1, 'internet']);
    assert(r.elapsed >= 900 && r.elapsed < 2500, 'kept until the deadline: ' + r.elapsed + ' ms');
    // Cancelled while an internet answer is kept: nothing is returned.
    r = await probe(8000, 300, [`${base}/hang/0`, `${base}/200/20/internet`], 1);
    assert.deepStrictEqual([r.ret, r.winner], [GS_FAILED, -1]);
    assert(r.elapsed < 1500, 'cancel is honoured: ' + r.elapsed + ' ms');
    // No preferred split (0, or every address preferred): the first good answer wins as before.
    r = await probe(8000, -1, [`${base}/200/600/a`, `${base}/200/20/b`], 2);
    assert.deepStrictEqual([r.ret, r.winner, r.body], [GS_OK, 1, 'b']);
  } finally {
    s4.close(); s6.close(); fs.rmSync(dir, {recursive: true, force: true});
  }
  console.log('http_first_response_test: addresses asked at once, first good answer wins, local addresses preferred, failures, deadline, cancel and IPv6 OK, with TV-like blocking sockets: dead addresses give up together at 3 s, slow TLS handshakes kept, unreachable told apart, safety net when non-blocking sockets are refused');
})().catch(error => { console.error(error); fs.rmSync(dir, {recursive: true, force: true}); process.exit(1); });
