package com.vibelight.host.core

/**
 * Turns the once-a-second counters of the sending side into what the TV is told: the encode time of the last two seconds
 * (host-stats) and whether the connection is poor (connection-status), with hysteresis so one bad second does not flash a warning.
 */
class StreamHealth(
    private val onStats: (frames: Int, meanMs: Double, maxMs: Double) -> Unit,
    private val onQuality: (poor: Boolean) -> Unit,
    private val statsEverySamples: Int = 2,
    private val poorAfter: Int = 3,
    private val okayAfter: Int = 5
) {
    /** Cumulative counters as libwebrtc reports them. [roundTripMs] is null until the TV has answered a report. */
    data class Sample(val framesEncoded: Long, val totalEncodeTimeSec: Double, val packetsSent: Long, val packetsLost: Long, val roundTripMs: Double?)

    private var last: Sample? = null
    private var windowFrames = 0L
    private var windowSeconds = 0.0
    private var windowMax = 0.0
    private var windowSamples = 0
    private var badRun = 0
    private var goodRun = 0
    var poor = false; private set

    @Synchronized fun sample(now: Sample) {
        val before = last
        last = now
        // A counter that went back means a new sender: start again from this sample.
        if (before == null || now.framesEncoded < before.framesEncoded || now.packetsSent < before.packetsSent) return
        val frames = now.framesEncoded - before.framesEncoded
        if (frames > 0) {
            val seconds = (now.totalEncodeTimeSec - before.totalEncodeTimeSec).coerceAtLeast(0.0)
            windowFrames += frames; windowSeconds += seconds
            windowMax = maxOf(windowMax, seconds / frames * 1000.0)
        }
        if (++windowSamples >= statsEverySamples) {
            if (windowFrames > 0) {
                val mean = windowSeconds / windowFrames * 1000.0
                onStats(windowFrames.coerceAtMost(200000).toInt(), mean.coerceIn(0.0, 1000.0), maxOf(windowMax, mean).coerceIn(0.0, 1000.0))
            }
            windowFrames = 0; windowSeconds = 0.0; windowMax = 0.0; windowSamples = 0
        }
        val sent = now.packetsSent - before.packetsSent
        val lost = (now.packetsLost - before.packetsLost).coerceAtLeast(0)
        val lossRatio = if (sent + lost > 0) lost.toDouble() / (sent + lost) else 0.0
        val bad = lossRatio >= LOSS_POOR || (now.roundTripMs ?: 0.0) >= RTT_POOR_MS
        if (bad) { badRun++; goodRun = 0 } else { goodRun++; badRun = 0 }
        if (!poor && badRun >= poorAfter) { poor = true; onQuality(true) }
        else if (poor && goodRun >= okayAfter) { poor = false; onQuality(false) }
    }

    companion object {
        const val LOSS_POOR = 0.05
        const val RTT_POOR_MS = 150.0
    }
}

/** Per-session local diagnostic. A missing counter breaks the interval, not the stream. */
class SenderTiming {
    private var lastPackets = 0L
    private var lastDelay: Double? = null

    fun sample(packets: Long, delaySeconds: Double?): Double? {
        val previous = lastDelay
        val count = packets - lastPackets
        lastPackets = packets
        lastDelay = delaySeconds?.takeIf { it.isFinite() && it >= 0 }
        val current = lastDelay ?: return null
        if (previous == null || count <= 0 || current < previous) return null
        return (current - previous) * 1000 / count
    }
}
