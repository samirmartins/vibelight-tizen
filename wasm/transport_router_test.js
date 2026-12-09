'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const routerPath = path.resolve(__dirname, 'platform/transport-router.js');
assert(fs.existsSync(routerPath), 'transport-router.js must exist');

const html = fs.readFileSync(path.resolve(__dirname, 'index.html'), 'utf8');
assert(html.includes('id="transportBadge"'), 'index.html must include #transportBadge in #main-header');
assert(html.includes('id="webrtcVideo"'), 'index.html must include hidden #webrtcVideo element');
assert(html.includes('static/css/webrtc-ui.css'), 'index.html must link webrtc-ui.css');

function makeNode(id) {
  const attrs = {};
  const classes = new Set();
  return {
    id,
    hidden: true,
    textContent: '',
    dataset: {},
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return attrs[k]; },
    classList: {
      add: c => classes.add(c),
      remove: c => classes.delete(c),
      toggle: (c, f) => (f ? classes.add(c) : classes.delete(c)),
      contains: c => classes.has(c)
    }
  };
}

const badge = makeNode('transportBadge');
const badgeLabel = makeNode('transportBadgeLabel');
const video = makeNode('webrtcVideo');
const nodes = { transportBadge: badge, transportBadgeLabel: badgeLabel, webrtcVideo: video };

const ctx = {
  document: { getElementById: id => nodes[id] || null },
  console
};
vm.runInNewContext(fs.readFileSync(routerPath, 'utf8'), ctx);
const router = ctx.TransportRouter;

assert.strictEqual(router.current(), 'wasm', 'default transport is wasm');

// Single-transport WASM host: informative badge, not switchable
router.setHost({ id: 'h1', defaultTransport: 'wasm', canSwitch: false });
assert.strictEqual(badge.hidden, false);
assert.strictEqual(badge.getAttribute('data-transport'), 'wasm');
assert.strictEqual(badgeLabel.textContent, 'WASM');
assert.strictEqual(badge.classList.contains('transport-badge-switchable'), false);
assert.strictEqual(router.isWasmOnlySetting('framePacingSwitch'), true);
assert.strictEqual(router.isWasmOnlySetting('gameModeSwitch'), true);
assert.strictEqual(router.isWasmOnlySetting('jitterSlider'), true);
assert.strictEqual(router.isWasmOnlySetting('selectResolution'), false);

// Dual-sync host: switchable, teardown runs before switch
let tornDown = 0;
router.setHost({ id: 'h2', defaultTransport: 'wasm', canSwitch: true });
assert.strictEqual(badge.classList.contains('transport-badge-switchable'), true);
const switched = router.switchTo('webrtc', () => { tornDown++; });
assert.strictEqual(switched, true);
assert.strictEqual(tornDown, 1, 'teardown must execute before switching transport');
assert.strictEqual(router.current(), 'webrtc');
assert.strictEqual(badge.getAttribute('data-transport'), 'webrtc');
assert.strictEqual(badgeLabel.textContent, 'WebRTC');

// Clearing host hides badge and keeps video hidden
router.clearHost();
assert.strictEqual(badge.hidden, true);
assert.strictEqual(video.hidden, true);

console.log('transport_router_test: WASM default, dual switch teardown, Library badge and WASM-only settings guard PASS');
