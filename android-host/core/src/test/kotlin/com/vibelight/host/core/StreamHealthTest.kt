package com.vibelight.host.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class StreamHealthTest {
    private class Rig {
        val stats = ArrayList<Triple<Int, Double, Double>>(); val quality = ArrayList<Boolean>()
        val health = StreamHealth({ f, m, x -> stats.add(Triple(f, m, x)) }, { quality.add(it) })
        var frames = 0L; var encodeSec = 0.0; var sent = 0L; var lost = 0L
        fun second(framesThisSecond: Int = 60, msPerFrame: Double = 4.0, sentPackets: Int = 1000, lostPackets: Int = 0, rtt: Double? = 5.0) {
            frames += framesThisSecond; encodeSec += framesThisSecond * msPerFrame / 1000.0; sent += sentPackets; lost += lostPackets
            health.sample(StreamHealth.Sample(frames, encodeSec, sent, lost, rtt))
        }
    }

    @Test fun reportsTheEncodeTimeEveryTwoSeconds() {
        val r = Rig(); r.second(); r.second(); r.second(); r.second()
        assertEquals("the first sample only sets the baseline, two more fill a window", 1, r.stats.size)
        val (frames, mean, max) = r.stats.single()
        assertEquals(120, frames); assertEquals(4.0, mean, 0.001); assertEquals(4.0, max, 0.001)
        r.second(); assertEquals(2, r.stats.size); assertEquals(120, r.stats[1].first)
    }

    @Test fun theMaximumIsAtLeastTheMeanAndTracksTheWorstSecond() {
        val r = Rig(); r.second(); r.second(msPerFrame = 2.0); r.second(msPerFrame = 8.0)
        val (_, mean, max) = r.stats.single()
        assertEquals(5.0, mean, 0.001); assertEquals(8.0, max, 0.001); assertTrue(max >= mean)
    }

    @Test fun aSecondWithoutFramesSendsNoStats() {
        val r = Rig(); r.second(); r.second(framesThisSecond = 0); r.second(framesThisSecond = 0)
        assertTrue(r.stats.isEmpty())
    }

    @Test fun valuesStayInsideWhatTheTvAccepts() {
        val r = Rig(); r.second(); r.second(framesThisSecond = 1, msPerFrame = 5000.0); r.second(framesThisSecond = 1, msPerFrame = 5000.0)
        val (_, mean, max) = r.stats.single(); assertTrue(mean <= 1000.0 && max <= 1000.0)
        val message = Protocol.hostStats(r.stats[0].first, mean, max); assertEquals(5, message.length())
    }

    @Test fun oneBadSecondIsNotAWarningButThreeAre() {
        val r = Rig(); r.second()
        r.second(lostPackets = 100); r.second(); assertTrue("a single bad second is forgotten", r.quality.isEmpty())
        r.second(lostPackets = 100); r.second(lostPackets = 100); assertTrue(r.quality.isEmpty()); r.second(lostPackets = 100)
        assertEquals(listOf(true), r.quality); assertTrue(r.health.poor)
    }

    @Test fun aHighRoundTripAloneMakesTheConnectionPoor() {
        val r = Rig(); r.second(); repeat(3) { r.second(rtt = 300.0) }
        assertEquals(listOf(true), r.quality)
    }

    @Test fun recoveryNeedsFiveGoodSecondsAndIsAnnouncedOnce() {
        val r = Rig(); r.second(); repeat(3) { r.second(lostPackets = 200) }
        repeat(4) { r.second() }; assertEquals(listOf(true), r.quality)
        r.second(); assertEquals(listOf(true, false), r.quality); assertFalse(r.health.poor)
        repeat(10) { r.second() }; assertEquals(2, r.quality.size)
    }

    @Test fun aRestartedSenderStartsAgainWithoutFakeSpikes() {
        val r = Rig(); r.second(); r.second(); r.second()
        val statsBefore = r.stats.size
        r.health.sample(StreamHealth.Sample(10, 0.04, 10, 0, 5.0)) // counters went back
        assertEquals(statsBefore, r.stats.size); assertTrue(r.quality.isEmpty())
    }

    @Test fun anUnknownRoundTripIsNotPoor() { val r = Rig(); r.second(); repeat(6) { r.second(rtt = null) }; assertTrue(r.quality.isEmpty()) }

    @Test fun localSenderTimingSkipsMissingIdleAndResetIntervals() {
        val timing = SenderTiming()
        assertEquals(null, timing.sample(10, 0.1))
        assertEquals(3.0, timing.sample(20, 0.13)!!, 0.001)
        assertEquals(null, timing.sample(20, 0.13))
        assertEquals(null, timing.sample(1, 0.001))
        assertEquals(null, timing.sample(4, null))
        assertEquals(null, timing.sample(5, 0.02))
        assertEquals(null, timing.sample(7, 0.01))
        assertEquals(0.0, timing.sample(9, 0.01)!!, 0.001)
    }
}
