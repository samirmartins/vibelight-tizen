package com.vibelight.host.core

/**
 * Watches the video the phone sends once the media connection is up, from the sender's own counters (once a second).
 *
 * A stream whose sound plays and whose picture never comes shows nothing on the TV and says nothing anywhere. Two things
 * produce it that a phone can mend: a static screen gives the encoder no frame, so the first keyframe (or one the TV asks
 * for after a loss) never comes, and an encoder that refuses its input gives nothing at all. The answers are [Action.Nudge]
 * (make the screen draw a frame) and [Action.Fail] (end the stream and say which stage stopped); everything else is left alone.
 */
class VideoWatchdog(private val config: Config = Config()) {
    data class Config(
        /** Without a first frame after this long, the screen is made to draw one. */
        val firstFrameMs: Long = 2_000,
        /** A keyframe request (PLI) not answered by a frame after this long makes the screen draw one. */
        val keyframeWaitMs: Long = 1_000,
        val nudgeEveryMs: Long = 3_000,
        val maxNudges: Int = 3,
        /** Frames reach the encoder and none comes out for this long. */
        val encoderStallMs: Long = 5_000,
        /** Nudges used up and still waiting for this long: the capture gives nothing. */
        val noPictureMs: Long = 12_000
    )

    /** Cumulative counters from libwebrtc's stats; [captured] is what the screen capture delivered to the encoder. */
    data class Sample(
        val atMs: Long, val captured: Long, val encoded: Long, val bytesSent: Long, val pliCount: Long,
        val width: Int = 0, val height: Int = 0, val encoder: String? = null
    )

    sealed interface Action {
        object None : Action
        data class Nudge(val why: String) : Action
        data class Fail(val message: String) : Action
    }

    private var started = false
    private var failed = false
    private var base: Sample? = null
    private var startedAt = 0L
    private var lastFrameAt = 0L
    private var everFramed = false
    private var pendingSince = NEVER
    private var nudges = 0
    private var lastNudgeAt = NEVER

    /** The media connection is up and the capture has just started. */
    @Synchronized fun start(atMs: Long) {
        started = true; failed = false; base = null; startedAt = atMs; lastFrameAt = atMs
        everFramed = false; pendingSince = NEVER; nudges = 0; lastNudgeAt = NEVER
    }

    @Synchronized fun sample(now: Sample): Action {
        if (!started || failed) return Action.None
        val before = base
        base = now
        if (before == null) {
            if (now.encoded > 0) { everFramed = true; lastFrameAt = now.atMs }
            return Action.None
        }
        // A counter that went back means a new sender: watch it from here.
        if (now.encoded < before.encoded || now.captured < before.captured) {
            everFramed = now.encoded > 0; lastFrameAt = now.atMs; pendingSince = NEVER; nudges = 0
            return Action.None
        }
        if (now.encoded > before.encoded) {
            everFramed = true; lastFrameAt = now.atMs; pendingSince = NEVER; nudges = 0
            return Action.None
        }
        if (now.pliCount > before.pliCount && pendingSince == NEVER) pendingSince = now.atMs
        val idle = now.atMs - lastFrameAt
        if (now.captured > before.captured) {
            // The screen delivers frames and nothing comes out of the encoder.
            if (idle >= config.encoderStallMs) return fail("The phone's video encoder produced no picture (encoder ${now.encoder ?: "unknown"}, ${now.width}x${now.height}). Try a lower resolution.")
            return Action.None
        }
        val waitingSince = if (!everFramed) startedAt else pendingSince
        val wantsFrame = if (!everFramed) idle >= config.firstFrameMs else pendingSince != NEVER && now.atMs - pendingSince >= config.keyframeWaitMs
        if (wantsFrame && nudges < config.maxNudges && (lastNudgeAt == NEVER || now.atMs - lastNudgeAt >= config.nudgeEveryMs)) {
            nudges++; lastNudgeAt = now.atMs
            return Action.Nudge(if (!everFramed) "no first frame yet" else "a keyframe was asked for and the screen is still")
        }
        if (wantsFrame && nudges >= config.maxNudges && waitingSince != NEVER && now.atMs - waitingSince >= config.noPictureMs)
            return fail("The phone's screen capture produced no picture. Keep the screen on and start again.")
        return Action.None
    }

    private fun fail(message: String): Action { failed = true; return Action.Fail(message) }

    /** One line for the log: where the frames are. */
    fun describe(sample: Sample): String =
        "video: captured ${sample.captured}, encoded ${sample.encoded}, sent ${sample.bytesSent / 1000} KB, PLI ${sample.pliCount}, " +
            "${sample.width}x${sample.height}, encoder ${sample.encoder ?: "unknown"}"

    private companion object { const val NEVER = Long.MIN_VALUE }
}
