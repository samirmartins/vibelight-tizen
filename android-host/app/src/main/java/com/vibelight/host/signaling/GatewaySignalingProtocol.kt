package com.vibelight.host.signaling

import com.vibelight.host.apps.HostAppItem
import com.vibelight.host.pairing.PendingPairing
import com.vibelight.host.pairing.TrustStore

data class SignalingResponse(
    val json: String,
    val startedAppId: Int? = null,
    val remoteAnswerSdp: String? = null,
    val remoteCandidate: String? = null,
    val disconnected: Boolean = false,
    val pendingPairing: PendingPairing? = null
)

/**
 * Pure Kotlin handler for VibeLight Gateway v1 signaling messages (unit-testable without Android sockets).
 */
class GatewaySignalingProtocol(
    private val hostNameProvider: () -> String,
    private val trustStore: TrustStore,
    private val catalogProvider: () -> List<HostAppItem>,
    private val offerProvider: (Int) -> String = { "" }
) {
    fun handleMessage(rawJson: String): SignalingResponse {
        val type = extractString(rawJson, "type") ?: "probe"
        return when (type) {
            "probe" -> SignalingResponse(buildStatusJson(authenticated = false, state = "idle"))
            "pair-tv" -> {
                val tvId = extractString(rawJson, "tvId") ?: ""
                val tvName = extractString(rawJson, "tvName") ?: "Samsung TV"
                val req = trustStore.beginPairing(tvId, tvName)
                val json = "{\"version\":1,\"type\":\"pairing-pending\",\"tvId\":\"${esc(req.tvId)}\"," +
                    "\"code\":\"${esc(req.code)}\",\"fingerprint\":\"${esc(trustStore.hostFingerprint)}\"}"
                SignalingResponse(json, pendingPairing = req)
            }
            "authenticate" -> {
                val token = extractString(rawJson, "token") ?: ""
                val tv = trustStore.authenticate(token)
                if (tv == null) {
                    SignalingResponse(
                        "{\"version\":1,\"type\":\"authentication-required\",\"deviceKind\":\"android\"," +
                            "\"fingerprint\":\"${esc(trustStore.hostFingerprint)}\"}"
                    )
                } else {
                    SignalingResponse(buildStatusJson(authenticated = true, state = "idle"))
                }
            }
            "list-apps" -> {
                val apps = catalogProvider()
                val appsJson = apps.joinToString(",") {
                    "{\"id\":${it.id},\"title\":\"${esc(it.title)}\",\"packageName\":\"${esc(it.packageName)}\",\"isGame\":${it.isGame}}"
                }
                SignalingResponse("{\"version\":1,\"type\":\"apps-list\",\"apps\":[$appsJson]}")
            }
            "start-session" -> {
                val appId = extractInt(rawJson, "appId") ?: 1
                val sdp = offerProvider(appId)
                val json = "{\"version\":1,\"type\":\"offer\",\"appId\":$appId,\"sdp\":\"${esc(sdp)}\"}"
                SignalingResponse(json, startedAppId = appId)
            }
            "answer" -> {
                val sdp = extractString(rawJson, "sdp") ?: ""
                SignalingResponse(
                    "{\"version\":1,\"type\":\"session-status\",\"state\":\"streaming\",\"controllerMode\":\"phone-direct\"}",
                    remoteAnswerSdp = sdp
                )
            }
            "candidate" -> {
                val cand = extractString(rawJson, "candidate") ?: ""
                SignalingResponse(
                    "{\"version\":1,\"type\":\"candidate-ack\"}",
                    remoteCandidate = cand
                )
            }
            "request-keyframe" -> {
                SignalingResponse("{\"version\":1,\"type\":\"keyframe-ack\"}")
            }
            "disconnect-stream" -> {
                SignalingResponse(
                    "{\"version\":1,\"type\":\"session-status\",\"state\":\"idle\"}",
                    disconnected = true
                )
            }
            else -> SignalingResponse(buildStatusJson(authenticated = false, state = "idle"))
        }
    }

    fun buildStatusJson(authenticated: Boolean, state: String): String {
        val apps = catalogProvider()
        val appsJson = apps.joinToString(",") { "{\"id\":${it.id},\"title\":\"${esc(it.title)}\"}" }
        return "{\"version\":1,\"type\":\"gateway-status\",\"deviceKind\":\"android\"," +
            "\"hostname\":\"${esc(hostNameProvider())}\"," +
            "\"fingerprint\":\"${esc(trustStore.hostFingerprint)}\"," +
            "\"authenticated\":$authenticated," +
            "\"state\":\"${esc(state)}\"," +
            "\"capabilities\":{\"video\":[\"H264\",\"HEVC\"],\"audio\":[\"OPUS\"],\"controller\":\"phone-direct\"}," +
            "\"apps\":[$appsJson]}"
    }

    private fun extractString(json: String, key: String): String? {
        val regex = Regex("\"$key\"\\s*:\\s*\"((?:\\\\.|[^\"\\\\])*)\"")
        return regex.find(json)?.groupValues?.get(1)
            ?.replace("\\r", "\r")?.replace("\\n", "\n")?.replace("\\\"", "\"")?.replace("\\\\", "\\")
    }

    private fun extractInt(json: String, key: String): Int? {
        val regex = Regex("\"$key\"\\s*:\\s*(\\d+)")
        return regex.find(json)?.groupValues?.get(1)?.toIntOrNull()
    }

    private fun esc(s: String): String =
        s.replace("\\", "\\\\").replace("\"", "\\\"").replace("\r", "\\r").replace("\n", "\\n")
}
