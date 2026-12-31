'use strict';
// The production startGame with profiles: no profile starts exactly like v4.0.4,
// a profile changes only its own fields and Play/Resume share the same values.
const assert = require('assert'), fs = require('fs'), vm = require('vm'), cp = require('child_process');
const prelude = fs.readFileSync('wasm/fixtures/app-lifecycle-prelude.js', 'utf8');
const profilesSource = ['stream-profiles.js', 'stream-profile-menu.js']
  .map(file => fs.readFileSync('wasm/platform/' + file, 'utf8')).join('\n');
const released = cp.execFileSync('git', ['cat-file', 'blob', 'v4.0.4:wasm/platform/index.js'], {encoding: 'utf8'});
const h = {require, console};
vm.createContext(h);
vm.runInContext(prelude + '\nglobalThis.make=fixture;globalThis.launch=realLauncher;', h);
const http = {sendMessage(kind, [url]) {
  assert.strictEqual(kind, 'openUrl');
  return new URL(url);
}};
vm.runInNewContext(fs.readFileSync('wasm/static/js/utils.js', 'utf8'), http);
const pc = Object.assign(Object.create(http.NvHTTP.prototype), {
  _baseUrlHttps: 'https://example.test', _buildUidStr: () => 'uniqueid=fixture'
});

// Fixture globals: 1080p60, 30 Mbps, H.264, SDR, stereo (see realLauncher).
async function run(options = {}) {
  const f = h.make(), resume = !!options.resume;
  const r = h.launch(f, 'none', resume, options.source, options.audio);
  const c = f.c, launches = [], refresh = [], diagnostics = [], notices = [], stages = [];
  if (options.platform) {
    c.platformVer = options.platform;
    const query = c.$;
    c.$ = selector => {
      const node = query(selector);
      if (selector === '#gameModeSwitch') node.hasClass = () => true;
      return node;
    };
    c.$.parseXML = query.parseXML;
  }
  c.StreamStartup = {begin() {}, finish() {}, cover() {}, native() {}, active: () => true, failure: () => '',
    stage: text => stages.push(text)};
  c.maxSupportedWidth = options.maxWidth || 3840;
  c.getDisplayRefreshRateX100 = rate => { refresh.push(rate); return 6000; };
  c.SessionDiagnostics.configure = value => diagnostics.push(value);
  c.snackbarLog = c.snackbarLogLong = text => notices.push(text);
  for (const method of ['launchApp', 'resumeApp']) {
    const base = f.host[method];
    f.host[method] = (...args) => {
      assert.strictEqual(method, resume ? 'resumeApp' : 'launchApp');
      launches.push(args);
      return base();
    };
  }
  if (options.stored !== undefined) c.localStorage.setItem('vibelight.stream-profiles.v1', options.stored);
  let api = null;
  if (options.profiles !== false) {
    vm.runInContext(profilesSource, c);
    api = c.StreamProfiles;
    for (const [uid, entry] of Object.entries(options.profiles || {})) {
      if (entry.host) assert(api.setHost(uid, entry.host));
      for (const [id, profile] of Object.entries(entry.games || {})) assert(api.setGame(uid, Number(id), profile));
    }
  }
  if (options.settings) c.currentStreamSettings = () => options.settings;
  if (options.display !== undefined) {
    vm.runInContext(fs.readFileSync('wasm/platform/high-refresh.js', 'utf8'), c);
    c.window._mlDisplayRefreshX100 = options.display;
  }
  const timersBefore = f.timers.size;
  c.startGame(f.host, 2);
  await f.flush();
  const requests = r.calls.filter(x => x && x.kind === 'startRequest');
  assert.strictEqual(requests.length, 1, 'one stream request per launch');
  assert.strictEqual(launches.length, 1, 'one host request per launch');
  assert.strictEqual(r.calls.filter(x => x === (resume ? 'resume' : 'launch')).length, 1);
  const start = requests[0];
  // Each run has its own VM realm; compare plain copies.
  const plain = value => JSON.parse(JSON.stringify(value === undefined ? null : value, (key, item) => item === undefined ? '<undefined>' : item));
  return {args: plain(start.args), launches: plain(launches), refresh: plain(refresh), diagnostics: plain(diagnostics),
    notices: plain(notices), stages: plain(stages), timersAdded: f.timers.size - timersBefore, api};
}
const A = {width: 2, height: 3, fps: 4, bitrate: 5, audio: 16, codec: 19, hdr: 20};

