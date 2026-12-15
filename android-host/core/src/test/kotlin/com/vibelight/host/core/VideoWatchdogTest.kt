package com.vibelight.host.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A stream whose sound plays and whose picture never comes shows nothing on the TV and says nothing anywhere. The
 * watchdog reads the sender's counters once a second and says what to do: leave it be, make the screen draw a frame
 * (a static screen gives the encoder nothing, so a requested keyframe never comes), or end the stream with the stage
 * that stopped.
 */
class VideoWatchdogTest {
    private class Rig(config: VideoWatchdog.Config = VideoWatchdog.Config()) {
        val dog = VideoWatchdog(config)
        var captured = 0L; var encoded = 0L; var plis = 0L; var now = 0L
        fun second(frames: Int = 0, captures: Int = frames, pli: Int = 0, width: Int = 1920, height: Int = 1080, encoder: String? = "OMX.test.avc"): VideoWatchdog.Action {
            now += 1000; captured += captures; encoded += frames; plis += pli
            return dog.sample(VideoWatchdog.Sample(now, captured, encoded, encoded * 1000, plis, width, height, encoder))
        }
    }
    private val none = VideoWatchdog.Action.None

    @Test fun saysNothingBeforeTheStreamHasStarted() {
        val r = Rig(); repeat(30) { assertEquals(none, r.second()) }
    }

    @Test fun aStreamWithFramesIsLeftAlone() {
        val r = Rig(); r.dog.start(0)
        repeat(60) { assertEquals(none, r.second(frames = 60, pli = it % 5)) }
    }

    @Test fun aStaticScreenAfterItsFirstFrameIsLeftAlone() {
        val r = Rig(); r.dog.start(0); r.second(frames = 1)
        repeat(60) { assertEquals("the picture is complete, nothing needs to be drawn again", none, r.second()) }
    }

    @Test fun aFirstFrameThatDoesNotComeMakesTheScreenDrawOne() {
        val r = Rig(); r.dog.start(0)
        assertEquals(none, r.second())
        assertTrue("two seconds without a first frame", r.second() is VideoWatchdog.Action.Nudge)
    }

    @Test fun aKeyframeRequestOnAStaticScreenMakesTheScreenDrawAFrame() {
        val r = Rig(); r.dog.start(0); r.second(frames = 1)
        repeat(3) { assertEquals(none, r.second()) }
        assertEquals("the request is noted", none, r.second(pli = 1))
        assertTrue("and not answered within a second", r.second() is VideoWatchdog.Action.Nudge)
    }

    @Test fun nudgesAreSpacedAndLimited() {
        val r = Rig(); r.dog.start(0)
        val actions = (1..11).map { r.second() }
        assertEquals("a first frame is waited for, then three nudges three seconds apart", listOf(2, 5, 8), actions.withIndex().filter { it.value is VideoWatchdog.Action.Nudge }.map { it.index + 1 })
    }

    @Test fun whenNudgesDoNotHelpTheStreamEndsSayingTheCaptureIsEmpty() {
        val r = Rig(); r.dog.start(0)
        val actions = (1..12).map { r.second() }
        val fail = actions.last() as VideoWatchdog.Action.Fail
        assertTrue(fail.message, fail.message.contains("screen capture") && fail.message.contains("no picture"))
        assertTrue("it is the only failure", actions.dropLast(1).none { it is VideoWatchdog.Action.Fail })
    }

    @Test fun framesThatReachTheEncoderButNeverComeOutNameTheEncoderAndTheSize() {
        val r = Rig(); r.dog.start(0)
        val actions = (1..5).map { r.second(frames = 0, captures = 60, width = 480, height = 1080, encoder = "OMX.vendor.avc") }
        assertTrue(actions.dropLast(1).none { it is VideoWatchdog.Action.Fail })
        val fail = actions.last() as VideoWatchdog.Action.Fail
        assertTrue(fail.message, fail.message.contains("encoder") && fail.message.contains("OMX.vendor.avc") && fail.message.contains("480x1080"))
    }

    @Test fun aFrameAfterANudgeStartsTheCountAgain() {
        val r = Rig(); r.dog.start(0); repeat(2) { r.second() }
        r.second(frames = 1)
        val again = (1..3).map { r.second() }
        assertTrue("static again, no request: nothing to do", again.all { it == none })
        r.second(pli = 1)
        assertTrue(r.second() is VideoWatchdog.Action.Nudge)
    }

    @Test fun countersThatGoBackAreANewSenderAndStartTheWatchAgain() {
        val r = Rig(); r.dog.start(0); r.second(frames = 100)
        r.captured = 0; r.encoded = 0; r.plis = 0
        assertEquals(none, r.second())
        assertEquals(none, r.second(frames = 30))
    }

    @Test fun aFailureIsReportedOnceThenTheWatchdogIsQuiet() {
        val r = Rig(); r.dog.start(0)
        val actions = (1..30).map { r.second() }
        assertEquals(1, actions.count { it is VideoWatchdog.Action.Fail })
    }

    @Test fun theLineForTheLogSaysWhereTheFramesAre() {
        val r = Rig(); r.dog.start(0); r.second(frames = 30, captures = 31, pli = 2, width = 1920, height = 1080)
        val line = r.dog.describe(VideoWatchdog.Sample(5000, 31, 30, 30_000, 2, 1920, 1080, "OMX.test.avc"))
        for (part in listOf("captured 31", "encoded 30", "1920x1080", "OMX.test.avc", "PLI 2")) assertTrue("$part in: $line", line.contains(part))
    }
}
