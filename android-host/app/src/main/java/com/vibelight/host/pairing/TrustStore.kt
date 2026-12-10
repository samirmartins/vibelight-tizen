package com.vibelight.host.pairing

import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap

data class TrustedTv(
    val id: String,
    val name: String,
    val token: String,
    val pairedAtMs: Long
)

data class PendingPairing(
    val tvId: String,
    val tvName: String,
    val code: String,
    val createdAtMs: Long
)

class TrustStore(
    val hostFingerprint: String = generateFingerprint()
) {
    private val trusted = ConcurrentHashMap<String, TrustedTv>()
    private val pending = ConcurrentHashMap<String, PendingPairing>()
    private val random = SecureRandom()

    fun beginPairing(tvId: String, tvName: String): PendingPairing {
        val code = "${randomHex(4)}-${randomHex(4)}"
        val req = PendingPairing(
            tvId = tvId.ifBlank { "tv-${randomHex(4)}" },
            tvName = tvName.ifBlank { "Samsung TV" },
            code = code,
            createdAtMs = System.currentTimeMillis()
        )
        pending[req.tvId] = req
        return req
    }

    fun pendingRequests(): List<PendingPairing> = pending.values.sortedBy { it.createdAtMs }

    fun approvePairing(tvId: String): TrustedTv? {
        val req = pending.remove(tvId) ?: return null
        val tv = TrustedTv(
            id = req.tvId,
            name = req.tvName,
            token = randomHex(32),
            pairedAtMs = System.currentTimeMillis()
        )
        trusted[tv.id] = tv
        return tv
    }

    fun declinePairing(tvId: String): Boolean = pending.remove(tvId) != null

    fun authenticate(token: String): TrustedTv? = trusted.values.firstOrNull { it.token == token }

    fun listTrusted(): List<TrustedTv> = trusted.values.sortedBy { it.pairedAtMs }

    fun renameTv(tvId: String, newName: String): Boolean {
        val existing = trusted[tvId] ?: return false
        val trimmed = newName.trim()
        if (trimmed.isEmpty()) return false
        trusted[tvId] = existing.copy(name = trimmed)
        return true
    }

    fun revokeTv(tvId: String): Boolean = trusted.remove(tvId) != null

    private fun randomHex(chars: Int): String {
        val bytes = ByteArray((chars + 1) / 2)
        random.nextBytes(bytes)
        return bytes.joinToString("") { "%02x".format(it) }.take(chars)
    }

    companion object {
        fun generateFingerprint(): String {
            val seed = ByteArray(32).also { SecureRandom().nextBytes(it) }
            val digest = MessageDigest.getInstance("SHA-256").digest(seed)
            return digest.joinToString("") { "%02x".format(it) }
        }
    }
}
