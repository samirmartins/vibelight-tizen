'use strict';
// The setting "When the PC is off": one button that cycles Ask -> Wake and play -> Just try to
// play, saved at once, shown on load, back to Ask with the other defaults. Production module,
// markup, navigation list and index.js wiring.
const assert = require('assert'), fs = require('fs'), vm = require('vm');
const loadIndexApp = require('./fixtures/index-app.cjs'), {load: loadNavigation} = require('./fixtures/navigation-fixture.cjs');
const context = vm.createContext({String});
vm.runInContext(fs.readFileSync('wasm/platform/wake-and-play.js', 'utf8'), context);
const api = context.WakeAndPlay;
const store = (initial = {}, broken = false) => {
  const data = Object.assign({}, initial);
  return {getItem: k => { if (broken) throw Error('x'); return k in data ? data[k] : null; }, setItem: (k, v) => { if (broken) throw Error('x'); data[k] = String(v); }, data};
};

// Labels for each choice.
assert.strictEqual(api.choiceLabel('ask'), 'Ask');
assert.strictEqual(api.choiceLabel('wake'), 'Wake and play');
assert.strictEqual(api.choiceLabel('never'), 'Try to play anyway');
assert.strictEqual(api.choiceLabel('bogus'), 'Ask');

// Shown on load from what is stored (Ask when nothing valid).
let button = {textContent: ''}, storage = store();
api.show(button, storage); assert.strictEqual(button.textContent, 'Ask');
api.show(button, store({[api.KEY]: 'never'})); assert.strictEqual(button.textContent, 'Try to play anyway');
api.show(button, store({[api.KEY]: 'junk'})); assert.strictEqual(button.textContent, 'Ask');

// Each press moves to the next choice, saves it and shows it.
api.show(button, storage);
api.cycle(button, storage); assert.strictEqual(button.textContent, 'Wake and play'); assert.strictEqual(storage.data[api.KEY], 'wake');
api.cycle(button, storage); assert.strictEqual(button.textContent, 'Try to play anyway'); assert.strictEqual(storage.data[api.KEY], 'never');
api.cycle(button, storage); assert.strictEqual(button.textContent, 'Ask'); assert.strictEqual(storage.data[api.KEY], 'ask');

// Restoring defaults goes back to Ask.
api.cycle(button, storage); api.reset(button, storage);
assert.strictEqual(button.textContent, 'Ask'); assert.strictEqual(api.policy(storage), 'ask');

// A blocked storage never throws and the button still shows what is in effect (Ask).
const broken = store({}, true); button = {textContent: ''};
api.show(button, broken); api.cycle(button, broken); api.reset(button, broken);
assert.strictEqual(button.textContent, 'Ask');
api.show(null, storage); api.cycle(null, storage); api.reset(undefined, storage); // no button: no crash

// The page: one button in the Library section, reachable with the remote, wired at start-up.
const html = fs.readFileSync('wasm/index.html', 'utf8');
assert.strictEqual(html.split('id="wakePlayPolicyBtn"').length - 1, 1);
const library = html.slice(html.indexOf('>Library</h2>'), html.indexOf('>Maintenance</h2>'));
assert(library.includes('id="wakePlayPolicyBtn"'), 'in the Library settings section');
assert(/<button type="button" id="wakePlayPolicyBtn" class="mdl-button mdl-js-button mdl-js-ripple-effect">Ask<\/button>/.test(html));
assert(/<label>When the PC is off<\/label>/.test(library));
const hostList = loadNavigation().views.HostSettings.view.func();
assert(hostList.indexOf('sortAppsListBtn') >= 0 && hostList.indexOf('sortAppsListBtn') < hostList.indexOf('wakePlayPolicyBtn') &&
  hostList.indexOf('wakePlayPolicyBtn') < hostList.indexOf('removeAllProfilesBtn'), 'right after the sort option, before the maintenance buttons');
{
  // The real start-up wiring: the stored choice is shown, and a press cycles it.
  const log = [], button = {id: 'wakePlayPolicyBtn'};
  const WakeAndPlay = {show(element, storage) { log.push(['show', element, storage]); }, cycle(element, storage) { log.push(['cycle', element, storage]); }};
  const storage = {};
  const {handlers} = loadIndexApp.attachListeners({WakeAndPlay, localStorage: storage, document: {getElementById: id => id === 'wakePlayPolicyBtn' ? button : loadIndexApp.chain(), querySelector: () => ({style: {}})}});
  assert.deepStrictEqual(log, [['show', button, storage]], 'the stored choice is shown at start-up');
  handlers['#wakePlayPolicyBtn click']();
  assert.deepStrictEqual(log[1], ['cycle', button, storage], 'a press cycles the choice');
  // A missing module cannot stop the settings.
  assert.doesNotThrow(() => loadIndexApp.attachListeners());
  assert.doesNotThrow(() => loadIndexApp.restoreDefaults());
  // Restore defaults resets it.
  const resets = [];
  loadIndexApp.restoreDefaults({WakeAndPlay: {reset(element, store) { resets.push([element, store]); }}, localStorage: storage, document: {getElementById: id => id === 'wakePlayPolicyBtn' ? button : loadIndexApp.chain(), querySelector: () => ({MaterialSwitch: {on() {}, off() {}, disable() {}}})}});
  assert.deepStrictEqual(resets, [[button, storage]], 'restore defaults resets it');
}
console.log('wake_and_play_settings_test: OK');
