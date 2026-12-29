package com.vibelight.host.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The pairing window as the phone's screen reads it, on a clock that counts from boot like Android's. */
class PairingWindowTest {
    private var now = 3_600_000L
    private val pairing = TvPairing(TvRegistry(MemoryStore()), clock = object : Clock { override fun nowMs() = now })

    @Test fun aWindowNeverOpenedIsClosed() {
        assertEquals(0L, pairing.remainingMs())
        assertFalse(pairing.isOpen())
    }

    @Test fun closingReallyCloses() {
        pairing.open()
        assertTrue(pairing.isOpen())
        pairing.close()
        assertEquals(0L, pairing.remainingMs())
        assertFalse(pairing.isOpen())
    }

    @Test fun anOpenWindowRunsOut() {
        pairing.open()
        val whole = pairing.remainingMs()
        now += whole - 1
        assertEquals(1L, pairing.remainingMs())
        now += 1_000_000
        assertEquals(0L, pairing.remainingMs())
    }

    @Test fun anOpenTimerDoesNotImplyAvailablePairing() {
        pairing.open()
        repeat(TvPairing.MAX_ATTEMPTS) {
            assertEquals(null, pairing.blockedStep())
            assertTrue(pairing.begin(1, "a".repeat(32)) != null)
            pairing.cancel(1)
        }
        assertTrue(pairing.isOpen())
        assertEquals(PairingStep.EXHAUSTED, pairing.blockedStep())
        pairing.open()
        assertEquals(null, pairing.blockedStep())
        val registry = TvRegistry(MemoryStore())
        repeat(TvRegistry.MAX_TVS) { registry.add(it.toString(16).padStart(32, '0'), "b".repeat(64)) }
        assertEquals(PairingStep.FULL, TvPairing(registry).blockedStep())
    }

    @Test fun onlyPhysicalLanAddressesAreEligible() {
        assertEquals(null, LanAddress.choose(false, false, listOf("10.0.0.9")))
        assertEquals(null, LanAddress.choose(true, true, listOf("10.0.0.9")))
        assertEquals("192.168.50.9", LanAddress.choose(true, false, listOf("127.0.0.1", "192.168.50.9")))
    }
}
