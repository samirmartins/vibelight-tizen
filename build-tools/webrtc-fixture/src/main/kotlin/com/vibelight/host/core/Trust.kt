package com.vibelight.host.core

import org.json.JSONArray
import org.json.JSONObject
import java.security.SecureRandom

data class TvRecord(val deviceId: String, val tokenDigest: String, val name: String, val pairedAtMs: Long, val lastSeenMs: Long)

/**
 * The TVs allowed to connect. Tokens are never kept: only their SHA-256, compared in constant time. Every change reaches the
 * store before the list changes, so a failed write leaves the old list in place.
 */
class TvRegistry(private val store: SecureStore, private val wallClock: () -> Long = System::currentTimeMillis) {
    private val lock = Any()
    private var records: List<TvRecord>? = null

    /** Called after any change (the screen refreshes; a revoked TV's connection closes). */
    @Volatile var onChanged: () -> Unit = {}

    private fun load(): List<TvRecord> = synchronized(lock) {
        records?.let { return it }
        val raw = store.read(FILE)
        val parsed = if (raw == null) emptyList() else try {
            val root = JSONObject(String(raw, Charsets.UTF_8))
            if (root.getInt("version") != 1) throw StoreException("Unsupported trusted TV storage")
            val array = root.getJSONArray("tvs")
            (0 until array.length()).map { index ->
                val item = array.getJSONObject(index)
                TvRecord(item.getString("id"), item.getString("digest"), item.getString("name"), item.getLong("paired"), item.getLong("seen"))
                    .also { if (!Hex.isHex(it.deviceId, 32) || !Hex.isHex(it.tokenDigest, 64)) throw StoreException("Invalid trusted TV storage") }
            }
        } catch (error: StoreException) { throw error } catch (error: Exception) { throw StoreException("Invalid trusted TV storage", error) }
        records = parsed
        parsed
    }

    private fun persist(next: List<TvRecord>) {
        val array = JSONArray()
        for (record in next) array.put(JSONObject().put("id", record.deviceId).put("digest", record.tokenDigest).put("name", record.name)
            .put("paired", record.pairedAtMs).put("seen", record.lastSeenMs))
        store.write(FILE, JSONObject().put("version", 1).put("tvs", array).toString().toByteArray(Charsets.UTF_8))
        records = next
    }

    fun list(): List<TvRecord> = load().sortedBy { it.pairedAtMs }

    fun count(): Int = load().size

    fun add(deviceId: String, token: String): TvRecord = synchronized(lock) {
        val current = load()
        if (current.size >= MAX_TVS) throw IllegalStateException("The TV list is full")
        if (current.any { it.deviceId == deviceId }) throw IllegalStateException("Duplicate TV identity")
        val now = wallClock()
        val record = TvRecord(deviceId, Hex.sha256Hex(token), "Unnamed TV ${deviceId.take(8)}", now, now)
        persist(current + record)
        record
    }.also { onChanged() }

    fun accepts(deviceId: String, token: String): Boolean {
        if (!Hex.isHex(deviceId, 32) || !Hex.isHex(token, 64)) return false
        val record = load().firstOrNull { it.deviceId == deviceId }
        // Compare against a digest even for an unknown TV, so the time does not tell which identities exist.
        return Hex.sameText(record?.tokenDigest ?: ABSENT_DIGEST, Hex.sha256Hex(token)) && record != null
    }

    fun touch(deviceId: String): Unit = synchronized(lock) {
        val current = load()
        val index = current.indexOfFirst { it.deviceId == deviceId }
        if (index < 0) return
        try { persist(current.toMutableList().also { it[index] = it[index].copy(lastSeenMs = wallClock()) }) } catch (_: StoreException) { /* Only the last-seen time is lost. */ }
    }.also { onChanged() }

    fun rename(deviceId: String, name: String): Boolean = synchronized(lock) {
        val trimmed = name.trim()
        val current = load()
        val index = current.indexOfFirst { it.deviceId == deviceId }
        if (index < 0 || trimmed.isEmpty() || trimmed.length > 64 || trimmed.any { it.isISOControl() }) return false
        persist(current.toMutableList().also { it[index] = it[index].copy(name = trimmed) })
        true
    }.also { if (it) onChanged() }