(async () => {
  // Run the last pre-adapter launcher with identical input, including layered profiles.
  const previous = cp.execFileSync('git', ['cat-file', 'blob', 'e935b3b:wasm/platform/index.js'], {encoding: 'utf8'});
  for (const resume of [false, true]) for (const audio of ['Stereo', '51Surround', '71Surround']) {
    const options = {resume, profiles: {'fixture-pc': {
      host: {resolution:'1280:720', bitrate:22.5, codec:'HEVC'},
      games: {2:{audio, hdr:true, frameRate:'30', bitrate:41.5}}
    }}};
    const before = await run({...options, source:previous}), after = await run(options);
    assert.strictEqual(after.args.length, 26);
    for (const name of ['args', 'launches', 'diagnostics', 'refresh', 'stages'])
      assert.deepStrictEqual(after[name], before[name], name + ' ' + audio + ' resume=' + resume);
  }
  // A stale global combination must obey the same H.264 constraint as a profile.
  for (const resume of [false, true]) {
    const settings = Object.freeze({resolution:'1920:1080', frameRate:'120', codec:'H264', hdr:true,
      bitrate:32.5, audio:'71Surround'});
    const result = await run({resume, settings, display:6000});
    const host = result.launches[0].slice(resume ? 0 : 1);
    assert.strictEqual(host[0], '1920x1080x60');
    assert.strictEqual(host[4], 0, 'H.264 host request is SDR');
    assert.strictEqual(result.args[A.hdr], 0);
    assert.strictEqual(result.args[A.fps], '60');
    assert.strictEqual(result.args[A.bitrate], '32500');
    assert.strictEqual(result.diagnostics[0].config.hdr, false);
    assert.strictEqual(result.diagnostics[0].config.bitrate, 32.5);
    assert.strictEqual(result.diagnostics[0].config.audio, '71Surround');
  }
  // A stale checked switch must not bypass the platform restriction.
  for (const resume of [false, true]) for (const platform of ['5.5', '6.0', '9.0']) {
    const result = await run({resume, platform});
    assert.strictEqual(result.args[22], platform === '5.5' ? 0 : 1, 'decoder mode on ' + platform);
    assert.strictEqual(result.diagnostics[0].config.gameMode, platform !== '5.5');
  }
  // Exercise the actual HTTP serializer after resolving all three preference layers.
  const mismatches = [];
  for (const resume of [false, true]) {
    const method = resume ? 'resumeApp' : 'launchApp';
    const baseline = await run({resume, source: released, profiles: false});
    const stereo = pc[method](...baseline.launches[0]);
    for (const [audio, info] of [['Stereo', 0x00030002], ['51Surround', 0x003f0006], ['71Surround', 0x063f0008]]) {
      const other = audio === '51Surround' ? '71Surround' : '51Surround';
      for (const [layer, options] of Object.entries({
        global: {audio},
        pc: {audio: other, profiles: {'fixture-pc': {host: {audio}}}},
        game: {audio: other, profiles: {'fixture-pc': {host: {audio: other}, games: {2: {audio}}}}}
      })) {
        const result = await run({resume, ...options});
        const url = pc[method](...result.launches[0]);
        assert.strictEqual(result.args[A.audio], audio);
        assert.strictEqual(result.diagnostics[0].config.audio, audio);
        assert.deepStrictEqual(result.args, baseline.args.map((v, i) => i === A.audio ? audio : v));
        if (url.searchParams.get('surroundAudioInfo') !== String(info)) mismatches.push([url.pathname, layer, audio]);
        url.searchParams.set('surroundAudioInfo', String(0x00030002));
        assert.strictEqual(url.href, stereo.href, 'only the channel layout may change');
      }
    }
  }
  assert.deepStrictEqual(mismatches, [], 'host and client must request the same audio layout');
  for (const resume of [false, true]) for (const audio of ['unknown', null]) {
    const invalid = await run({resume, audio});
    assert.strictEqual(invalid.args[A.audio], 'Stereo');
    assert.strictEqual(invalid.diagnostics[0].config.audio, 'Stereo');
    assert.strictEqual(invalid.launches[0][resume ? 6 : 7], 0x00030002);
  }

  // No profile (module absent, empty, or only another PC/game): identical to v4.0.4.
  for (const resume of [false, true]) {
    const baseline = await run({source: released, profiles: false, resume});
    for (const options of [{profiles: false}, {}, {profiles: {'other-pc': {host: {bitrate: 5}}}},
        {profiles: {'fixture-pc': {games: {9: {bitrate: 5}}}}}, {stored: 'not json'}]) {
      const result = await run({...options, resume});
      assert.strictEqual(result.launches[0][resume ? 6 : 7], 0x00030002, 'unprofiled stereo host request');
      assert.deepStrictEqual(result.args, baseline.args, 'startRequest matches v4.0.4');
      assert.deepStrictEqual(result.launches, baseline.launches, 'launch/resume request matches v4.0.4');
      assert.deepStrictEqual(result.refresh, baseline.refresh);
      assert.deepStrictEqual(result.diagnostics, baseline.diagnostics);
      // The messages are those of v4.0.4 except that they now end in three dots instead of the single ellipsis character.
      assert.deepStrictEqual(result.stages, JSON.parse(JSON.stringify(baseline.stages).replace(/…/g, '...')), 'startup messages match v4.0.4');
      assert.deepStrictEqual(result.notices, baseline.notices);
      assert.strictEqual(result.timersAdded, baseline.timersAdded, 'no extra timer');
    }
  }

  // A game profile changes exactly its fields, for Play and for Resume.
  const game = {resolution: '2560:1440', frameRate: '30', bitrate: 60, codec: 'HEVC', hdr: true, audio: '51Surround'};
  for (const resume of [false, true]) {
    const baseline = await run({source: released, profiles: false, resume});
    const result = await run({resume, profiles: {'fixture-pc': {games: {2: game}}}});
    assert.strictEqual(result.args[A.width], '2560');
    assert.strictEqual(result.args[A.height], '1440');
    assert.strictEqual(result.args[A.fps], '30');
    assert.strictEqual(result.args[A.bitrate], '60000');
    assert.strictEqual(result.args[A.codec], 'HEVC');
    assert.strictEqual(result.args[A.hdr], 1);
    assert.strictEqual(result.args[A.audio], '51Surround');
    // launchApp(appId, mode, optimize, key, keyId, hdr, ...) and resumeApp(mode, optimize, key, keyId, hdr, ...).
    const launch = result.launches[0], at = resume ? 0 : 1;
    if (!resume) assert.strictEqual(launch[0], 2);
    assert.strictEqual(launch[at], '2560x1440x30');
    assert.strictEqual(launch[at + 1], baseline.launches[0][at + 1], 'game optimization setting unchanged');
    assert.strictEqual(launch[at + 4], 1, 'host is asked for HDR');
    assert.deepStrictEqual(result.refresh, ['30'], 'the display reference follows the stream frame rate');
    // Everything else is identical to the unprofiled start.
    const same = baseline.args.map((value, index) => Object.values(A).includes(index) ? null : value);
    assert.deepStrictEqual(result.args.map((value, index) => Object.values(A).includes(index) ? null : value), same);
    assert.strictEqual(result.diagnostics[0].config.hdr, true);
    assert.strictEqual(result.diagnostics[0].config.bitrate, 60);
    assert.strictEqual(result.diagnostics[0].config.audio, '51Surround');
    assert.strictEqual(result.timersAdded, baseline.timersAdded);
    assert(result.stages.includes('Starting Example Game... · Game profile: 1440p · 30 FPS · 60 Mbps · HEVC · HDR on · 5.1 Surround Sound'),
      'the start shows the profile origin and its values: ' + JSON.stringify(result.stages));
    assert.strictEqual(result.stages.filter(text => /^Starting Example Game/.test(text)).length, 1);
  }

  // PC profile for every game; a game profile overrides it field by field.
  {
    const profiles = {'fixture-pc': {host: {resolution: '1280:720', bitrate: 12, audio: '71Surround'}, games: {2: {bitrate: 25}}}};
    const result = await run({profiles});
    assert.strictEqual(result.args[A.width], '1280');
    assert.strictEqual(result.args[A.height], '720');
    assert.strictEqual(result.args[A.bitrate], '25000', 'game bitrate wins');
    assert.strictEqual(result.args[A.audio], '71Surround', 'PC audio applies');
    assert.strictEqual(result.args[A.codec], 'H264', 'global codec fills the rest');
    assert.strictEqual(result.args[A.fps], '60');
    const hostOnly = await run({profiles: {'fixture-pc': {host: {bitrate: 12}}}});
    assert.strictEqual(hostOnly.args[A.bitrate], '12000');
    assert(hostOnly.stages.includes('Starting Example Game... · PC profile: 12 Mbps'), JSON.stringify(hostOnly.stages));
    assert(result.stages.includes('Starting Example Game... · Game profile: 720p · 25 Mbps · 7.1 Surround Sound'),
      'both layers contribute their fields: ' + JSON.stringify(result.stages));
  }

  // HDR needs HEVC or AV1: the stream starts in SDR and the player is told why.
  {
    const result = await run({profiles: {'fixture-pc': {games: {2: {hdr: true}}}}});
    assert.strictEqual(result.args[A.hdr], 0);
    assert.strictEqual(result.launches[0][5], 0, 'host is not asked for HDR');
    assert.strictEqual(result.diagnostics[0].config.hdr, false);
    assert(result.stages.some(text => text.includes('HDR off') && text.includes('HDR is off in this profile: it needs HEVC or AV1.')),
      'HDR fallback is announced in the start message: ' + JSON.stringify(result.stages));
  }

  // A resolution above the panel limit is ignored (global value used).
  {
    const result = await run({maxWidth: 1920, profiles: {'fixture-pc': {host: {resolution: '3840:2160', bitrate: 80}}}});
    assert.strictEqual(result.args[A.width], '1920');
    assert.strictEqual(result.args[A.height], '1080');
    assert.strictEqual(result.args[A.bitrate], '80000');
    assert(result.stages.some(text => text.includes('This TV cannot show the profile resolution')), JSON.stringify(result.stages));
  }
  console.log('stream_profiles_launch_test: v4.0.4-identical start without profile, game/PC priority, Play/Resume, HDR and panel rules, diagnosis config and no extra timers PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
