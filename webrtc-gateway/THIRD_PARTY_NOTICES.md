# Third-party notices

> Provenance note for VibeLight WebRTC: this file is condensed from the upstream notice of commit
> `8c23360b889e9e7d4e8dabc4f80f060af7841f44`. The upstream installer inventory (dynamic DLL versions, the Visual C++
> redistributable and beta release steps) was dropped because it describes the upstream installer, not our statically linked
> EXE. Our dependency pins are in `UPSTREAM.json` and `DEPENDENCIES.json`, the root `THIRD_PARTY_NOTICES.md` lists the
> components, and the license files of each build are staged beside the EXE.

## GPL-3.0

Moonlight WebRTC is licensed under GPL-3.0; the full text is in [LICENSE](LICENSE). It incorporates
`third_party/moonlight-common-c`, also GPL-3.0, with ENet and nanors (MIT) inside it; their licenses are included
([moonlight-common-c](third_party/moonlight-common-c/LICENSE.txt), [ENet](third_party/moonlight-common-c/enet/LICENSE),
[nanors](third_party/moonlight-common-c/nanors/LICENSE)). Distribute the corresponding source with any binary.

## BrightCraft / Moonlight Tizen

Parts of the Tizen-side implementation of Moonlight WebRTC were reused or adapted from the open-source
[BrightCraft Moonlight Tizen](https://github.com/brightcraft/moonlight-tizen) project and from implementation ideas developed
by that project. It is distributed under GPL-3.0, as is Moonlight WebRTC.

We are grateful to BrightCraft and the wider Moonlight Tizen community for their work on bringing Moonlight game streaming to
Samsung televisions and for the implementation experience that helped inform this project.

Any original copyright and license notices present in reused or adapted source files must remain intact.
