'use strict';
// Several addresses of one PC are asked at the same time and the first good answer wins (production
// libgamestream/http.c with the real libcurl against loopback servers). Before, each address was asked
// after the previous one had failed, so a PC that was off took the sum of all the waits.
// The first `preferred` addresses (the local ones) come first: an answer from a later address (the
// PC's internet address) is kept until every preferred one has failed, so a local answer always wins.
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
#include <curl/curl.h>
#include <openssl/ssl.h>
#include "http.h"
#include "errors.h"
X509 *g_Cert = NULL; EVP_PKEY *g_PrivateKey = NULL;
static int cancelled = 0; static int cancel_after_ms = -1;
static void* canceller(void* arg) { (void)arg; usleep(cancel_after_ms * 1000); __atomic_store_n(&cancelled, 1, __ATOMIC_RELAXED); return NULL; }
static long now_ms(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1000 + t.tv_nsec / 1000000; }
int main(int argc, char** argv) {
  int timeout = atoi(argv[1]); cancel_after_ms = atoi(argv[2]); int preferred = atoi(argv[3]);
  curl_global_init(CURL_GLOBAL_ALL);
  pthread_t thread; if (cancel_after_ms >= 0) pthread_create(&thread, NULL, canceller, NULL);
  PHTTP_DATA data = http_create_data(); int winner = -2;
  long start = now_ms();
  int ret = http_request_first((const char* const*)(argv + 4), argc - 4, preferred, NULL, data, timeout, &cancelled, &winner);
  long elapsed = now_ms() - start;
  if (cancel_after_ms >= 0) pthread_join(thread, NULL);
  printf("%d %d %ld %.*s\\n", ret, winner, elapsed, (int)data->size, data->memory ? data->memory : "");
  http_free_data(data); curl_global_cleanup(); return 0;
}`);

function compile() {
  cp.execFileSync('gcc', ['-std=gnu11', '-O1', '-g', '-fsanitize=' + (process.env.ML_NATIVE_SANITIZERS || 'address,undefined'), '-pthread',
    '-Ilibgamestream', main, 'libgamestream/http.c', '-o', bin, '-lcurl', '-lssl', '-lcrypto'], {stdio: 'inherit'});
}
// A loopback server whose answer (status, delay or a hang) is chosen per path.
function server(host) {
  return new Promise(resolve => {
    const s = http.createServer((req, res) => {
      const [, kind, ms, body] = req.url.split('/');
      if (kind === 'hang') return; // never answers
      setTimeout(() => {
        if (kind === 'close') { req.socket.destroy(); return; }
        res.writeHead(Number(kind)); res.end(body || '');
      }, Number(ms));
    });
    s.listen(0, host, () => resolve(s));
  });
}
function probe(timeout, cancelAfter, urls, preferred = 0) {
  return new Promise((resolve, reject) => cp.execFile(bin, [String(timeout), String(cancelAfter), String(preferred), ...urls], (error, stdout) => {
    if (error) return reject(error);
    const [ret, winner, elapsed, ...body] = stdout.trim().split('\n').pop().split(' '); // the library also logs a line
    resolve({ret: Number(ret), winner: Number(winner), elapsed: Number(elapsed), body: body.join(' ')});
  }));
}

(async () => {
  compile();
  const s4 = await server('127.0.0.1'), base = `http://127.0.0.1:${s4.address().port}`;
  const s6 = await server('::1'), base6 = `http://[::1]:${s6.address().port}`;
  const GS_OK = 0, GS_FAILED = -1;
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
  console.log('http_first_response_test: addresses asked at once, first good answer wins, local addresses preferred, failures, deadline, cancel and IPv6 OK');
})().catch(error => { console.error(error); fs.rmSync(dir, {recursive: true, force: true}); process.exit(1); });
