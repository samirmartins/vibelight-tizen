'use strict';
// Settings pages: Left goes back to the categories (like Back), Right does nothing. The popup
// menus with a slider keep Left/Right for the value, and typing in a text field keeps Left for
// the cursor.
const assert = require('assert');
const {load, settingsPages} = require('./fixtures/navigation-fixture.cjs');

const pages = Object.keys(settingsPages());
assert.strictEqual(pages.length, 6);
for (const name of pages) {
  const f = load(), view = f.views[name];
  let backs = 0;
  view.back = () => { backs++; };
  view.left();
  assert.strictEqual(backs, 1, name + ': Left goes back');
  view.right();
  assert.strictEqual(backs, 1, name + ': Right does nothing');
  // A text field being edited keeps Left for the cursor.
  for (const type of ['text', 'search', 'url', 'tel', 'password', 'email', 'number']) {
    f.c.document.activeElement = {tagName: 'INPUT', type, readOnly: false};
    view.left();
    assert.strictEqual(backs, 1, name + ': Left stays in ' + type);
  }
  f.c.document.activeElement = {tagName: 'TEXTAREA'};
  view.left();
  assert.strictEqual(backs, 1, name + ': Left stays in a textarea');
  // A switch (checkbox input) is not text entry.
  f.c.document.activeElement = {tagName: 'INPUT', type: 'checkbox', readOnly: false};
  view.left();
  assert.strictEqual(backs, 2, name + ': Left still goes back from a switch');
  f.c.document.activeElement = {tagName: 'BUTTON'};
  view.left();
  assert.strictEqual(backs, 3, name + ': Left goes back from a button');
  f.c.document.activeElement = {tagName: 'INPUT', type: 'text', readOnly: true};
  view.left();
  assert.strictEqual(backs, 4, name + ': read-only text does not trap Left');
}
for (const [name, slider] of [['SelectBitrateMenu', 'bitrateSlider'], ['SelectAudioJitterMenu', 'jitterSlider']]) {
  const changes = [];
  const f = load({Event: class {constructor(type) { this.type = type; }},
    [slider]: {stepDown() { changes.push(-1); }, stepUp() { changes.push(1); },
      dispatchEvent(event) { changes.push(event.type); }}});
  f.views[name].left();
  f.views[name].right();
  assert.deepStrictEqual(changes, [-1, 'input', 1, 'input'], name + ' changes the value and emits input');
}
console.log('navigation_settings_left_test: Left returns to the categories from every settings page PASS');
