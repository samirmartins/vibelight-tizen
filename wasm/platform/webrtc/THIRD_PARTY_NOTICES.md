# Third-party notices

The client and gateway are distributed under GNU GPL version 3 ([LICENSE](LICENSE)). This file keeps attribution for reused
sources and reviewed protocol contracts; the upstream VibeShine web application is not imported. Original copyright and
license notices stay intact in every reused file.

## VibeShine / Sunshine

[Nonary/vibeshine](https://github.com/Nonary/vibeshine) 2.0.6, commit `9c02f262a799acd2733c203cbb7c4e59a55dd8fc`,
[GPL v3](https://github.com/Nonary/vibeshine/blob/9c02f262a799acd2733c203cbb7c4e59a55dd8fc/LICENSE); attribution: VibeShine
and Sunshine contributors (the inspected files carry no separate copyright notices). Inspected: `src/confighttp.cpp`,
`src/webrtc_stream.cpp` and the legacy web `webrtcApi.ts`, `utils/webrtc/client.ts`, `input.ts`. Only the host contract was
adapted (endpoint and message names, offer/answer/ICE order, ordered input channel, CSRF endpoint/header and identity
binding); that direct-host adapter is retired and not distributed. Not an upstream endorsement.

Native WebRTC comes from the runtime/browser. The [W3C WebRTC Recommendation (13 March 2025)](https://www.w3.org/TR/2025/REC-webrtc-20250313/)
is an API reference, not copied code.

## Gateway and client services

- Immediate source: the local prototype frozen at `26fbbbe53bab7b524d55dc96f637933e645087fb` (GPL-3.0).
- Original upstream: [tsoas/moonlight-webrtc-tizen](https://github.com/tsoas/moonlight-webrtc-tizen/tree/8c23360b889e9e7d4e8dabc4f80f060af7841f44)
  at `8c23360b889e9e7d4e8dabc4f80f060af7841f44` (GPL-3.0); attribution: Moonlight WebRTC, Moonlight, BrightCraft Moonlight
  Tizen and their contributors.
- Imported: `gateway/src`, Windows resource sources, selected core tests and service-only `client/gateway` modules; no old TV
  HTML/CSS/bootstrap or diagnostic collector. Exact files and adaptations: [core-import.json](provenance/gateway/core-import.json);
  upstream attribution: [UPSTREAM.json](gateway/UPSTREAM.json), [LICENSE](gateway/LICENSE), [notices](gateway/THIRD_PARTY_NOTICES.md).
- Vendor sets kept byte-for-byte: moonlight-common-c (GPL-3.0), ENet and nanors (MIT), libdatachannel headers (MPL-2.0),
  nlohmann-json (MIT), with their license files; revisions in [DEPENDENCIES.json](gateway/DEPENDENCIES.json).
- Configuration builders (`MoonlightStreamConfiguration.cpp`, `SunshineLaunchQuery.cpp`) were extracted from the same source
  with local changes (full range, PC audio, SOPS, 480p/30 FPS, 500 kbps minimum). [Moonlight Qt v6.1.0](https://github.com/moonlight-stream/moonlight-qt/tree/v6.1.0)
  ([GPL-3.0](https://github.com/moonlight-stream/moonlight-qt/blob/v6.1.0/LICENSE)) was consulted for the launch/resume query
  and audio/SOPS parameters; nothing from it is imported.
- Linux unit tests use Debian `libssl-dev 3.5.7-1~deb13u3` (Apache-2.0) and `libdav1d-dev`/`libdav1d7` 1.5.1-1, hash-verified
  and extracted without installation; they do not select the Windows runtime.

## VibeLight reference interface (GPL-3.0)

- `ui/` holds 43 unmodified presentation files from VibeLight 4.0.4 (`b9d27ad49874384737c49862715cba9b44999b1b`): `wasm/index.html`,
  CSS, fonts, images/flags, jQuery/Material bundles and the menu localization, with the controller-art license and notice files
  (`controller-dualsense-LICENSE.txt`, `controller-art-NOTICE.txt`). The single insertion in `ui/index.html` is recorded in the
  import manifest. No WASM player, network or native source was imported; the canonical `wasm/platform/navigation.js` is
  imported verbatim.
- Later ports follow VibeLight 4.0.7 (`b59b80e17f72c41468deade14416e6f556942593`); each is listed with source path, hash and
  local edits in [wasm-4.0.7-ports.json](provenance/wasm-4.0.7-ports.json).
- Adapted from the 4.0.4 sources: settings helpers (`index.js`) in `settings-navigation.mjs`; the library cards, host cards and
  controller-mapping dialog markup and ids; axis/trigger shaping (`wasm/gamepad.cpp`, `controller-tuning.js`) in
  `ControllerTuning.h` and the client helper; the cadence estimator (`display.js`) in `display-refresh.mjs`; and the stream menu
  (`stream-overlay.js`, `stream-session.js`, focus helper) in `stream-overlay.mjs`, `stream-menu.mjs` and `focus-manager.mjs`.
  DOM, i18n bindings, TV-volume calls and telemetry were not imported; services take injected dependencies.
- **Wake-on-LAN helper:** a Wake-only module in `resources/wake/` (GPL-3.0), built from `resources/wake/source/` with
  Samsung's Emscripten SDK 1.39.4.7 ([build script](tools/wake/build.sh)). The sender (`wakeonlan.hpp`), its worker queue
  (`dispatcher.hpp`, from `wasm/dispatcher/lib.hpp`) and the glue protection (`tools/wake/patch-embind-string.cjs`, which
  adapts mmadej20 / BrightCraft pull request 185) are unchanged files of VibeLight 4.0.7
  (`b59b80e17f72c41468deade14416e6f556942593`). No streaming, TLS or HTTP library is linked. The module statically includes
  the SDK runtime: [Emscripten](licenses/wake-helper/Emscripten-LICENSE.txt), [musl](licenses/wake-helper/musl-COPYRIGHT.txt),
  [libc++](licenses/wake-helper/libcxx-LICENSE.txt), [libc++abi](licenses/wake-helper/libcxxabi-LICENSE.txt) and
  [compiler-rt](licenses/wake-helper/compiler-rt-LICENSE.txt). `wol-module.js` encloses that exact glue in
  `packaging/wol-module.template.js`; its SHA-256 is pinned in `tools/package_wgt.py`.

## Bundled fonts and scripts

| Files under `ui/static/` | Component | License |
|---|---|---|
| `fonts/Roboto-*.woff2` | [Roboto](https://github.com/googlefonts/roboto) 2.137, Google | [Apache-2.0](licenses/ui/Apache-2.0.txt) |
| `fonts/MaterialIcons-Regular.woff2` | [Material Icons](https://github.com/google/material-design-icons) 1.017, © 2018 Google, Inc. | [Apache-2.0](licenses/ui/Apache-2.0.txt) |
| `js/material.min.js`, `css/material.min.css` | [Material Design Lite](https://github.com/google/material-design-lite) 1.3.0, © 2015 Google, Inc. | [Apache-2.0](licenses/ui/Apache-2.0.txt) |
| `js/jquery-2.2.0.min.js` | [jQuery](https://github.com/jquery/jquery) 2.2.0, © jQuery Foundation and other contributors | [MIT](licenses/ui/jQuery-MIT.txt) |

## Codec and build dependencies

- [dav1d](https://code.videolan.org/videolan/dav1d) 1.5.1 (BSD-2-Clause plus the AOMedia Patent License 1.0): only
  `dav1d_parse_sequence_header` reads AV1 sequence headers for HDR validation; no decoder is created or bundled
  ([license](gateway/licenses/dav1d.txt), [vcpkg.json](gateway/vcpkg.json), [build-tool locks](tools/windows/build-tools.lock.json)).
  AV1 fixtures are regenerated as described in `gateway/tests/fixtures/README.md`.
- Windows source build: exact revisions in [sources.lock.json](tools/windows/sources.lock.json); OpenSSL, curl, pugixml,
  libdatachannel, libjuice, libsrtp, plog and usrsctp keep their upstream licenses. Sources and caches stay outside this checkout;
  packaging copies the license notices into the external installation-support folder. Their texts are collected in
  [licenses/windows-gateway.txt](licenses/windows-gateway.txt) ([collector](tools/windows/collect_licenses.py)), which the gateway
  EXE embeds as a resource; each widget carries the GPL text, these notices and the interface and Wake helper licenses.
- Development only: [esbuild](https://github.com/evanw/esbuild/tree/v0.25.12) 0.25.12 (MIT, © 2020 Evan Wallace; [license](licenses/build-tools/esbuild-LICENSE.txt))
  and [Acorn](https://github.com/acornjs/acorn/tree/8.15.0) 8.15.0 (MIT, © 2012–2022 contributors; [license](licenses/build-tools/acorn-LICENSE.txt)),
  pinned in `package-lock.json`, installed by `node tools/setup-js.mjs`; neither runs in the TV app.
