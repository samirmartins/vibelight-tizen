'use strict';
// Fake of the native 'openUrlsFirstScoped' request for tests that answer per URL: every URL is asked at once,
// the first answer wins ("<index>\n<answer>"), and it fails with the last error (-100 when one address showed
// another key; -7, GS_UNREACHABLE, when no URL was even reached, i.e. every URL failed with -7) once every URL
// has failed, like libgamestream http_request_first. An answer from a URL after the first `preferred` ones is
// kept until every preferred URL has failed.
function firstAnswer(urls, answer, preferred) {
  const list = Array.from(urls), pending = [];
  const split = preferred > 0 && preferred < list.length ? preferred : list.length;
  let settled = false, cancelled = false, failures = 0, preferredFailures = 0, kept = null, mismatch = false, lastError = -1, reached = false;
  const promise = new Promise((resolve, reject) => {
    if (!list.length) { settled = true; reject(-1); return; }
    list.forEach((url, index) => {
      let request;
      try { request = answer(url); } catch (error) { request = Promise.reject(error); }
      pending.push(request);
      Promise.resolve(request).then(value => {
        if (settled || cancelled) return;
        if (index >= split && preferredFailures < split) { if (kept === null) kept = index + '\n' + value; return; }
        settled = true; resolve(index + '\n' + value);
      }, error => {
        if (settled || cancelled) return;
        if (error == -100) mismatch = true;
        if (error != -7) { reached = true; lastError = error; }
        if (index < split && ++preferredFailures === split && kept !== null) { settled = true; resolve(kept); return; }
        if (++failures === list.length) { settled = true; reject(mismatch ? -100 : reached ? lastError : '-7'); }
      });
    });
  });
  // Cancelling the request cancels what is still running for every address.
  promise.cancel = () => {
    cancelled = true;
    pending.forEach(request => { if (request && typeof request.cancel === 'function') request.cancel(); });
  };
  return promise;
}
// Lets a test keep answering per URL: c.sendMessage keeps the per-URL fake the test assigns and answers
// 'openUrlsFirstScoped' through it (each URL asked as an 'openUrlScoped' request with the same key and time).
function installFirstAnswer(c) {
  let perUrl, readBack;
  const wrapped = (name, args) => name === 'openUrlsFirstScoped' ?
    firstAnswer(args[0], url => perUrl('openUrlScoped', [url, args[1], false, args[2]]), args[3]) : perUrl(name, args);
  Object.defineProperty(c, 'sendMessage', {configurable: true, enumerable: true,
    // A test that saves c.sendMessage, loads messages.js (which defines its own) and restores the saved value
    // gets back the per-URL fake it saved.
    get() { readBack = perUrl; return perUrl ? wrapped : undefined; },
    set(fn) { perUrl = fn === wrapped ? readBack : fn; }});
}
module.exports = {firstAnswer, installFirstAnswer};
