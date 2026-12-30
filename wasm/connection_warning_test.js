'use strict';
// Compile the production dispatcher and delivery guard; the frontend is drained explicitly.
const fs = require('fs'), cp = require('child_process'), path = require('path'), assert = require('assert'), vm = require('vm');
const source = fs.readFileSync('wasm/connectionlistener.cpp', 'utf8');
const start = source.indexOf('// Runs on the browser thread');
const end = source.indexOf('CONNECTION_LISTENER_CALLBACKS', start);
assert(start > 0 && end > start);
const body = source.slice(start, end);
const callback = body.slice(body.indexOf('void MoonlightInstance::ClConnectionStatusUpdate'));
assert.doesNotMatch(callback, /PostToJs\(|\bemscripten_sync_run_in_main_runtime_thread\(/);
assert.match(callback, /emscripten_async_run_in_main_runtime_thread\(/);
const fixture = `
#include <atomic>
#include <cassert>
#include <cstdint>
#include <string>
#include <thread>
#include <vector>
#include <iostream>
constexpr int CONN_STATUS_OKAY = 0, CONN_STATUS_POOR = 1, EM_FUNC_SIG_VII = 7;
class MoonlightInstance {
  bool m_DisableWarningsEnabled = false;
  std::atomic<bool> m_ConnectionCancelled{false}, m_Running{true};
  std::atomic<uint32_t> m_SessionGeneration{1};
  bool IsCurrentSession(uint32_t g) const { return g == m_SessionGeneration.load(); }
  static void ApplyConnectionStatus(int, int);
  friend int main();
public:
  static void ClConnectionStatusUpdate(int);
};
MoonlightInstance* g_Instance = nullptr;
struct Pending { void (*callback)(int, int); int status, generation; };
std::vector<Pending> pending;
std::vector<std::string> messages;
const auto browserThread = std::this_thread::get_id();
void PostToJs(std::string text) {
  assert(std::this_thread::get_id() == browserThread);
  messages.push_back(text);
}
void emscripten_async_run_in_main_runtime_thread(int signature, void (*callback)(int, int), int status, int generation) {
  assert(signature == EM_FUNC_SIG_VII);
  pending.push_back({callback, status, generation});
}
${body}
void Queue(int status) {
  const auto before = messages.size();
  std::thread receiver([=] { MoonlightInstance::ClConnectionStatusUpdate(status); });
  receiver.join();
  assert(messages.size() == before); // The receive thread never waits for UI delivery.
}
void Drain() {
  auto tasks = std::move(pending); pending.clear();
  for (auto& task : tasks) task.callback(task.status, task.generation);
}
int main() {
  MoonlightInstance app; g_Instance = &app;
  const std::string poor = "WarningMsg: Video stream unstable. Check connection or settings.";
  const std::string okay = "NoWarningMsg: Connection to PC has been improved.";
  Queue(CONN_STATUS_POOR); Queue(CONN_STATUS_OKAY);
  assert(pending.size() == 2 && messages.empty()); Drain();
  assert(messages == std::vector<std::string>({poor, okay})); messages.clear();
  // Stop, cancel, changed session or disabled warnings invalidate queued work.
  Queue(CONN_STATUS_POOR); app.m_ConnectionCancelled = true; Drain(); assert(messages.empty());
  Queue(CONN_STATUS_POOR); assert(pending.empty()); app.m_ConnectionCancelled = false;
  Queue(CONN_STATUS_POOR); app.m_Running = false; Drain(); assert(messages.empty()); app.m_Running = true;
  Queue(CONN_STATUS_POOR); app.m_SessionGeneration++; Queue(CONN_STATUS_OKAY); Drain();
  assert(messages == std::vector<std::string>({okay})); messages.clear();
  Queue(CONN_STATUS_POOR); app.m_DisableWarningsEnabled = true; Drain(); assert(messages.empty());
  Queue(CONN_STATUS_POOR); assert(pending.empty()); app.m_DisableWarningsEnabled = false;
  Queue(99); assert(pending.empty());
  Queue(CONN_STATUS_POOR); g_Instance = nullptr; Drain(); assert(messages.empty());
  Queue(CONN_STATUS_POOR); assert(pending.empty()); g_Instance = &app;
  // Generation bit patterns survive the SDK's two signed scalar arguments.
  app.m_SessionGeneration = 0x80000001u; Queue(CONN_STATUS_POOR); Drain();
  assert(messages == std::vector<std::string>({poor})); messages.clear();
  for (int session = 0; session < 100; ++session) {
    Queue(CONN_STATUS_POOR); app.m_SessionGeneration++; Queue(CONN_STATUS_OKAY); Drain();
    assert(messages == std::vector<std::string>({okay})); messages.clear();
  }
  std::cout << "native warnings: approved wording, asynchronous FIFO and stop/session guards passed\\n";
}
`;
const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'moonlight-warning-test-'));
try {
  const file = path.join(tmp, 'test.cpp'), bin = path.join(tmp, 'test');
  fs.writeFileSync(file, fixture);
  cp.execFileSync('g++', ['-std=c++17', '-O1', '-g', '-pthread', '-fsanitize=address,undefined',
    '-fno-omit-frame-pointer', file, '-o', bin], {stdio: 'inherit'});
  cp.execFileSync(bin, [], {stdio: 'inherit', timeout: 10000});
} finally { fs.rmSync(tmp, {recursive: true, force: true}); }

// Run the complete production handler. Apart from the approved display text,
// termination cleanup, diagnostics, menu restoration and timing must match.
const messagesFile = 'wasm/platform/messages.js';
const oldMessages = cp.execFileSync('git', ['show', 'v3.4.7:' + messagesFile], {encoding: 'utf8'});
const newMessages = fs.readFileSync(messagesFile, 'utf8');
// The reviewed UI-only guard skips old focus restoration during a new launch.
// stream_return_test executes it in both startup and connected states.
const focusGuard = '      // A previous return must not steal focus from a new launch or stream.\n' +
  "      if (isInGame || typeof StreamStartup !== 'undefined' && StreamStartup.active()) return;\n";
assert.strictEqual(newMessages.split(focusGuard).length, 2, 'one exact reviewed return guard');
// c211739 preserves the user's restored section. stream_return_test runs the
// callback with focus in the grid, on the controls and outside the library.
const oldFocus = `      // Scroll to the current game row
      Navigation.switch();
      // Switch to Apps view
      if (!window.isDialogOpen) {
        Navigation.change(Views.Apps);
      }`;
const newFocus = focusGuard +
  '      if (window.isDialogOpen || (Navigation.isCurrent && !Navigation.isCurrent(Views.Apps))) return;\n' +
  '      Navigation.switch();';
assert.strictEqual(newMessages.split(newFocus).length, 2);
function dispatch(code, message) {
  const trace = [];
  const record = name => (...args) => trace.push([name, ...args]);
  const context = {
    console: {log() {}}, api: 'fixture',
    SessionDiagnostics: {finish: record('finish'), note: record('note')},
    stopVideoPresentationObserver: record('stop video observer'),
    stopAudioScheduler: record('stop audio'),
    snackbarLogLong: record('snackbar'), showApps: record('show apps'),
    setTimeout: record('timer'),
    $(selector) {
      return {
        css: (...args) => trace.push(['css', selector, ...args]),
        removeClass: (...args) => trace.push(['removeClass', selector, ...args]),
        text: (...args) => trace.push(['text', selector, ...args])
      };
    }
  };
  vm.runInNewContext(code, context);
  context.handleMessage(message);
  // Keep the original idle-return source and delay; only the exact focus change above
  // is exempt from this historical comparison. No other callback edits normalize.
  return JSON.parse(JSON.stringify(trace, (key, value) => typeof value === 'function' ? value.toString().replace(newFocus, oldFocus) : value));
}
for (const message of [
  ...[0, -100, -101, -102, -103, -104, -999].map(code => 'streamTerminated: ' + code),
  'WarningMsg: Video stream unstable. Check connection or settings.',
  'NoWarningMsg: Connection to PC has been improved.',
  'DecoderError: Synthetic error', 'ProgressMsg: Synthetic progress'
]) {
  // The release also stopped the first presentation observer here. That observer had no caller since v4.0.7, so its
  // stop was a no-op and the call is gone (presentation_telemetry_removed_test); no other effect is exempt.
  const expected = dispatch(oldMessages, message).filter(event => event[0] !== 'stop video observer');
  if (message === 'streamTerminated: -101') {
    const snackbar = expected.find(event => event[0] === 'snackbar');
    assert.strictEqual(snackbar[1], "Your network connection isn't performing well. Reduce your video bitrate setting or try a faster connection.");
    snackbar[1] = 'Stream ended. Check connection or settings.';
  }
  assert.deepStrictEqual(dispatch(newMessages, message), expected, message + ' preserves all non-text effects');
}
console.log('connection_warning_test: receive callback returns before UI work; FIFO and stale-session guards OK');
