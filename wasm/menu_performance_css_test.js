'use strict';
// Menu D-pad cost (PLANO_5.0.2 section 7). menu-performance.css only tells the browser how to draw what already exists:
// covers and the big cover on their own layers (a focus change never redraws or re-decodes a cover), composited
// scrolling for the Library containers that scroll, and no paint-heavy transitions on a focus change.
// It never changes a color, a size or a position, so the menus look exactly the same.
const assert = require('assert'), fs = require('fs');
const css = fs.readFileSync('wasm/static/css/menu-performance.css', 'utf8');
const html = fs.readFileSync('wasm/index.html', 'utf8');
const bare = css.replace(/\/\*[\s\S]*?\*\//g, '');

const links = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map(m => m[1]);
const at = href => links.indexOf('static/css/' + href);
assert.strictEqual(links.filter(href => href === 'static/css/menu-performance.css').length, 1, 'linked once');
for (const base of ['material.min.css', 'style.css', 'console-library.css', 'settings-experience.css'])
  assert(at('menu-performance.css') > at(base), 'loaded after ' + base + ', so its transitions win by order');
assert.strictEqual(links[links.length - 1], 'static/css/themes.css', 'themes.css stays the last stylesheet');

assert(!/@|url\(/.test(bare), 'no at-rules or assets');
const rules = [...bare.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({
  selectors: m[1].split(',').map(s => s.trim()),
  declarations: m[2].split(';').map(d => d.trim()).filter(Boolean).map(d => [d.slice(0, d.indexOf(':')).trim(), d.slice(d.indexOf(':') + 1).trim()])
}));
assert.strictEqual((bare.match(/\{/g) || []).length, rules.length, 'every block parsed');
for (const rule of rules) for (const [property, value] of rule.declarations) {
  assert(['will-change', 'transition', 'transition-property'].includes(property), 'drawing hints only: ' + property);
  if (property === 'will-change') assert(['transform', 'scroll-position'].includes(value), 'will-change: ' + value);
  if (property === 'transition') assert.strictEqual(value, 'none', 'a transition is removed, never added');
  if (property === 'transition-property') assert.strictEqual(value, 'transform', 'only the composited scale keeps animating');
}
const declared = (selector, property, value) => rules.some(rule => rule.selectors.includes(selector) &&
  rule.declarations.some(([p, v]) => p === property && v === value));

// Covers and the big cover: their own layers.
assert(declared('.console-library .console-card img', 'will-change', 'transform'), 'card covers on their own layers');
assert(declared('.console-library .console-hero-art', 'will-change', 'transform'), 'the big cover on its own layer');
// The three layouts whose games scroll inside a container (Grid scrolls the page, which is always composited).
for (const layout of ['dashboard-tiles', 'showcase-rail', 'carousel'])
  assert(declared('html[data-library-layout="' + layout + '"] .console-library #game-grid', 'will-change', 'scroll-position'), layout + ' scrolls on the compositor');
// PCs: the focused card's 200 ms scale stays; its outline, corners and shadow change at once instead of repainting 12 frames.
for (const selector of ['#host-grid .mdl-card', '.host-menu']) assert(declared(selector, 'transition-property', 'transform'), selector);
// Dialog and Settings buttons: the focus color and halo change at once instead of fading over 200 ms.
assert(declared('.mdl-button', 'transition', 'none'), 'Material buttons');
assert(declared('.mdl-switch', 'transition', 'none'), 'Material switches (their thumb keeps its toggle animation)');

console.log('menu_performance_css_test: covers on own layers, composited Library scrolling, no paint transitions on focus, look unchanged PASS');
