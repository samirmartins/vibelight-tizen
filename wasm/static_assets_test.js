'use strict';
// Every shipped file under wasm/static/{res,css,js,fonts} must be named by the page, a stylesheet, the app code,
// the native sources, the build files or the artwork attribution. Files that nothing names only add weight to the
// widget, so a new one has to be used or explained here. Tests and fixtures do not count as use.
const fs = require('fs'), path = require('path'), assert = require('assert');

function filesUnder(directory) {
  return fs.readdirSync(directory, {withFileTypes: true}).flatMap(entry => {
    const full = path.join(directory, entry.name);
    return entry.isDirectory() ? filesUnder(full) : [full];
  });
}
const isTestFile = file => /(?:^|\/)(?:fixtures\/|[^/]*_test\.[a-z]+$)/.test(file);
const sources = ['wasm', 'build-tools'].flatMap(filesUnder)
  .filter(file => /\.(?:html|css|js|cjs|mjs|cpp|hpp|h|c|txt|py|sh)$/.test(file) && !file.startsWith('wasm/static/js/') && !isTestFile(file))
  .concat(['CMakeLists.txt', 'docs/images/ATTRIBUTION.md']);
const corpus = sources.map(file => fs.readFileSync(file, 'utf8')).join('\n');

// A path built at run time ('static/res/flags/' + code + '.svg') is a use of that whole directory.
const escape = value => value.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const builtPaths = directory => new RegExp('[\'"`]' + escape(directory) + '/[\'"`]').test(corpus);

const unreferenced = [];
for (const root of ['res', 'css', 'js', 'fonts']) {
  for (const file of filesUnder('wasm/static/' + root)) {
    const name = path.basename(file), directory = path.dirname(file).replace(/^wasm\//, '');
    // Project-wide legal notices are widget resources rather than UI art.
    // Only exact copies of these two canonical license/attribution files qualify.
    const legal={'vibelight-license.txt':'LICENSE','vibelight-third-party-notices.txt':'THIRD_PARTY_NOTICES_WEBRTC.md'}[name];
    if(directory==='static/res'&&legal) {
      assert(fs.readFileSync(file).equals(fs.readFileSync(legal)),file+' must match the canonical notice');
      continue;
    }
    // A license notice stays only next to the artwork it covers.
    const notice = /^(.*)-(?:LICENSE|NOTICE)\.txt$/.exec(name);
    if (notice) {
      const covered = name === 'controller-art-NOTICE.txt'
        ? ['controller-xbox.png', 'controller-ps5.png', 'controller-switch.png'] : fs.readdirSync(path.dirname(file)).filter(other => other.startsWith(notice[1] + '.'));
      if (!covered.length || !covered.every(other => fs.existsSync(path.join(path.dirname(file), other)))) unreferenced.push(file + ' (notice without its artwork)');
      continue;
    }
    if (!corpus.includes(name) && !builtPaths(directory)) unreferenced.push(file);
  }
}
assert.deepStrictEqual(unreferenced, [], 'shipped files that nothing names:\n  ' + unreferenced.join('\n  '));

// Files removed because the app, the pages and the build never named them; they must not come back unused.
for (const gone of ['wasm/static/res/controller-dualsense.png', 'wasm/static/res/controller-dualsense-LICENSE.txt',
  'wasm/static/res/vibelight-logo.png', 'docs/images/moonlight-logo.png']) {
  assert(!fs.existsSync(gone), gone + ' was removed as unused');
}
// The artwork that the controller menu really shows is still shipped and still named.
for (const art of ['controller-xbox.png', 'controller-ps5.png', 'controller-switch.png', 'vibelight-mark.png', 'vibelight-splash.png']) {
  assert(fs.existsSync('wasm/static/res/' + art) && corpus.includes(art), art + ' stays shipped and named');
}
console.log('static_assets_test: every shipped asset is named by the app, build or attribution; removed files stay removed PASS');
