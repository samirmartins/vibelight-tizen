# Third-party notices

The client and gateway are distributed under GNU GPL version 3 (`LICENSE`). This file keeps attribution for reused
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
  HTML/CSS/bootstrap from the standalone prototype. The current TV integration lives in `wasm/platform/webrtc` and
  the existing VibeLight menu. The gateway's original upstream source inventory, license and attribution live in
  `webrtc-gateway/UPSTREAM.json`, `webrtc-gateway/LICENSE` and `webrtc-gateway/THIRD_PARTY_NOTICES.md`.
- Vendor sets kept byte-for-byte: moonlight-common-c (GPL-3.0), ENet and nanors (MIT), libdatachannel headers (MPL-2.0),
  nlohmann-json (MIT), with their license files; revisions and explicitly reviewed adaptation hashes in
  `webrtc-gateway/DEPENDENCIES.json`.
- Configuration builders (`MoonlightStreamConfiguration.cpp`, `SunshineLaunchQuery.cpp`) were extracted from the same source
  with local changes (full range, PC audio, SOPS, 480p/30 FPS, 500 kbps minimum). [Moonlight Qt v6.1.0](https://github.com/moonlight-stream/moonlight-qt/tree/v6.1.0)
  ([GPL-3.0](https://github.com/moonlight-stream/moonlight-qt/blob/v6.1.0/LICENSE)) was consulted for the launch/resume query
  and audio/SOPS parameters; nothing from it is imported.
- Linux unit tests use Debian `libssl-dev 3.5.7-1~deb13u3` (Apache-2.0) and `libdav1d-dev`/`libdav1d7` 1.5.1-1, hash-verified
  and extracted without installation; they do not select the Windows runtime.

## VibeLight reference interface (GPL-3.0)

- The immediate prototype reused presentation files from VibeLight 4.0.4 (`b9d27ad49874384737c49862715cba9b44999b1b`)
  and 4.0.7 (`b59b80e17f72c41468deade14416e6f556942593`), including the menu localization, controller profiles, axis/trigger
  shaping, cadence estimator, focus, diagnostics and stream-menu designs. Attribution to those versions is retained.
- The unified TV app uses the existing VibeLight 5.0.1 menu and native player (`wasm/`) and the adapted WebRTC services under
  `wasm/platform/webrtc/src/`. The transports share the existing DOM menu, controller preferences, bitrate presets and
  diagnostic history. No separate prototype UI, standalone Wake-only module or duplicate diagnostic hint/history
  implementation is distributed. The integrated app's frozen native source contract is recorded in `wasm/frozen-sources.json`.
- Controller art retains `wasm/static/res/controller-art-NOTICE.txt` and its accompanying source license.
- Samsung's Emscripten SDK compiles the existing native player using the established release recipe. Its native player
  binary and glue are checked against the published baseline; the prototype's earlier standalone Wake module is not a
  separate package here.

## Bundled fonts and scripts

| Files under `wasm/static/` | Component | License |
|---|---|---|
| `fonts/Roboto-*.woff2` | [Roboto](https://github.com/googlefonts/roboto) 2.137, Google | `Apache-2.0` |
| `fonts/MaterialIcons-Regular.woff2` | [Material Icons](https://github.com/google/material-design-icons) 1.017, © 2018 Google, Inc. | `Apache-2.0` |
| `js/material.min.js`, `css/material.min.css` | [Material Design Lite](https://github.com/google/material-design-lite) 1.3.0, © 2015 Google, Inc. | `Apache-2.0` |
| `js/jquery-4.1.0.min.js` | [jQuery](https://github.com/jquery/jquery) 4.1.0, © OpenJS Foundation and other contributors | `MIT` |

### jQuery MIT license

Copyright OpenJS Foundation and other contributors, https://openjsf.org/

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files (the
"Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION
WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## Codec and build dependencies

- [dav1d](https://code.videolan.org/videolan/dav1d) 1.5.1 (BSD-2-Clause plus the AOMedia Patent License 1.0): only
  `dav1d_parse_sequence_header` reads AV1 sequence headers for HDR validation; no decoder is created or bundled
  (see `webrtc-gateway/licenses/dav1d.txt`, `webrtc-gateway/vcpkg.json` and source locks).
  AV1 fixtures are regenerated as described in `webrtc-gateway/tests/fixtures/`.
- Windows source build: exact revisions in `sources.lock.json`; OpenSSL, curl, pugixml,
  libdatachannel, libjuice, libsrtp, plog and usrsctp keep their upstream licenses. Sources and caches stay outside this checkout;
  gateway license notices are collected in `webrtc-gateway/licenses/windows-gateway.txt`, embedded in the Windows EXE.
  The TV widget includes the root GPL text and this notice in its static resources.
- Development only: [esbuild](https://github.com/evanw/esbuild/tree/v0.25.12) 0.25.12 (MIT, © 2020 Evan Wallace; `license`)
  pinned in `package-lock.json`, installed by `npm ci`. It does not run in the TV app. Acorn 8.15.0 (MIT) was a
  development dependency of the previous prototype, not a dependency of this branch.
