# AV1 sequence-header fixtures

Minimal OBU streams (temporal delimiter plus one sequence header) for `gateway/tests/Av1SequenceHeaderTest.cpp`, which
parses them with the real dav1d header parser. The assertions are on the parsed fields, not on exact bytes, so another
encoder version may emit different bytes.

| Fixture | Profile / depth | Primaries | Transfer | Matrix | Range |
|---|---|---|---|---|---|
| av1-main8.obu | Main, 8-bit 4:2:0 | | | | |
| av1-main10.obu | Main, 10-bit 4:2:0 | | | | |
| av1-hdr10-limited.obu | Main10 | BT.2020 (9) | PQ (16) | BT.2020 NCL (9) | Limited |
| av1-hdr10-full.obu | Main10 | BT.2020 (9) | PQ (16) | BT.2020 NCL (9) | Full |
| av1-main10-bt709.obu | Main10 | BT.709 (1) | BT.709 (1) | BT.709 (1) | Limited |

Regenerate from a 64×64 black frame with ffmpeg and libaom-av1 (originally 7.1.5 / 3.12.1 for the first two, 8.0.1 for the
others); keep only the delimiter and sequence-header OBUs and confirm the colors with ffprobe:

```sh
ffmpeg -f lavfi -i color=c=black:s=64x64:r=30 -frames:v 1 -c:v libaom-av1 -pix_fmt yuv420p10le -cpu-used 8 -threads 1 \
  -bsf:v av1_metadata=color_primaries=9:transfer_characteristics=16:matrix_coefficients=9:color_range=tv -f obu hdr10.obu
```

Use `-pix_fmt yuv420p` for the 8-bit file, `color_range=pc` for full range and `1/1/1` for BT.709. The fixtures test
declarations and unchanged forwarding, not rendered HDR.
