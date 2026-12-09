'use strict';
const fs = require('fs'), assert = require('assert');
const html = fs.readFileSync('wasm/index.html', 'utf8');
for (const file of ['docs/images/vibelight-code-mark.svg', 'docs/images/vibelight-code-logo.svg', 'docs/images/vibelight-readme-logo.svg', 'docs/images/vibelight-readme-logo-light.svg']) {
  const svg = fs.readFileSync(file, 'utf8');
  assert(!/<mask\b|\bmask=|<rect\b/.test(svg), 'transparent vector logo has no cutout or badge background');
  assert(svg.includes('<polygon') && svg.includes('<path'), 'Lunar Titanium mark geometry is present');
}
const iconSvg = fs.readFileSync('docs/images/vibelight-icon.svg', 'utf8');
assert(iconSvg.includes('<polygon') && iconSvg.includes('#38BDF8'), 'Lunar Titanium TV icon vector source is present');
assert(iconSvg.includes('>VIBELIGHT<'), 'TV launcher icon includes VIBELIGHT wordmark below mark');
assert(iconSvg.includes('translate(238, 198) scale(0.84) translate(-256, -256)'), 'TV launcher icon mark is horizontally centered above wordmark');
for (const markFile of ['docs/images/vibelight-code-mark.svg', 'wasm/static/res/vibelight-mark-midnight.svg', 'wasm/static/res/vibelight-mark-emerald.svg', 'wasm/static/res/vibelight-mark-prism.svg']) {
  assert(!fs.readFileSync(markFile, 'utf8').includes('VIBELIGHT'), 'header marks stay symbol-only: ' + markFile);
}
assert(html.indexOf('static/css/vibelight.css') > html.indexOf('static/css/controller-mapping.css'));
assert(!html.includes('>Moonlight') && !html.includes('Reload Moonlight'));
assert(html.includes('data-name="moonlight-tizen"'), 'internal identity is unchanged');
const css = fs.readFileSync('wasm/static/css/vibelight.css', 'utf8');
assert(!/[{;]\s*(?:filter|backdrop-filter|transition|animation|transform)\s*:/.test(css), 'no runtime effects added');
for (const rule of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
  assert(rule[1].split(',').every(s => s.trim() === '#header-logo' || s.trim().startsWith('#controllerMappingDialog')), 'only the approved mark and editor may be styled');
}
assert(!/#(?:performance-stats|connection-warnings)\b|\.fullscreen\b|\bcanvas\b|\bvideo\b/.test(css), 'stream surfaces and overlay are untouched');
assert(css.includes('background: #333846') && css.includes('background: #282c38'));
assert(fs.readFileSync('wasm/static/res/vibelight-splash.png').equals(fs.readFileSync('docs/images/vibelight-readme-logo.png')), 'startup artwork matches README');
console.log('branding_test: logo without cutout, internal identity, scoped CSS without runtime effects and matching splash PASS');
