# Blue Ridge (Serra Azul)

Run a moving road scene on a Linux PC to compare VibeLight streaming sessions.
The [Python runner](serra_azul.py) draws the [OpenGL scene](scene.frag) in a
borderless 1920 × 1080 window at the desktop origin. The route and traffic
repeat every minute while the scenery keeps moving. The benchmark stays on
the PC, outside the TV widget.

## Run on the PC

Use Python 3 with NumPy, Pillow, psutil and the DejaVu Sans Bold font.
The runner loads SDL2, desktop OpenGL with GLSL 1.30 compatibility support
and the PulseAudio simple library. PipeWire with PulseAudio support also
works. The Sunshine and sink options require `pactl` with JSON output.

For example, on Ubuntu with a working graphics driver and audio server, run
these commands from the repository root.

```sh
sudo apt install python3-numpy python3-pil python3-psutil fonts-dejavu-core libsdl2-2.0-0 libgl1 libpulse0 pulseaudio-utils
cd build-tools/benchmarks/serra-azul
/usr/bin/python3 -B serra_azul.py --duration 15
```

The short run plays sound on the default output. Check that the scene fits
the captured desktop, the reported renderer is the intended GPU, and the
white flash and tone are both present. Press Escape to close the window
or Ctrl+C to cancel from the terminal.

## Compare two versions

1. Start the command below on the PC before opening Desktop on the TV.
   Use a short label for each run. Verify the actual app version separately
   in VibeLight.
2. Start the Desktop stream and enable diagnostics at the same point in
   each run. Confirm that the scene and statistics appear on the TV.
3. Let the five-second warm-up finish. The default measured run lasts
   600 seconds at a target of 75 host fps. Keep the host refresh rate,
   capture area, stream resolution, codec, frame rate, bitrate, audio
   output, frame pacing and TV settings identical.
4. Disconnect the stream when the window closes. Save the terminal report
   and the TV summary and technical details separately for each run.

```sh
/usr/bin/python3 -B serra_azul.py --wait-for-sunshine --label A
```

| Option | Effect |
| --- | --- |
| `--wait-for-sunshine` | Wait for an active Sunshine recording stream. Abort after three consecutive failed capture checks two seconds apart. This cannot verify which client or application is connected. |
| `--label A` | Display a short label on the scene. |
| `--duration 600` | Measure this many seconds after warm-up. |
| `--fps 75` | Set the PC render target independently of the stream frame rate. |
| `--sink NAME` | Choose the exact playback sink name from `pactl list short sinks`. Check that Sunshine captures it. |
| `--interface NAME` | Sample total interface transmission, errors and drops, including unrelated traffic. |
| `--gpu-busy FILE` | Read an optional GPU utilization percentage from a local sysfs file such as `gpu_busy_percent`. |

The runner neither controls the TV nor changes the streaming configuration.
It prints results to the terminal. Keep hardware identifiers, local settings,
recordings and raw reports private.

## Interpret the results

Each full lap and the final report include the host frame rate, frame interval
distribution and count above 25 ms. Timing ends when SDL returns from the
buffer swap. Check the TV diagnostics separately for stream rate, gaps,
rejections, browser drops and audio underruns. The PC also samples Sunshine
CPU and memory once per second when it finds the process. One fully occupied
CPU core corresponds to 100%.

A 1 kHz tone lasts 40 ms and the lower square flashes white for 100 ms.
Both use the stereo 48 kHz playback timeline, starting 2.5 seconds into
audio playback and repeating every five seconds. The flash follows the
host's estimate of samples played. The reported sink queue belongs to the PC.

For physical A/V timing, record the TV image and sound together. Include
a visible finger snap at each end to check the camera's own offset. Keep
the original file. For each pair, subtract the timestamp of the first
bright frame from the tone onset. Positive values mean late audio. Record
the camera frame rate and use the same onset rule for both runs. The
result includes host, stream, TV, acoustic and camera effects. It cannot
isolate a component or measure controller latency.

## Tests

Run the [focused tests](test_serra_azul.py) from this directory. They
use simulated clocks and require no display, sound server or TV.

```sh
/usr/bin/python3 -B -m unittest -v
```