    fun revoke(deviceId: String): Boolean = synchronized(lock) {
        val current = load()
        if (current.none { it.deviceId == deviceId }) return false
        persist(current.filterNot { it.deviceId == deviceId })
        true
    }.also { if (it) onChanged() }

    companion object {
        const val MAX_TVS = 16
        private const val FILE = "tvs.v1"
        private val ABSENT_DIGEST = "0".repeat(64)
    }
}

class PairingRequest(val client: Long, val id: String, val nonce: String, val code: String, val deadlineMs: Long)
class Credential(val deviceId: String, val token: String)

/**
 * The window in which a TV may ask to be paired and the one request it may have open, with the same limits as the PC
 * gateway: 15 minutes, one request at a time, 8 requests per window, 16 TVs.
 */
class TvPairing(
    private val registry: TvRegistry,
    private val clock: Clock = MonotonicClock,
    private val random: SecureRandom = SecureRandom()
) {
    private val lock = Any()
    private var windowEndMs = Long.MIN_VALUE
    private var pending: PairingRequest? = null
    private var granted = false
    private var attempts = 0

    fun open(): Unit = synchronized(lock) {
        windowEndMs = clock.nowMs() + WINDOW_MS; pending = null; granted = false; attempts = 0
    }

    fun close(): Unit = synchronized(lock) { windowEndMs = Long.MIN_VALUE; pending = null }

    // Compared before subtracting: "closed" is Long.MIN_VALUE, and subtracting a clock from it overflows to a huge time.
    fun remainingMs(): Long = synchronized(lock) { val now = clock.nowMs(); if (windowEndMs > now) windowEndMs - now else 0 }

    fun isOpen(): Boolean = remainingMs() > 0

    fun blockedStep(): PairingStep? = synchronized(lock) {
        when {
            registry.count() >= TvRegistry.MAX_TVS -> PairingStep.FULL
            isOpen() && attempts >= MAX_ATTEMPTS -> PairingStep.EXHAUSTED
            else -> null
        }
    }

    fun begin(client: Long, nonce: String): PairingRequest? = synchronized(lock) {
        val now = clock.nowMs()
        if (client == 0L || !Hex.isHex(nonce, 32) || now >= windowEndMs || registry.count() >= TvRegistry.MAX_TVS || attempts >= MAX_ATTEMPTS) return null
        pending?.let { if (now < it.deadlineMs) return null }
        val id = Hex.random(random, 16)
        val request = PairingRequest(client, id, nonce, id.substring(0, 4) + "-" + id.substring(4, 8), windowEndMs)
        pending = request; granted = false; attempts++
        request
    }

    fun waiting(client: Long, id: String): Boolean = synchronized(lock) {
        val request = pending
        request != null && request.client == client && request.id == id && !granted && clock.nowMs() < request.deadlineMs
    }

    fun active(client: Long): Boolean = synchronized(lock) {
        val request = pending
        request != null && request.client == client && clock.nowMs() < request.deadlineMs
    }

    /** The credential is saved before it is returned, so the TV never holds one the PC has not kept. */
    fun approve(client: Long, id: String): Credential? = synchronized(lock) {
        val now = clock.nowMs()
        val request = pending ?: return null
        if (request.client != client || request.id != id || granted || now >= request.deadlineMs || now >= windowEndMs || registry.count() >= TvRegistry.MAX_TVS) return null
        val credential = Credential(Hex.random(random, 16), Hex.random(random, 32))
        registry.add(credential.deviceId, credential.token)
        granted = true
        pending = PairingRequest(request.client, request.id, request.nonce, request.code, now + RECEIPT_MS)
        credential
    }

    fun cancel(client: Long): Unit = synchronized(lock) { if (pending?.client == client) pending = null }

    companion object {
        const val WINDOW_MS = 15L * 60 * 1000
        const val RECEIPT_MS = 10_000L
        const val MAX_ATTEMPTS = 8
    }
}
