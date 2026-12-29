'use strict';
const assert = require('assert');
const vm = require('vm');
const source = require('fs').readFileSync(__dirname + '/platform/index.js', 'utf8');
function section(start, end) {
  const i = source.indexOf(start), j = source.indexOf(end, i + 1);
  assert(i >= 0 && j > i, start);
  return source.slice(i, j);
}

let enabled, saved, visible;
const settings = {
  document: {querySelector: () => ({MaterialSwitch: {
    on() { enabled = true; }, off() { enabled = false; }
  }})},
  handleIpAddressFieldMode() { visible = enabled; },
  storeData(key, value) { if (key === 'ipAddressFieldMode') saved = value; }
};
for (const value of [undefined, false, true]) {
  enabled = visible = null;
  vm.runInNewContext(section("getPreferenceData('ipAddressFieldMode'", '\n  });') + '\n  });', {
    ...settings, getPreferenceData(key, cb) { cb({[key]: value}); }
  });
  assert.strictEqual(enabled, value !== false, 'respect saved IPv4 mode or default to numeric');
  assert.strictEqual(visible, enabled);
}
enabled = visible = false;
vm.runInNewContext(section('const defaultIpAddressFieldMode', 'const defaultSortAppsList'), settings);
assert.strictEqual(saved, true);
assert.strictEqual(enabled, true);
assert.strictEqual(visible, true);

const fields = {};
const dialog = {document: {
  createElement: () => ({}),
  getElementById(id) {
    return fields[id] ||= {options: [], appendChild(option) { this.options.push(option); }};
  }
}};
vm.runInNewContext(section('function populateSelectFields', 'function filterUnsupportedResolutions'), dialog);
for (let i = 0; i < 20; i++) dialog.initIpAddressFields();
for (const field of Object.values(fields)) {
  assert.strictEqual(field.options.length, 256);
  assert.strictEqual(field.options.filter(o => o.selected).length, 1);
}
