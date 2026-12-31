"""Blue Ridge (Serra Azul), a repeatable Linux host scene for VibeLight."""

import argparse
import ctypes as c
import json
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from ctypes import (
    c_char_p,
    c_float,
    c_int,
    c_size_t,
    c_ubyte,
    c_uint,
    c_uint64,
    c_void_p,
)
from pathlib import Path

import numpy as np
import psutil
from PIL import Image, ImageDraw, ImageFont

RATE = 48_000
PERIOD = 5 * RATE
FIRST_MARK = PERIOD // 2


def positive_int(value):
    number = int(value)
    if number < 1:
        raise argparse.ArgumentTypeError("expected a positive integer")
    return number


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--duration", type=positive_int, default=600, help="seconds to measure (600)"
    )
    parser.add_argument("--fps", type=positive_int, default=75, help="host render target (75)")
    parser.add_argument("--label", default="", help="short version label for the HUD")
    parser.add_argument("--sink", help="PulseAudio playback sink (default output if omitted)")
    parser.add_argument("--interface", help="sample transmit and error counters on this interface")
    parser.add_argument("--gpu-busy", type=Path, help="read GPU utilization from this sysfs file")
    parser.add_argument(
        "--wait-for-sunshine",
        action="store_true",
        help="wait for Sunshine audio capture and monitor it during the run",
    )
    return parser.parse_args(argv)


