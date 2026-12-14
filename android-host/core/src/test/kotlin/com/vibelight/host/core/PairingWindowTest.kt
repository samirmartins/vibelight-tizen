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
}
