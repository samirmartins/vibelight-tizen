'use strict';
const cp = require('child_process'), assert = require('assert');
function run(code, timeout = 3000) {
  return cp.spawnSync(process.execPath, ['--unhandled-rejections=strict', '--require', './build-tools/test-process.cjs', '-e', code],
    {encoding: 'utf8', timeout, env: {...process.env, ML_TEST_NAME: 'fixture'}});
}
assert.strictEqual(run("console.log('fixture: complete')").status, 0);
assert.notStrictEqual(run("(async()=>{await new Promise(()=>{});console.log('fixture: complete')})()").status, 0);
assert.notStrictEqual(run("process.exit(0)").status, 0);
assert.notStrictEqual(run("Promise.reject(Error('fixture failure'))").status, 0);
const stuck = run('setInterval(()=>{},10)', 100);
assert(stuck.error && stuck.error.code === 'ETIMEDOUT');
// The runner pre-checks exactly the history references the tests compare with.
const fs = require('fs');
const runner = fs.readFileSync('build-tools/run-tests.sh', 'utf8').match(/for reference in ([^;]+); do/);
assert(runner, 'history reference list in run-tests.sh');
const used = new Set();
for (const file of fs.readdirSync('wasm').filter(name => name.endsWith('_test.js'))) {
  const text = fs.readFileSync('wasm/' + file, 'utf8');
  for (const match of text.matchAll(/'(v[0-9]+\.[0-9]+\.[0-9]+|[0-9a-f]{7,40}):/g)) used.add(match[1]);
  for (const match of text.matchAll(/(?:BASE|reference) ?= ?'(v[0-9.]+|[0-9a-f]{7,40})'/g)) used.add(match[1]);
}
assert.deepStrictEqual(runner[1].trim().split(/\s+/).sort(), [...used].sort(), 'run-tests.sh history references match the tests');
// Tests are independent: shared setup lives in wasm/fixtures/, never inside
// another test file (no require of, or source slicing from, another *_test.js).
for (const file of fs.readdirSync('wasm').filter(name => name.endsWith('_test.js'))) {
  const text = fs.readFileSync('wasm/' + file, 'utf8');
  const others = [...text.matchAll(/['"](?:\.\/|wasm\/)([a-z0-9_]+_test\.js)['"]/g)].map(m => m[1]).filter(name => name !== file);
  assert.deepStrictEqual(others, [], file + ' uses another test file instead of a fixture');
}
// A missing integration backend is never reported as a complete acceptance run.
const isolatedEnv={...process.env};delete isolatedEnv.VL_HARNESS;delete isolatedEnv.VL_GATEWAY_PORT;
for(const flag of ['--require-harness','--require-gateway']){
  const gate=cp.spawnSync('bash',['build-tools/run-webrtc-tests.sh',flag],{encoding:'utf8',env:isolatedEnv,timeout:3000});
  assert.notStrictEqual(gate.status,0);
  assert.match(gate.stderr,/Required .* is not configured/);
}
console.log('test_runner_test: completion, unfinished promises, early exit, rejection, timeout, history reference list and independent tests OK');