def hud_text(second, duration):
    if second < 0:
        return "READY", "WARMING UP"
    minutes, seconds = divmod(max(duration - second, 0), 60)
    laps = (duration + 59) // 60
    lap = min(laps, second // 60 + 1)
    return f"{minutes:02}:{seconds:02}", f"LAP   {lap:02}   /   {laps:02}"


def flash(seconds):
    sample = round(seconds * RATE)
    return sample >= FIRST_MARK and (sample - FIRST_MARK) % PERIOD < RATE // 10


def signal_audio(samples):
    """Stereo road sound and a 40 ms burst on the same timeline as the flash."""
    t = samples / RATE
    phase = 2 * np.pi * (83 * t - 4 * np.cos(t * np.pi / 2) - 3 * np.sin(t * np.pi / 5))
    road = 0.009 * np.sin(phase) + 0.004 * np.cos(2 * phase) + 0.002 * np.sin(3 * phase)
    burst = (samples - FIRST_MARK) % PERIOD < RATE // 25
    signal = road + np.where(burst, 0.075 * np.sin(2 * np.pi * 1000 * t), 0)
    return np.column_stack(
        (signal + 0.003 * np.sin(phase + 0.41), signal + 0.003 * np.sin(phase - 0.41))
    )


def playback_time(now, position):
    measured_at, submitted, queued = position
    return submitted - queued + (now - measured_at)


def frame_report(times):
    intervals = np.diff(times) * 1000
    if not len(intervals):
        return "No frame intervals recorded"
    values = "/".join(f"{p:.2f}" for p in np.percentile(intervals, [0, 50, 95, 99, 100]))
    return (
        f"Host render: {len(intervals)} intervals, {1000 / intervals.mean():.3f} fps | "
        f"min/median/p95/p99/max: {values} ms | >25 ms: {np.count_nonzero(intervals > 25)}"
    )


def pulse_list(kind):
    output = subprocess.check_output(["pactl", "-f", "json", "list", kind], timeout=2)
    return json.loads(output)


def sunshine_active():
    return any(
        stream.get("properties", {}).get("application.name", "").lower() == "sunshine"
        and stream.get("corked") is False
        for stream in pulse_list("source-outputs")
    )


def watch_capture(stop):
    misses = 0
    while not stop.wait(2):
        misses = 0 if sunshine_active() else misses + 1
        if misses == 3:
            raise RuntimeError("Sunshine audio capture stopped")


def sample(args, host):
    row = dict(time=time.monotonic())
    if host:
        with host.oneshot():
            cpu = host.cpu_times()
            row.update(cpu=cpu.user + cpu.system, rss=host.memory_info().rss / 2**20)
    if args.interface:
        nic = psutil.net_io_counters(pernic=True).get(args.interface)
        if nic is None:
            raise RuntimeError("Requested network interface is unavailable")
        row.update(tx=nic.bytes_sent, errors=nic.errin + nic.errout, drops=nic.dropin + nic.dropout)
    if args.gpu_busy:
        row["gpu"] = int(args.gpu_busy.read_text())
    return row


def host_report(rows):
    first, last = rows[0], rows[-1]
    duration = last["time"] - first["time"]
    if duration <= 0:
        return ""
    parts = []
    if "cpu" in first:
        cpu = (last["cpu"] - first["cpu"]) / duration * 100
        peak_cpu = max(
            100 * (b["cpu"] - a["cpu"]) / (b["time"] - a["time"])
            for a, b in zip(rows, rows[1:])
            if b["time"] > a["time"]
        )
        peak_rss = max(row["rss"] for row in rows)
        parts.append(
            f"Sunshine CPU mean/max (one core) {cpu:.1f}/{peak_cpu:.1f}%, "
            f"RSS start/end/max {first['rss']:.1f}/{last['rss']:.1f}/{peak_rss:.1f} MiB"
        )
    if "tx" in first:
        mbps = (last["tx"] - first["tx"]) * 8 / duration / 1e6
        parts.append(
            f"Interface TX {mbps:.2f} Mbps, errors {last['errors'] - first['errors']}, "
            f"drops {last['drops'] - first['drops']}"
        )
    if "gpu" in first:
        gpu = [row["gpu"] for row in rows]
        parts.append(f"GPU mean/max {np.mean(gpu):.1f}/{max(gpu)}%")
    return " | ".join(parts)


def audio_blocks():
    rng = np.random.default_rng(57)
    samples = np.arange(RATE // 100)
    while True:
        stereo = signal_audio(samples)
        stereo += rng.normal(0, 0.0011, size=stereo.shape)
        yield np.rint(stereo * 32767).astype("<i2").tobytes()
        samples += len(samples)


# Linux SDL2, desktop GL and PulseAudio C bindings. Load only when running a scene.


def bind(lib, name, result, *args):
    fn = getattr(lib, name)
    fn.restype, fn.argtypes = result, args
    return fn


class SampleSpec(c.Structure):
    _fields_ = [("format", c_int), ("rate", c_uint), ("channels", c_ubyte)]


class BufferAttr(c.Structure):
    _fields_ = [(key, c_uint) for key in ("maxlength", "tlength", "prebuf", "minreq", "fragsize")]


def play_audio(sink, positions, stop):
    pa = c.CDLL("libpulse-simple.so.0")
    open_stream = bind(
        pa,
        "pa_simple_new",
        c_void_p,
        c_char_p,
        c_char_p,
        c_int,
        c_char_p,
        c_char_p,
        c_void_p,
        c_void_p,
        c_void_p,
        c_void_p,
    )
    write = bind(pa, "pa_simple_write", c_int, c_void_p, c_char_p, c_size_t, c_void_p)
    latency = bind(pa, "pa_simple_get_latency", c_uint64, c_void_p, c_void_p)
    free = bind(pa, "pa_simple_free", None, c_void_p)
    spec = SampleSpec(3, RATE, 2)  # PA_SAMPLE_S16LE
    attr = BufferAttr(-1, 6144, -1, 960, -1)
    error = c_int()
    stream = open_stream(
        None,
        b"VibeLight",
        1,
        sink.encode() if sink else None,
        b"Blue Ridge",
        c.byref(spec),
        None,
        c.byref(attr),
        c.byref(error),
    )
    if not stream:
        raise RuntimeError(f"Cannot open audio output (PulseAudio error {error.value})")
    try:
        for index, block in enumerate(audio_blocks()):
            if stop.is_set():
                break
            if write(stream, block, len(block), c.byref(error)) < 0:
                raise RuntimeError(f"Audio write failed (PulseAudio error {error.value})")
            if index % 10 == 0:
                delay = latency(stream, c.byref(error))
                if delay == c_uint64(-1).value:
                    raise RuntimeError(f"Cannot read audio clock (PulseAudio error {error.value})")
                positions.append((time.monotonic(), (index + 1) / 100, delay / 1e6))
    finally:
        free(stream)


def compile_scene(gl):
    program = bind(gl, "glCreateProgram", c_uint)()
    vertex = "#version 130\nvoid main(){gl_Position=gl_Vertex;}"
    fragment = Path(__file__).with_name("scene.frag").read_text()
    ok, log = c_int(), c.create_string_buffer(4096)
    for kind, source in ((0x8B31, vertex), (0x8B30, fragment)):
        shader = bind(gl, "glCreateShader", c_uint, c_uint)(kind)
        bind(gl, "glShaderSource", None, c_uint, c_int, c_void_p, c_void_p)(
            shader, 1, c.byref(c_char_p(source.encode())), None
        )
        bind(gl, "glCompileShader", None, c_uint)(shader)
        bind(gl, "glGetShaderiv", None, c_uint, c_uint, c_void_p)(shader, 0x8B81, c.byref(ok))
        if not ok.value:
            bind(gl, "glGetShaderInfoLog", None, c_uint, c_int, c_void_p, c_void_p)(
                shader, len(log), None, log
            )
            raise RuntimeError(log.value.decode(errors="replace"))
        bind(gl, "glAttachShader", None, c_uint, c_uint)(program, shader)
        bind(gl, "glDeleteShader", None, c_uint)(shader)
    bind(gl, "glLinkProgram", None, c_uint)(program)
    bind(gl, "glGetProgramiv", None, c_uint, c_uint, c_void_p)(program, 0x8B82, c.byref(ok))
    if not ok.value:
        bind(gl, "glGetProgramInfoLog", None, c_uint, c_int, c_void_p, c_void_p)(
            program, len(log), None, log
        )
        raise RuntimeError(log.value.decode(errors="replace"))
    bind(gl, "glUseProgram", None, c_uint)(program)
    return program


def make_hud(args):
    big, meta, small = (ImageFont.truetype("DejaVuSans-Bold.ttf", size) for size in (39, 18, 15))
    label = "VibeLight" + ("   /   " + args.label if args.label else "")
    if small.getlength(label) > 195:
        raise ValueError("Choose a shorter HUD label")

    def hud(second):
        clock, lap = hud_text(second, args.duration)
        image = Image.new("RGBA", (430, 110))
        draw = ImageDraw.Draw(image)
        draw.rounded_rectangle((0, 0, 429, 109), radius=15, fill=(5, 13, 34, 208))
        draw.rounded_rectangle((18, 20, 23, 83), radius=2, fill=(62, 239, 216))
        draw.text((42, 16), "BLUE RIDGE", font=meta, fill=(107, 248, 226))
        draw.text((42, 46), label, font=small, fill="white")
        draw.text((403, 16), clock, font=big if second >= 0 else meta, fill="white", anchor="rt")
        draw.text((403, 64), lap, font=small, fill=(175, 206, 245), anchor="rt")
        width = int(364 * min(args.duration, max(second, 0)) / args.duration)
        draw.rectangle((43, 91, 407, 94), fill=(75, 97, 124))
        draw.rectangle((43, 91, 43 + width, 94), fill=(63, 245, 211))
        return image.tobytes()

    return hud


@contextmanager
def display(args):
    sdl, gl = c.CDLL("libSDL2-2.0.so.0"), c.CDLL("libGL.so.1")
    error = bind(sdl, "SDL_GetError", c_char_p)
    bind(sdl, "SDL_SetHint", c_int, c_char_p, c_char_p)(
        b"SDL_VIDEO_X11_NET_WM_BYPASS_COMPOSITOR", b"0"
    )
    if bind(sdl, "SDL_Init", c_int, c_uint)(0x20) < 0:
        raise RuntimeError(error().decode())
    window = context = None
    try:
        bind(sdl, "SDL_GL_SetAttribute", c_int, c_int, c_int)(5, 1)  # Double buffering
        create = bind(
            sdl, "SDL_CreateWindow", c_void_p, c_char_p, c_int, c_int, c_int, c_int, c_uint
        )
        # OpenGL, hidden, borderless, always on top. No display mode change.
        window = create(b"VibeLight - Blue Ridge", 0, 0, 1920, 1080, 2 | 8 | 16 | 32768)
        if not window:
            raise RuntimeError(error().decode())
        context = bind(sdl, "SDL_GL_CreateContext", c_void_p, c_void_p)(window)
        if not context:
            raise RuntimeError(error().decode())
        print("Renderer:", bind(gl, "glGetString", c_char_p, c_uint)(0x1F01).decode())
        if bind(sdl, "SDL_GL_SetSwapInterval", c_int, c_int)(0) < 0:
            print("Warning: driver may limit the host render rate", file=sys.stderr)
        hud = make_hud(args)
        program = compile_scene(gl)
        uniform = bind(gl, "glGetUniformLocation", c_int, c_uint, c_char_p)
        clock, mark = uniform(program, b"time"), uniform(program, b"mark")
        update = bind(gl, "glUniform1f", None, c_int, c_float)
        rect = bind(gl, "glRectf", None, c_float, c_float, c_float, c_float)
        bind(gl, "glViewport", None, c_int, c_int, c_int, c_int)(0, 0, 1920, 1080)
        bind(gl, "glBindTexture", None, c_uint, c_uint)(3553, 1)
        for param in (10240, 10241):
            bind(gl, "glTexParameteri", None, c_uint, c_uint, c_int)(3553, param, 9729)
        bind(gl, "glUniform1i", None, c_int, c_int)(uniform(program, b"hud"), 0)
        upload = bind(
            gl,
            "glTexImage2D",
            None,
            c_uint,
            c_int,
            c_int,
            c_int,
            c_int,
            c_int,
            c_uint,
            c_uint,
            c_void_p,
        )
        swap = bind(sdl, "SDL_GL_SwapWindow", None, c_void_p)
        poll = bind(sdl, "SDL_PollEvent", c_int, c_void_p)
        event = c.create_string_buffer(96)
        last_second = None

        def draw(elapsed, light):
            nonlocal last_second
            while poll(event):
                kind = c_int.from_buffer(event).value
                if kind == 0x100 or (kind == 0x300 and c_int.from_buffer(event, 20).value == 27):
                    raise KeyboardInterrupt  # Quit or Escape
            second = int(elapsed) if elapsed >= 0 else -1
            if second != last_second:
                upload(3553, 0, 6408, 430, 110, 0, 6408, 5121, hud(second))
                last_second = second
            update(clock, elapsed)
            update(mark, light)
            rect(-1, -1, 1, 1)
            swap(window)

        draw(-1, False)
        bind(sdl, "SDL_ShowWindow", None, c_void_p)(window)
        bind(sdl, "SDL_SetWindowPosition", None, c_void_p, c_int, c_int)(window, 0, 0)
        bind(sdl, "SDL_RaiseWindow", None, c_void_p)(window)
        bind(sdl, "SDL_ShowCursor", c_int, c_int)(0)
        yield draw
    finally:
        if context:
            bind(sdl, "SDL_GL_DeleteContext", None, c_void_p)(context)
        if window:
            bind(sdl, "SDL_DestroyWindow", None, c_void_p)(window)
        bind(sdl, "SDL_Quit", None)()


def measure(args, draw, host, positions, workers):
    def tick(start):
        nonlocal deadline
        for worker in workers:
            if worker.done():
                worker.result()
        time.sleep(max(0, deadline - time.monotonic()))
        now = time.monotonic()
        deadline = max(deadline + 1 / args.fps, now)
        if not positions or now - positions[-1][0] > 1:
            if now - ready > 1:
                raise RuntimeError("Audio clock unavailable")
            light = False
        else:
            light = flash(playback_time(now, positions[-1]))
        draw(now - start, light)
        return time.monotonic()

    ready = deadline = time.monotonic()
    while time.monotonic() < ready + 5:
        tick(ready + 5)
    print(f"Starting {args.duration} s at {args.fps} host fps", flush=True)
    rows = [sample(args, host)]
    start = deadline = time.monotonic()
    frames = [tick(start)]
    lap_frame = lap_row = 0
    second = 1
    while second <= args.duration:
        now = tick(start)
        frames.append(now)
        if now - start < second:
            continue
        rows.append(sample(args, host))
        if second % 60 == 0:
            print(f"Lap {second // 60}: {frame_report(frames[lap_frame:])}", flush=True)
            if counters := host_report(rows[lap_row:]):
                print(counters)
            lap_frame, lap_row = len(frames) - 1, len(rows) - 1
        second += 1
    print("Finished.", frame_report(frames))
    if counters := host_report(rows):
        print(counters)
    audio = np.array([p for p in positions if start <= p[0] <= now])
    if len(audio) > 1:
        queued = np.percentile(audio[:, 2] * 1000, [0, 50, 95, 99, 100])
        print(
            "Sink queue min/median/p95/p99/max (ms):",
            "/".join(f"{n:.2f}" for n in queued),
            f"| longest clock update gap: {np.diff(audio[:, 0]).max() * 1000:.1f} ms",
        )


def run(args):
    if args.wait_for_sunshine:
        print("Waiting for Sunshine audio capture. Press Ctrl+C to cancel.", flush=True)
        while not sunshine_active():
            time.sleep(0.3)
    # PipeWire can silently route an unknown sink to the default playback device.
    if args.sink is not None and not any(s.get("name") == args.sink for s in pulse_list("sinks")):
        raise ValueError("Requested audio sink not found. Check pactl list short sinks.")
    host = next((p for p in psutil.process_iter(["name"]) if p.info["name"] == "sunshine"), None)
    sample(args, host)  # Validate optional counters before showing the window.
    stop = threading.Event()
    positions = []
    with display(args) as draw, ThreadPoolExecutor(max_workers=2) as pool:
        workers = [pool.submit(play_audio, args.sink, positions, stop)]
        try:
            if args.wait_for_sunshine:
                workers.append(pool.submit(watch_capture, stop))
            measure(args, draw, host, positions, workers)
        finally:
            stop.set()


if __name__ == "__main__":
    try:
        run(parse_args())
    except KeyboardInterrupt:
        sys.exit("Run cancelled")
    except (OSError, RuntimeError, ValueError, psutil.Error, subprocess.SubprocessError) as error:
        sys.exit(f"Benchmark failed: {error}")
