package com.vibelight.host.core

import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import java.util.Base64

/** Gateway protocol version 1, the one the TV client and the PC gateway speak (GatewayProtocol.cpp on the PC). */
class ProtocolError(val code: String, message: String, val requestType: String = "unknown") : RuntimeException(message)

data class StreamSettings(
    val width: Int, val height: Int, val fps: Int, val codec: String, val bitrateKbps: Int,
    val hdr: Boolean, val fullRange: Boolean, val refreshRateX100: Int, val audioChannels: Int,
    val playHostAudio: Boolean, val optimizeGames: Boolean, val captureBounds: Boolean = false
)

sealed interface ClientMessage {
    object GetApps : ClientMessage
    data class GetAppArtwork(val appId: String, val requestId: Long?, val sourceId: String?) : ClientMessage
    object StopSession : ClientMessage
    object StopHostSession : ClientMessage
    /** [type] is start-session, resume-session or switch-session. */
    data class Start(val type: String, val appId: String, val settings: StreamSettings) : ClientMessage
    data class Answer(val sessionId: Long, val sdp: String) : ClientMessage
    data class Candidate(val sessionId: Long, val candidate: String, val mid: String) : ClientMessage
}

/** What this host can stream. Settings outside it are refused, never silently changed (except HEVC without HDR, see [effective]). */
object AndroidProfile {
    data class Mode(val width: Int, val height: Int, val fps: Int, val defaultBitrateKbps: Int)

    val modes = listOf(
        Mode(1920, 1080, 60, 20000), Mode(1280, 720, 60, 12000), Mode(854, 480, 60, 4000),
        Mode(854, 480, 30, 2000), Mode(1280, 720, 30, 5000), Mode(1920, 1080, 30, 10000)
    )
    const val MAX_BITRATE_KBPS = 40000
    const val MIN_BITRATE_KBPS = 500

    /** The error text for settings this host cannot honour, or null. */
    fun check(settings: StreamSettings): String? {
        if (modes.none { it.width == settings.width && it.height == settings.height && it.fps == settings.fps })
            return if (settings.fps != 30 && settings.fps != 60) "Unsupported frame rate" else "Unsupported resolution"
        // Preserve SDR HEVC interoperability with an explicit notice; HDR and AV1 cannot be served.
        if (settings.hdr) return "Android host supports SDR video only"
        if (settings.codec != "h264" && settings.codec != "hevc") return "Android host supports H.264 video only"
        if (settings.audioChannels != 2) return "Android host supports stereo audio only"
        if (settings.bitrateKbps !in MIN_BITRATE_KBPS..MAX_BITRATE_KBPS)
            return "Android bitrate must be between $MIN_BITRATE_KBPS and $MAX_BITRATE_KBPS kbps"
        return null
    }

    /** Keep the accepted bitrate and make unsupported settings explicit rather than silently degrading quality. */
    fun effective(settings: StreamSettings): StreamSettings =
        settings.copy(codec = "h264", hdr = false, fullRange = false, optimizeGames = false)

    fun adjustmentNotice(settings: StreamSettings): String = buildList {
        if (settings.codec == "hevc") add("Android uses H.264 instead of HEVC.")
        if (settings.fullRange) add("Full-range video settings are unavailable on Android.")
        if (settings.optimizeGames) add("Android game optimization is unavailable.")
        add("Android cannot control whether the phone plays its audio.")
    }.joinToString(" ")
}

object Protocol {
    const val VERSION = 1
    const val ARTWORK_CHUNK_BYTES = 48 * 1024
    const val MAX_ARTWORK_BYTES = 8 * 1024 * 1024

    private fun envelope(type: String): JSONObject = JSONObject().put("version", VERSION).put("type", type)

    // ---- parsing -------------------------------------------------------------------------------------------------

    /** A JSON object and nothing after it; the same strictness on Android's org.json and the JVM one. */
    fun parseObject(text: String): JSONObject {
        try {
            val tokener = JSONTokener(text)
            val value = tokener.nextValue()
            if (value !is JSONObject) throw ProtocolError("invalid-json", "Message is not valid JSON")
            if (tokener.nextClean().code != 0) throw ProtocolError("invalid-json", "Message is not valid JSON")
            return value
        } catch (error: ProtocolError) { throw error } catch (_: Exception) { throw ProtocolError("invalid-json", "Message is not valid JSON") }
    }

