package com.vibelight.host.discovery

object LanDiscoveryProtocol {
    const val QUERY_PREFIX_CANONICAL = "VBL-RTC-QUERY/1\n"
    const val QUERY_PREFIX_LEGACY = "VBL-RTC-QUERY/1 "
    const val HOST_PREFIX_CANONICAL = "VBL-RTC-HOST/1\n"
    const val DEFAULT_DISCOVERY_PORT = 8001
    const val DEFAULT_SIGNALING_PORT = 8000

    fun parseQueryNonce(packet: String): String? {
        val raw = when {
            packet.startsWith(QUERY_PREFIX_CANONICAL) ->
                packet.removePrefix(QUERY_PREFIX_CANONICAL).substringBefore('\n').trim('\u0000', '\r', ' ')
            packet.startsWith(QUERY_PREFIX_LEGACY) ->
                packet.removePrefix(QUERY_PREFIX_LEGACY).trim('\u0000', '\r', '\n', ' ')
            else -> return null
        }
        if (raw.length !in 8..64) return null
        if (!raw.all { it.isLetterOrDigit() || it == '-' || it == '_' }) return null
        return raw
    }

    fun buildHostReply(nonce: String, hostName: String, signalingPort: Int = DEFAULT_SIGNALING_PORT): String {
        val safePort = signalingPort.coerceIn(1, 65535)
        val safeName = hostName.replace("\r", "").replace("\n", "").trim().ifEmpty { "Android" }
        return "${HOST_PREFIX_CANONICAL}$nonce\n$safePort\n$safeName"
    }
}
