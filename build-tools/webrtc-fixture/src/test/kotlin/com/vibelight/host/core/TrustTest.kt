package com.vibelight.host.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.security.SecureRandom

class TrustTest {
    @get:Rule val folder = TemporaryFolder()

    private class ManualClock(var now: Long = 1_000_000) : Clock { override fun nowMs() = now }

    private val a = "a".repeat(32)
    private val tokenA = "b".repeat(64)

    @Test fun identityIsHexAndStaysTheSameAfterARestart() {
        val store = FileStore(folder.newFolder("s"))
        val first = HostIdentity.loadOrCreate(store)
        assertTrue(Hex.isHex(first.fingerprint, 64))
        assertEquals(first.fingerprint, HostIdentity.loadOrCreate(FileStore(File(folder.root, "s"))).fingerprint)
        assertFalse("a new identity differs", first.fingerprint == HostIdentity.loadOrCreate(MemoryStore()).fingerprint)
    }

    @Test fun aDamagedIdentityIsReportedNotReplaced() {
        val store = MemoryStore(); store.write("identity.v1", ByteArray(5))
        try { HostIdentity.loadOrCreate(store); fail() } catch (_: StoreException) { }
    }

    @Test fun registryKeepsOnlyTheDigestAndSurvivesARestart() {
        val dir = folder.newFolder("r")
        val registry = TvRegistry(FileStore(dir))
        val record = registry.add(a, tokenA)
        assertEquals("Unnamed TV aaaaaaaa", record.name)
        val saved = File(dir, "tvs.v1").readText()
        assertFalse("the token is not stored", saved.contains(tokenA))
        assertTrue(saved.contains(Hex.sha256Hex(tokenA)))
        val restarted = TvRegistry(FileStore(dir))
        assertTrue(restarted.accepts(a, tokenA))
        assertFalse(restarted.accepts(a, "c".repeat(64)))
        assertFalse(restarted.accepts("d".repeat(32), tokenA))
        assertFalse("malformed input is refused", restarted.accepts(a, "short"))
    }

    @Test fun registryRenamesRevokesAndLimitsTvs() {
        val registry = TvRegistry(MemoryStore())
        var changes = 0; registry.onChanged = { changes++ }
        registry.add(a, tokenA)
        assertTrue(registry.rename(a, "  Living room  ")); assertEquals("Living room", registry.list().single().name)
        assertFalse(registry.rename(a, "   ")); assertFalse(registry.rename("e".repeat(32), "x"))
        assertTrue(registry.revoke(a)); assertFalse(registry.revoke(a)); assertFalse(registry.accepts(a, tokenA))
        assertTrue(changes >= 3)
        repeat(16) { registry.add(Hex.random(SecureRandom(), 16), tokenA) }
        try { registry.add(Hex.random(SecureRandom(), 16), tokenA); fail("17th TV") } catch (_: IllegalStateException) { }
    }

    @Test fun aFailedWriteLeavesTheOldListInPlace() {
        val memory = MemoryStore(); var failing = false
        val store = object : SecureStore { override fun read(name: String) = memory.read(name); override fun write(name: String, data: ByteArray) { if (failing) throw StoreException("disk"); memory.write(name, data) } }
        val registry = TvRegistry(store); registry.add(a, tokenA)
        failing = true
        try { registry.add("f".repeat(32), tokenA); fail() } catch (_: StoreException) { }
        assertEquals(1, registry.count())
    }

    @Test fun aDamagedTvListIsReported() {
        val store = MemoryStore(); store.write("tvs.v1", "{not json".toByteArray())
        try { TvRegistry(store).list(); fail() } catch (_: StoreException) { }
    }

    // ---- pairing: the PC gateway's rules (TvPairingTest) ----

    private fun rig(): Triple<TvPairing, TvRegistry, ManualClock> {
        val clock = ManualClock(); val registry = TvRegistry(MemoryStore())
        return Triple(TvPairing(registry, clock), registry, clock)
    }
    private val nonce = "0123456789abcdef0123456789abcdef"

    @Test fun pairingIsClosedUntilTheOwnerOpensIt() {
        val (pairing, _, _) = rig()
        assertNull(pairing.begin(1, nonce))
        pairing.open()
        assertNull("no client", pairing.begin(0, nonce)); assertNull("bad nonce", pairing.begin(1, "not-random-hex"))
        val request = pairing.begin(1, nonce)!!
        assertEquals(32, request.id.length); assertEquals(request.id.substring(0, 4) + "-" + request.id.substring(4, 8), request.code)
        pairing.close(); assertNull(pairing.begin(2, nonce))
    }

    @Test fun onlyOneRequestIsOpenAndOnlyItsOwnerCanApprove() {
        val (pairing, registry, clock) = rig(); pairing.open()
        val request = pairing.begin(1, nonce)!!
        assertNull("a second TV does not replace it", pairing.begin(2, nonce))
        assertNull("another socket cannot approve", pairing.approve(2, request.id))
        assertNull("wrong request", pairing.approve(1, "0".repeat(32)))
        assertTrue(pairing.waiting(1, request.id))
        pairing.cancel(2); assertTrue("a foreign close does not cancel", pairing.waiting(1, request.id))
        val credential = pairing.approve(1, request.id)!!
        assertTrue(Hex.isHex(credential.deviceId, 32) && Hex.isHex(credential.token, 64))
        assertTrue(registry.accepts(credential.deviceId, credential.token))
        assertNull("replay", pairing.approve(1, request.id))
        assertNull("the receipt is not replaced", pairing.begin(2, nonce))
        assertTrue(pairing.active(1)); clock.now += 11_000; assertFalse("the receipt has a lifetime", pairing.active(1))
    }

    @Test fun anExpiredRequestCannotBeApproved() {
        val (pairing, _, clock) = rig(); pairing.open()
        val request = pairing.begin(1, nonce)!!
        clock.now += TvPairing.WINDOW_MS + 1
        assertNull(pairing.approve(1, request.id)); assertFalse(pairing.isOpen())
        assertEquals(0, pairing.remainingMs())
    }

    @Test fun eightRequestsPerWindowAndSixteenTvs() {
        val (pairing, _, clock) = rig(); pairing.open()
        repeat(8) { assertNotNull(pairing.begin(1, nonce)); clock.now += TvPairing.WINDOW_MS / 20; pairing.cancel(1) }
        assertNull("the ninth request in one window", pairing.begin(1, nonce))
        pairing.open(); assertNotNull("opening again resets the count", pairing.begin(1, nonce))
    }

    @Test fun aFullTvListStopsNewRequests() {
        val (pairing, registry, _) = rig(); pairing.open()
        repeat(16) { registry.add(Hex.random(SecureRandom(), 16), tokenA) }
        assertNull(pairing.begin(1, nonce))
    }

    @Test fun credentialsAreSavedBeforeTheyAreHandedOver() {
        val memory = MemoryStore(); var failing = false
        val store = object : SecureStore { override fun read(name: String) = memory.read(name); override fun write(name: String, data: ByteArray) { if (failing) throw StoreException("disk"); memory.write(name, data) } }
        val pairing = TvPairing(TvRegistry(store), ManualClock()); pairing.open()
        val request = pairing.begin(1, nonce)!!
        failing = true
        try { pairing.approve(1, request.id); fail() } catch (_: StoreException) { }
        assertTrue("still waiting, nothing was handed out", pairing.waiting(1, request.id))
    }
}