    private fun isInteger(value: Any?) = value is Int || value is Long

    fun hasVersion(message: JSONObject): Boolean = isInteger(message.opt("version")) && (message.opt("version") as Number).toLong() == 1L

    private fun requireKeys(value: Any?, allowed: Set<String>) {
        if (value !is JSONObject) throw ProtocolError("invalid-message", "Settings must be objects")
        for (key in value.keys()) if (key !in allowed) throw ProtocolError("unsupported-settings", "Unsupported settings field")
    }

    private fun settingInteger(obj: JSONObject, key: String): Int {
        val value = obj.opt(key)
        if (!isInteger(value)) throw ProtocolError("invalid-message", "Settings must use integer values")
        val number = (value as Number).toLong()
        if (number < Int.MIN_VALUE || number > Int.MAX_VALUE) throw ProtocolError("unsupported-settings", "Settings integer is out of range")
        return number.toInt()
    }

    private fun requireString(obj: JSONObject, key: String, what: String): String {
        val value = obj.opt(key)
        if (value !is String) throw ProtocolError("invalid-message", "$what must be a string")
        return value
    }

    private fun positiveSessionId(obj: JSONObject): Long {
        val value = obj.opt("sessionId")
        if (!isInteger(value) || (value as Number).toLong() <= 0) throw ProtocolError("invalid-message", "A positive sessionId is required")
        return value.toLong()
    }

    private fun parseSettings(message: JSONObject): StreamSettings {
        val video = message.opt("video"); val audio = message.opt("audio")
        if (video !is JSONObject || audio !is JSONObject) throw ProtocolError("invalid-message", "Invalid start-session settings")
        requireKeys(message, setOf("version", "type", "appId", "video", "audio", "optimizeGames"))
        requireKeys(video, setOf("width", "height", "fps", "codec", "bitrateKbps", "hdr", "fullRange", "refreshRateX100", "captureBounds"))
        if (video.has("captureBounds") && video.opt("captureBounds") !is Boolean)
            throw ProtocolError("invalid-message", "Invalid capture bounds flag")
        requireKeys(audio, setOf("channels", "playHostAudio"))
        val codec = (video.opt("codec") as? String)?.lowercase() ?: throw ProtocolError("invalid-message", "Invalid start-session settings")
        if (codec != "h264" && codec != "hevc" && codec != "av1") throw ProtocolError("unsupported-settings", "Unsupported video codec")
        val hdr = video.opt("hdr") as? Boolean ?: throw ProtocolError("invalid-message", "Invalid start-session settings")
        var refresh = 0
        if (video.has("refreshRateX100")) {
            refresh = settingInteger(video, "refreshRateX100")
            if (refresh < 2000 || refresh > 24000) throw ProtocolError("unsupported-settings", "Unsupported refresh rate")
        }
        val settings = StreamSettings(
            settingInteger(video, "width"), settingInteger(video, "height"), settingInteger(video, "fps"), codec,
            settingInteger(video, "bitrateKbps"), hdr, video.opt("fullRange") as? Boolean ?: false, refresh,
            settingInteger(audio, "channels"), audio.opt("playHostAudio") as? Boolean ?: false, message.opt("optimizeGames") as? Boolean ?: true,
            video.opt("captureBounds") == true
        )
        AndroidProfile.check(settings)?.let { throw ProtocolError("unsupported-settings", it) }
        return settings
    }

