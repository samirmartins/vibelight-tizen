'use strict';
const assert = require('assert'), fs = require('fs'), vm = require('vm');
const html = fs.readFileSync('wasm/index.html', 'utf8');
const scripts = [...html.matchAll(/src="(platform\/controller-(?:rules|mapping|tuning|profiles)\.js)"/g)];
assert.strictEqual(scripts.length, 4);

module.exports = function loadProfiles(context) {
  for (const [, file] of scripts) {
    vm.runInContext(fs.readFileSync('wasm/' + file, 'utf8'), context, {filename: file});
  }
};
