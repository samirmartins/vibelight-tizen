'use strict';
// The menu theme stylesheet (Midnight, Emerald and Prism). It may only recolor and round surfaces:
// nothing may move a box, load an asset, animate, filter, or paint what the stream and its video plane use.
const assert = require('assert'), fs = require('fs');
const css = fs.readFileSync('wasm/static/css/themes.css', 'utf8');
const html = fs.readFileSync('wasm/index.html', 'utf8');
const bare = css.replace(/\/\*[\s\S]*?\*\//g, '');

// The page loads it once, after every base sheet, so a theme rule can win by order as well as by specificity.
const links = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map(m => m[1]);
assert.strictEqual(links.filter(href => href === 'static/css/themes.css').length, 1, 'themes.css is linked once');
assert.strictEqual(links[links.length - 1], 'static/css/themes.css', 'themes.css is the last stylesheet');

// No at-rules, no assets, no effects.
assert(!/@/.test(bare), 'no @import, @media or @keyframes');
assert(!/url\(/.test(bare), 'no image or font is loaded');
assert(!/(?:^|[{;\s])(?:filter|backdrop-filter|transition|animation|transform|will-change)\s*:/.test(bare), 'no runtime effects');
assert.strictEqual((bare.match(/\{/g) || []).length, (bare.match(/\}/g) || []).length, 'balanced braces');

const rules = [...bare.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({
  selectors: m[1].split(',').map(s => s.trim()), declarations: m[2].split(';').map(d => d.trim()).filter(Boolean).map(d => {
    const at = d.indexOf(':'), value = d.slice(at + 1).trim();
    return {property: d.slice(0, at).trim(), important: /!important\s*$/.test(value), value};
  })
}));
assert(rules.length > 60, 'the sheet themes the whole menu: ' + rules.length + ' rules');

// Only color, gradient, radius and glow properties exist: no rule can change the size or position of anything.
const allowed = new Set(['background-color', 'background-image', 'background-size', 'background-position', 'background-repeat',
  'border-color', 'border-radius', 'box-shadow', 'color', 'outline-color']);
for (const rule of rules) {
  for (const {property} of rule.declarations) {
    assert(allowed.has(property) || /^--vl-[a-z-]+$/.test(property), property + ' is not a theme property (' + rule.selectors[0] + ')');
  }
}

// The classic theme has no rules; every selector belongs to one theme block or to the three styled themes.
const THEMES = ['midnight', 'emerald', 'prism'];
const NOT_CLASSIC = 'html[data-theme]:not([data-theme="classic"])';
for (const rule of rules) {
  for (const selector of rule.selectors) {
    const own = THEMES.some(id => selector === 'html[data-theme="' + id + '"]');
    assert(own || selector.startsWith(NOT_CLASSIC + ' ') || /^html\[data-theme\] #themeSwatch\[data-theme-swatch="(?:classic|midnight|emerald|prism)"\]$/.test(selector),
      'selector outside the theme scope: ' + selector);
  }
}

// Nothing paints html or body (the EMSS video plane shows through them during a stream), and the page ambient
// exists only while #main-content is not fullscreen. Stream surfaces are never styled.
for (const rule of rules) {
  for (const selector of rule.selectors) {
    const subject = selector.split(/\s+/).pop().replace(/\[[^\]]*\]|:[a-z-]+(?:\([^)]*\))?/g, '');
    if (subject === 'html' || subject === 'body') {
      assert(rule.declarations.every(d => d.property.startsWith('--vl-')), subject + ' only carries theme tokens');
    }
    if (selector.includes('#main-content')) assert(/#main-content:not\(\.fullscreen\)(?![\w-])/.test(selector), 'ambient is skipped while streaming: ' + selector);
  }
}
const withoutNot = bare.replace(/:not\(\.fullscreen\)/g, '');
assert(!/#(?:performance-stats|connection-warnings|wasm_module|listener|loadingSpinner|wasmSpinner)\b|\.fullscreen\b|\bcanvas\b|\bvideo\b/.test(withoutNot),
  'stream video plane and performance overlay are untouched');
const ambient = rules.filter(r => r.selectors.some(s => s.endsWith('#main-content:not(.fullscreen)')));
assert.strictEqual(ambient.length, 1, 'one ambient rule');
assert(ambient[0].declarations.some(d => d.property === 'background-image'), 'the ambient is a static gradient');

// The menu code writes header colors inline; the theme must still win there, and only there.
const header = rules.find(r => r.selectors.some(s => s.endsWith(' #main-header')));
for (const property of ['background-color', 'background-image', 'box-shadow']) {
  assert(header.declarations.find(d => d.property === property).important, 'header ' + property + ' beats the inline value');
}
for (const rule of rules) {
  if (rule === header) continue;
  for (const selector of rule.selectors) {
    for (const d of rule.declarations.filter(d => d.important)) {
      assert(/\.mdl-dialog|\.large-dialog|\.utility|\.guide-help|#continue|\.setting-option|\.diagnosis|\.mdl-switch/.test(selector) || /button/.test(selector),
        'only the base rules that already use !important are overridden with it: ' + selector);
    }
  }
}

// Each theme defines a full set of tokens with its own look, not a recolor of one palette.
const TOKENS = ['--vl-bg', '--vl-ambient', '--vl-header-color', '--vl-header-image', '--vl-header-size', '--vl-header-position',
  '--vl-header-repeat', '--vl-header-line', '--vl-surface-color', '--vl-surface-image', '--vl-hero-image', '--vl-hero-size',
  '--vl-hero-position', '--vl-hero-repeat', '--vl-control', '--vl-control-hover', '--vl-border', '--vl-glint', '--vl-text',
  '--vl-text-dim', '--vl-accent-text', '--vl-primary-color', '--vl-primary-image', '--vl-primary-border', '--vl-selected-color',
  '--vl-selected-image', '--vl-selected-border', '--vl-focus', '--vl-halo', '--vl-dialog', '--vl-dialog-shadow', '--vl-menu',
  '--vl-badge', '--vl-switch', '--vl-radius-card', '--vl-radius-control', '--vl-radius-pill'];
const blocks = {};
for (const id of THEMES) {
  const rule = rules.find(r => r.selectors.length === 1 && r.selectors[0] === 'html[data-theme="' + id + '"]');
  assert(rule, id + ' has its token block');
  blocks[id] = Object.fromEntries(rule.declarations.map(d => [d.property, d.value]));
  assert.deepStrictEqual(TOKENS.filter(t => !(t in blocks[id])), [], id + ' defines every token');
  assert.deepStrictEqual(Object.keys(blocks[id]).filter(t => !TOKENS.includes(t)), [], id + ' defines no unknown token');
}
assert(!rules.some(r => r.selectors.some(s => s.includes('data-theme="classic"') && !s.includes(':not('))), 'classic has no block');
const used = new Set([...bare.matchAll(/var\((--vl-[a-z-]+)\)/g)].map(m => m[1]));
assert.deepStrictEqual(TOKENS.filter(t => !used.has(t)), [], 'every token is used');
assert.deepStrictEqual([...used].filter(t => !TOKENS.includes(t)), [], 'every used token is defined');
for (const token of ['--vl-bg', '--vl-ambient', '--vl-surface-image', '--vl-primary-image', '--vl-focus', '--vl-halo', '--vl-dialog-shadow', '--vl-radius-card']) {
  const values = THEMES.map(id => blocks[id][token]);
  assert.strictEqual(new Set(values).size, THEMES.length, token + ' differs per theme');
}
assert.strictEqual(blocks.midnight['--vl-radius-pill'], '999px');
assert.strictEqual(blocks.emerald['--vl-radius-pill'], blocks.emerald['--vl-radius-control'], 'Emerald keeps precise tiles, no pills');
assert(/#00d4f5/.test(blocks.prism['--vl-hero-image']) && /#ff3b4e/.test(blocks.prism['--vl-hero-image']), 'Prism hero carries the dual accent');
assert(/#47e65c/.test(blocks.emerald['--vl-hero-image']), 'Emerald hero carries the green accent bar');

// A TV is read from three meters: text and focus must stay legible on the surfaces they sit on.
function luminance(hex) {
  const channel = c => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
  const n = parseInt(hex.slice(1), 16);
  return 0.2126 * channel(n >> 16) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}
function contrast(a, b) { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); }
for (const id of THEMES) {
  const t = blocks[id];
  assert(contrast(t['--vl-text'], t['--vl-bg']) >= 7, id + ' text on page');
  assert(contrast(t['--vl-text'], t['--vl-surface-color']) >= 7, id + ' text on surface');
  assert(contrast(t['--vl-text-dim'], t['--vl-surface-color']) >= 4.5, id + ' dim text on surface');
  assert(contrast(t['--vl-text-dim'], t['--vl-bg']) >= 4.5, id + ' dim text on page');
  assert(contrast(t['--vl-accent-text'], t['--vl-surface-color']) >= 4.5, id + ' accent text on surface');
  assert(contrast(t['--vl-text'], t['--vl-control']) >= 7, id + ' text on control');
  assert(contrast(t['--vl-text'], t['--vl-primary-color']) >= 3, id + ' text on primary action');
  assert(contrast(t['--vl-text'], t['--vl-selected-color']) >= 3, id + ' text on selection');
  assert(contrast(t['--vl-focus'], t['--vl-bg']) >= 7, id + ' focus ring on page');
  assert(contrast(t['--vl-focus'], t['--vl-surface-color']) >= 7, id + ' focus ring on surface');
}
// Cohesive coverage of danger cards, snackbar/tooltip, privacy banner, controller mapping dialog and legible Midnight badge.
assert(rules.some(r => r.selectors.some(s => s.includes('.settings-danger'))), 'danger settings keep distinct warning styling');
assert(rules.some(r => r.selectors.some(s => s.includes('.mdl-snackbar'))), 'snackbar follows the active theme');
assert(rules.some(r => r.selectors.some(s => s.includes('.mdl-tooltip'))), 'tooltip follows the active theme');
assert(rules.some(r => r.selectors.some(s => s.includes('.settings-privacy'))), 'privacy notice follows the active theme');
assert(rules.some(r => r.selectors.some(s => s.includes('#controllerMappingDialog'))), 'controller mapping dialog follows the active theme');
assert(rules.some(r => r.selectors.some(s => s.includes('#streamOverlayPanel'))), 'in-game menu follows the active theme');
assert(rules.some(r => r.selectors.some(s => s.includes('#streamStartupPanel'))), 'stream startup panel follows the active theme');
assert(rules.some(r => r.selectors.some(s => s.includes('#sp-save'))), 'stream profile primary button follows the active theme');
assert(rules.some(r => r.selectors.some(s => s.includes('.diagnosis-hints'))), 'diagnosis hints follow the active theme');
assert(rules.some(r => r.selectors.some(s => s.includes('.host-wake-hint'))), 'host wake hint follows the active theme');
assert(contrast('#ffffff', blocks.midnight['--vl-badge']) >= 7 && blocks.midnight['--vl-badge'] !== blocks.midnight['--vl-header-color'], 'Midnight card badge stands out on dark covers');

// Decoupled layouts under Classic palette + 2-column appearance picker styles.
const libCss = fs.readFileSync('wasm/static/css/console-library.css', 'utf8');
assert(libCss.includes('html[data-library-layout="showcase-rail"] #main-content:not(.fullscreen)') &&
  libCss.includes('html[data-library-layout="dashboard-tiles"] #main-content:not(.fullscreen)') &&
  libCss.includes('html[data-library-layout="carousel"] #main-content:not(.fullscreen)'),
  'non-classic layouts keep full-height main-content even under Classic palette');
assert(libCss.includes('var(--vl-border, #3e4759)'), 'console-library.css provides Classic fallback for --vl-border');
assert(libCss.includes('var(--vl-accent-text, #63e3f4)'), 'console-library.css provides Classic fallback for --vl-accent-text');
assert(libCss.includes('@media (max-height: 800px)') && libCss.includes('dashboard-tiles'),
  'console-library.css compacts Split sidebar on 720p viewports so all 4 action buttons stay visible');
const menuCss = fs.readFileSync('wasm/static/css/menu-i18n.css', 'utf8');
assert(menuCss.includes('grid-template-columns: 1fr 1fr'), '#themeMenu uses a 2-column grid for Layout and Colors');
assert(menuCss.includes('.theme-menu-heading'), 'menu-i18n.css styles column headings in #themeMenu');
assert(rules.some(r => r.selectors.some(s => s.includes('.theme-menu-heading'))), 'themes.css themes .theme-menu-heading');

console.log('theme_styles_test: three modern themes, color-only rules, classic and stream surfaces untouched, contrast PASS');
