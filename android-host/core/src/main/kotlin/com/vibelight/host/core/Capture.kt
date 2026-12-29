package com.vibelight.host.core

/**
 * Captured system audio waiting for WebRTC to take it: 16-bit PCM, bounded so a slow consumer costs a little sound,
 * never a growing delay. Written by the capture thread, read by the audio thread.
 */
class PcmRing(private val capacityBytes: Int) {
    private val buffer = ByteArray(capacityBytes)
    private var start = 0
    private var size = 0
    var droppedBytes = 0L; private set
    var silentBytes = 0L; private set

    @Synchronized fun write(data: ByteArray, offset: Int, length: Int) {
        var from = offset; var left = length
        if (left > capacityBytes) { droppedBytes += left - capacityBytes; from += left - capacityBytes; left = capacityBytes }
        val overflow = size + left - capacityBytes
        if (overflow > 0) { start = (start + overflow) % capacityBytes; size -= overflow; droppedBytes += overflow }
        var position = (start + size) % capacityBytes
        for (i in 0 until left) { buffer[position] = data[from + i]; position = (position + 1) % capacityBytes }
        size += left
    }

    /** Fills [target] completely: what is waiting first, silence for the rest. Returns how many bytes were real sound. */
    @Synchronized fun readFrame(target: ByteArray, length: Int): Int {
        val real = minOf(size, length)
        for (i in 0 until real) { target[i] = buffer[(start + i) % capacityBytes] }
        start = (start + real) % capacityBytes; size -= real
        for (i in real until length) target[i] = 0
        silentBytes += length - real
        return real
    }

    @Synchronized fun clear() { start = 0; size = 0 }

    @Synchronized fun available(): Int = size
}

/**
 * Whether the phone may capture right now. From Android 14 a screen-capture permission works for one capture only, so
 * a second stream needs the owner's approval again; before that it can be reused until the system revokes it.
 */
class ProjectionGate(private val singleUse: Boolean) {
    enum class State { NEEDED, ARMED, IN_USE }

    @Volatile var state: State = State.NEEDED; private set
    @Volatile var onChange: (State) -> Unit = {}

    private fun move(next: State) { if (state != next) { state = next; onChange(next) } }

    /** The owner granted the capture permission. */
    @Synchronized fun grant() { if (state != State.IN_USE) move(State.ARMED) }

    /** A stream wants to start. False means the owner must grant the permission first. */
    @Synchronized fun acquire(): Boolean { if (state != State.ARMED) return false; move(State.IN_USE); return true }

    /** The stream ended. */
    @Synchronized fun release() { if (state == State.IN_USE) move(if (singleUse) State.NEEDED else State.ARMED) }

    /** The system or the owner stopped the capture. */
    @Synchronized fun revoke() { move(State.NEEDED) }
}

/** The size to capture so the phone's screen fits the TV's mode without being stretched. */
object CaptureSize {
    data class Size(val width: Int, val height: Int)

    /**
     * Never larger than the mode, with the screen's own shape, and in multiples of 16: hardware H.264 encoders differ in the
     * sizes they accept and the phone has no software one to fall back on, so a size one refuses is a stream with sound and
     * no picture. The mode's own size is kept as it is (1920x1080 is what every encoder is asked for).
     */
    fun fit(screenWidth: Int, screenHeight: Int, modeWidth: Int, modeHeight: Int): Size {
        require(screenWidth > 0 && screenHeight > 0 && modeWidth > 0 && modeHeight > 0)
        val scale = minOf(modeWidth.toDouble() / screenWidth, modeHeight.toDouble() / screenHeight)
        return Size(aligned(screenWidth * scale, modeWidth), aligned(screenHeight * scale, modeHeight))
    }

    // Reserve the smallest dimensions needed across both orientations.
    fun minimum(width: Int, height: Int, modeWidth: Int, modeHeight: Int): Size {
        val current = fit(width, height, modeWidth, modeHeight)
        val rotated = fit(height, width, modeWidth, modeHeight)
        return Size(minOf(current.width, rotated.width), minOf(current.height, rotated.height))
    }

    private fun aligned(value: Double, limit: Int): Int {
        if (Math.round(value) >= limit) return limit
        return minOf(maxOf(16, (Math.round(value / 16.0) * 16).toInt()), limit)
    }
}