    fun parseClient(text: String): ClientMessage {
        val message = parseObject(text)
        var type = "unknown"
        try {
            if (!hasVersion(message)) throw ProtocolError("unsupported-version", "Protocol version 1 is required")
            type = message.opt("type") as? String ?: throw ProtocolError("invalid-message", "Message fields are invalid")
            return when (type) {
                "get-apps" -> ClientMessage.GetApps
                "get-app-artwork" -> {
                    val appId = requireString(message, "appId", "appId")
                    if (appId.isEmpty()) throw ProtocolError("invalid-message", "appId must not be empty")
                    var requestId: Long? = null
                    if (message.has("requestId")) {
                        val value = message.opt("requestId")
                        if (!isInteger(value) || (value as Number).toLong() <= 0 || value.toLong() > 0xffffffffL)
                            throw ProtocolError("invalid-message", "Invalid artwork request identity")
                        requestId = value.toLong()
                    }
                    var sourceId: String? = null
                    if (message.has("sourceId")) {
                        sourceId = message.opt("sourceId") as? String ?: throw ProtocolError("invalid-message", "Invalid artwork source")
                        if (sourceId.isEmpty() || sourceId.length > 256) throw ProtocolError("invalid-message", "Invalid artwork source")
                    }
                    ClientMessage.GetAppArtwork(appId, requestId, sourceId)
                }
                "stop-session" -> ClientMessage.StopSession
                "stop-host-session" -> ClientMessage.StopHostSession
                "start-session", "resume-session", "switch-session" -> {
                    val appId = requireString(message, "appId", "appId")
                    if (appId.isEmpty()) throw ProtocolError("invalid-message", "appId must not be empty")
                    ClientMessage.Start(type, appId, parseSettings(message))
                }
                "answer" -> ClientMessage.Answer(positiveSessionId(message), requireString(message, "sdp", "sdp"))
                "candidate" -> ClientMessage.Candidate(positiveSessionId(message), requireString(message, "candidate", "candidate"), requireString(message, "mid", "mid"))
                else -> throw ProtocolError("unsupported-message", "Unsupported message type: $type")
            }
        } catch (error: ProtocolError) {
            throw ProtocolError(error.code, error.message ?: "", type)
        }
    }

    // ---- building ------------------------------------------------------------------------------------------------

    /** The first message on every socket: the identity to pin, the kind of host and, when it can be shown, its name. */
    fun authenticationRequired(fingerprint: String, name: String): JSONObject {
        val message = envelope("authentication-required").put("transport", "lan-ws").put("fingerprint", fingerprint).put("deviceKind", "android")
        // Shown on the TV's card: at most 96 bytes and no control characters, or it is left out.
        if (name.isNotEmpty() && name.toByteArray(Charsets.UTF_8).size <= 96 && name.none { it.code < 32 || it.code == 127 }) message.put("name", name)
        return message
    }

    fun gatewayStatus(name: String, sessionActive: Boolean, runningAppId: String?): JSONObject =
        envelope("gateway-status").put("deviceKind", "android").put("gatewayName", name)
            .put("sunshineDetected", true).put("sunshinePaired", true).put("sessionActive", sessionActive)
            .also { if (runningAppId != null) it.put("runningAppId", runningAppId) }

    fun capabilities(): JSONObject {
        val message = envelope("capabilities").put("captureBounds", true)
        val videoModes = JSONArray(); val resolutions = JSONArray()
        for (mode in AndroidProfile.modes) {
            videoModes.put(JSONObject().put("width", mode.width).put("height", mode.height).put("fps", mode.fps)
                .put("codecs", JSONArray(listOf("h264"))).put("defaultCodec", "h264").put("defaultBitrateKbps", mode.defaultBitrateKbps)
                .put("experimental", false).put("hdrSupported", false).put("hdrExperimental", false))
            if (mode.fps == 60) resolutions.put(JSONObject().put("width", mode.width).put("height", mode.height).put("experimental", false))
        }
        return message.put("videoModes", videoModes).put("resolutions", resolutions).put("artworkTransfer", "chunks-v1")
            .put("frameRates", JSONArray(listOf(30, 60))).put("codecs", JSONArray(listOf("h264"))).put("hdr", false)
            .put("audio", "stereo").put("audioChannels", JSONArray(listOf(2))).put("audioNegotiation", "opus-multiopus-v1")
            .put("bitrateRangeKbps", JSONObject().put("min", AndroidProfile.MIN_BITRATE_KBPS).put("max", AndroidProfile.MAX_BITRATE_KBPS))
            .put("fullRange", false).put("playHostAudio", false).put("optimizeGames", false).put("audioSampleRate", 48000)
            .put("bitratesKbps", JSONArray(listOf(10000, 12000, 15000, 20000, 25000, 30000, 40000)))
            .put("defaults", JSONObject().put("720p60", 12000).put("1080p60", 20000))
    }

