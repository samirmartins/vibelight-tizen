'use strict';
// Load the library dependencies in the same order as the TV. The input
// publisher (library-navigation) is loaded separately by navigation tests.
const fs = require('fs'), vm = require('vm');
const html = fs.readFileSync('wasm/index.html', 'utf8');
const files = [...html.matchAll(/src="(platform\/(?:stream-configuration|library-[\w-]+|console-library)\.js)"/g)]
  .map(match => match[1]).filter(file => file !== 'platform/library-navigation.js');
const scripts = files.map(file => ({file, source:fs.readFileSync('wasm/' + file, 'utf8')}));
exports.source = scripts.map(script => script.source).join('\n');
exports.load = function(context, override) {
  for (const {file, source} of scripts) {
    const code = override && file === 'platform/console-library.js' ? override : source;
    vm.runInContext(code, context, {filename:file});
  }
};
