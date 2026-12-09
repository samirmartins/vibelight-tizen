package com.vibelight.host.discovery

object LanDiscoveryProtocol {
    const val QUERY_PREFIX = "VBL-RTC-QUERY/1 "
    const val HOST_PREFIX = "VBL-RTC-HOST/1 "
    const val DEFAULT_DISCOVERY_PORT = 8001
    const val DEFAULT_SIGNALING_PORT = 8000

    fun parseQueryNonce(packet: String): String? {
        if (!packet.startsWith(QUERY_PREFIX)) return null
        val nonce = packet.removePrefix(QUERY_PREFIX).trim()
        if (nonce.length !in 4..64) return null
        if (!nonce.all { it.isLetterOrDigit() || it == '-' || it == '_' }) return null
        return nonce
    }

    fun buildHostReply(nonce: String, hostName: String, signalingPort: Int = DEFAULT_SIGNALING_PORT): String {
        val safePort = signalingPort.coerceIn(1, 65535)
        val safeName = hostName.replace("\r", "").replace("\n", "").trim().ifEmpty { "Android" }
        return "${HOST_PREFIX}nonce=$nonce port=$safePort deviceKind=android name=$safeName"
    }
}
