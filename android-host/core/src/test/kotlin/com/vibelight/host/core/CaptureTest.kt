package com.vibelight.host.core

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CaptureTest {
    @Test fun ringHandsBackWhatWasWrittenInOrder() {
        val ring = PcmRing(16)
        ring.write(byteArrayOf(1, 2, 3, 4, 5), 0, 5)
        val out = ByteArray(4); assertEquals(4, ring.readFrame(out, 4)); assertArrayEquals(byteArrayOf(1, 2, 3, 4), out)
        ring.write(byteArrayOf(6, 7), 0, 2)
        val rest = ByteArray(3); assertEquals(3, ring.readFrame(rest, 3)); assertArrayEquals(byteArrayOf(5, 6, 7), rest)
    }

    @Test fun anEmptyRingGivesSilenceNotStaleSound() {
        val ring = PcmRing(16); val out = ByteArray(6) { 9 }
        assertEquals(0, ring.readFrame(out, 6)); assertTrue(out.all { it.toInt() == 0 }); assertEquals(6, ring.silentBytes)
        ring.write(byteArrayOf(1, 2), 0, 2); val mixed = ByteArray(5) { 9 }
        assertEquals(2, ring.readFrame(mixed, 5)); assertArrayEquals(byteArrayOf(1, 2, 0, 0, 0), mixed)
    }

    @Test fun aSlowConsumerLosesTheOldestSoundAndTheDelayStaysBounded() {
        val ring = PcmRing(8)
        ring.write(ByteArray(6) { (it + 1).toByte() }, 0, 6); ring.write(ByteArray(6) { (it + 7).toByte() }, 0, 6)
        assertEquals(8, ring.available()); assertEquals(4, ring.droppedBytes)
        val out = ByteArray(8); ring.readFrame(out, 8)
        assertArrayEquals("the newest eight bytes survive", byteArrayOf(5, 6, 7, 8, 9, 10, 11, 12), out)
        val big = PcmRing(4); big.write(ByteArray(10) { it.toByte() }, 0, 10)
        val last = ByteArray(4); big.readFrame(last, 4); assertArrayEquals(byteArrayOf(6, 7, 8, 9), last)
    }

    @Test fun clearingDropsWhatWaits() { val ring = PcmRing(8); ring.write(ByteArray(5), 0, 5); ring.clear(); assertEquals(0, ring.available()) }

    @Test fun captureIsRefusedUntilTheOwnerGrantsIt() {
        val gate = ProjectionGate(singleUse = false)
        assertFalse(gate.acquire()); assertEquals(ProjectionGate.State.NEEDED, gate.state)
    }

    @Test fun beforeAndroid14ThePermissionIsReusedForTheNextStream() {
        val gate = ProjectionGate(singleUse = false); gate.grant()
        assertTrue(gate.acquire()); assertFalse("one stream at a time", gate.acquire())
        gate.release(); assertEquals(ProjectionGate.State.ARMED, gate.state); assertTrue(gate.acquire())
    }

    @Test fun fromAndroid14EachStreamNeedsANewApproval() {
        val gate = ProjectionGate(singleUse = true); gate.grant()
        assertTrue(gate.acquire()); gate.release()
        assertEquals(ProjectionGate.State.NEEDED, gate.state); assertFalse("the used permission cannot start another stream", gate.acquire())
        gate.grant(); assertTrue(gate.acquire())
    }

    @Test fun aRevokedPermissionEndsEverythingAndIsAnnounced() {
        val gate = ProjectionGate(singleUse = false); val seen = ArrayList<ProjectionGate.State>(); gate.onChange = { seen.add(it) }
        gate.grant(); gate.acquire(); gate.revoke()
        assertEquals(listOf(ProjectionGate.State.ARMED, ProjectionGate.State.IN_USE, ProjectionGate.State.NEEDED), seen)
        gate.release(); assertEquals("releasing after a revoke changes nothing", ProjectionGate.State.NEEDED, gate.state)
    }

    @Test fun grantingWhileStreamingDoesNotInterrupt() { val gate = ProjectionGate(false); gate.grant(); gate.acquire(); gate.grant(); assertEquals(ProjectionGate.State.IN_USE, gate.state) }

    @Test fun aWideScreenFitsTheModeWithoutStretching() {
        assertEquals(CaptureSize.Size(1920, 864), CaptureSize.fit(2400, 1080, 1920, 1080))
        assertEquals(CaptureSize.Size(1920, 1080), CaptureSize.fit(1920, 1080, 1920, 1080))
        assertEquals("a portrait screen keeps its shape", CaptureSize.Size(480, 1080), CaptureSize.fit(1080, 2400, 1920, 1080))
        assertEquals(CaptureSize.Size(1280, 592), CaptureSize.fit(2340, 1080, 1280, 720))
    }

    @Test fun captureSizesAreInsideTheModeAndAlignedForTheEncoder() {
        // Hardware H.264 encoders differ in the width and height they accept (some need multiples of 16) and the phone
        // has no software encoder to fall back on: a size they refuse means a stream with sound and no picture.
        for ((w, h) in listOf(1081 to 2401, 3200 to 1440, 720 to 1560, 1600 to 720, 1080 to 2400, 1440 to 3120)) for ((mw, mh) in listOf(1920 to 1080, 1280 to 720, 854 to 480)) {
            val size = CaptureSize.fit(w, h, mw, mh)
            assertTrue("$w x $h in $mw x $mh -> $size", size.width <= mw && size.height <= mh)
            assertTrue("width of $size", size.width % 16 == 0 || size.width == mw)
            assertTrue("height of $size", size.height % 16 == 0 || size.height == mh)
        }
    }

    @Test fun theScreensShapeSurvivesTheAlignment() {
        for ((w, h) in listOf(1080 to 2400, 1440 to 3120, 2400 to 1080, 1600 to 720, 1081 to 2401)) for ((mw, mh) in listOf(1920 to 1080, 1280 to 720)) {
            val size = CaptureSize.fit(w, h, mw, mh)
            val error = Math.abs(size.width.toDouble() / size.height - w.toDouble() / h) / (w.toDouble() / h)
            assertTrue("$w x $h in $mw x $mh -> $size is ${"%.1f".format(error * 100)}% off", error < 0.03)
        }
    }

    @Test fun boundsIncludeBothOrientations() {
        assertEquals(CaptureSize.Size(480, 864), CaptureSize.minimum(2400, 1080, 1920, 1080))
        for (mode in AndroidProfile.modes) {
            val min = CaptureSize.minimum(1080, 2400, mode.width, mode.height)
            for ((x, y) in listOf(1080 to 2400, 2400 to 1080)) {
                val size = CaptureSize.fit(x, y, mode.width, mode.height)
                assertTrue(size.width in min.width..mode.width && size.height in min.height..mode.height)
            }
        }
    }
}