    fun apps(sourceId: String, apps: List<AppEntry>): JSONObject {
        val array = JSONArray()
        for (app in apps) array.put(JSONObject().put("id", app.id).put("title", app.title).put("artworkAvailable", app.artworkAvailable).put("running", app.running))
        return envelope("apps").put("sourceId", sourceId).put("apps", array)
    }

    /** Chunked as the TV expects (chunks-v1); an unavailable cover is one empty last chunk. */
    fun artworkChunks(appId: String, requestId: Long, mimeType: String, bytes: ByteArray): List<JSONObject> {
        require(bytes.size <= MAX_ARTWORK_BYTES && mimeType.length <= 128)
        val out = ArrayList<JSONObject>()
        var offset = 0
        do {
            val count = minOf(ARTWORK_CHUNK_BYTES, bytes.size - offset)
            val data = if (count == 0) "" else Base64.getEncoder().encodeToString(bytes.copyOfRange(offset, offset + count))
            out.add(envelope("app-artwork").put("appId", appId).put("requestId", requestId).put("available", bytes.isNotEmpty())
                .put("mimeType", mimeType).put("totalBytes", bytes.size).put("offset", offset).put("data", data).put("last", offset + count == bytes.size))
            offset += count
        } while (offset < bytes.size)
        return out
    }

    fun sessionStatus(state: String, sessionId: Long? = null, detail: String? = null): JSONObject =
        envelope("session-status").put("state", state).also { if (sessionId != null) it.put("sessionId", sessionId); if (detail != null) it.put("message", detail) }

    fun hostSessionStatus(state: String, detail: String? = null): JSONObject =
        envelope("host-session-status").put("state", state).also { if (detail != null) it.put("message", detail) }

    /** The encode time over a window, as the TV validates it: frames above zero, means in [0, 1000] ms, the maximum not below the mean. */
    fun hostStats(frames: Int, meanMs: Double, maxMs: Double): JSONObject {
        require(frames in 1..200000)
        val mean = (Math.round(meanMs.coerceIn(0.0, 1000.0) * 10.0) / 10.0)
        val max = (Math.round(maxMs.coerceIn(0.0, 1000.0) * 10.0) / 10.0).coerceAtLeast(mean)
        return envelope("host-stats").put("frames", frames).put("processingMeanMs", mean).put("processingMaxMs", max)
    }

    fun connectionStatus(poor: Boolean): JSONObject = envelope("connection-status").put("state", if (poor) "poor" else "okay")

    fun mediaFacts(playoutDelayNegotiated: Boolean, networkPriority: String): JSONObject =
        envelope("media-facts").put("playoutDelayNegotiated", playoutDelayNegotiated)
            .put("networkPriority", if (networkPriority == "marked" || networkPriority == "refused") networkPriority else "not-applied")

    fun error(requestType: String, code: String, detail: String): JSONObject =
        envelope("error").put("requestType", requestType).put("code", code).put("message", detail)

    fun offer(sessionId: Long, sdp: String): JSONObject = envelope("offer").put("sessionId", sessionId).put("sdp", sdp)

    fun candidate(sessionId: Long, candidate: String, mid: String): JSONObject =
        envelope("candidate").put("sessionId", sessionId).put("candidate", candidate).put("mid", mid)

    fun pairingPending(request: PairingRequest, expiresInMs: Long): JSONObject =
        envelope("pairing-pending").put("requestId", request.id).put("nonce", request.nonce).put("code", request.code).put("expiresInMs", expiresInMs)

    fun pairingApproved(request: PairingRequest, credential: Credential): JSONObject =
        envelope("pairing-approved").put("requestId", request.id).put("nonce", request.nonce).put("deviceId", credential.deviceId).put("token", credential.token)

    fun pairingError(nonce: String, code: String, requestId: String? = null): JSONObject =
        envelope("pairing-error").put("nonce", nonce).put("code", code).also { if (!requestId.isNullOrEmpty()) it.put("requestId", requestId) }
}

class AppEntry(val id: String, val title: String, val artworkAvailable: Boolean, val running: Boolean)
