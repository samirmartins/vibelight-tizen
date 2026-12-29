package com.vibelight.host.core

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class ProtocolTest {
    private fun start(video: String = """"width":1920,"height":1080,"fps":60,"codec":"h264","bitrateKbps":20000,"hdr":false,"fullRange":false""",
                      audio: String = """"channels":2,"playHostAudio":false""", extra: String = "") =
        """{"version":1,"type":"start-session","appId":"7","optimizeGames":true,"video":{$video},"audio":{$audio}$extra}"""

    private fun code(text: String): String = try { Protocol.parseClient(text); "" } catch (error: ProtocolError) { error.code }

    @Test fun parsesTheMessagesTheTvSends() {
        assertTrue(Protocol.parseClient("""{"version":1,"type":"get-apps"}""") is ClientMessage.GetApps)
        assertTrue(Protocol.parseClient("""{"version":1,"type":"stop-session"}""") is ClientMessage.StopSession)
        assertTrue(Protocol.parseClient("""{"version":1,"type":"stop-host-session"}""") is ClientMessage.StopHostSession)
        val art = Protocol.parseClient("""{"version":1,"type":"get-app-artwork","appId":"3","requestId":5,"sourceId":"s"}""") as ClientMessage.GetAppArtwork
        assertEquals(Triple("3", 5L, "s"), Triple(art.appId, art.requestId, art.sourceId))
        val answer = Protocol.parseClient("""{"version":1,"type":"answer","sessionId":2,"sdp":"v=0"}""") as ClientMessage.Answer
        assertEquals(2L, answer.sessionId)
        val candidate = Protocol.parseClient("""{"version":1,"type":"candidate","sessionId":2,"candidate":"candidate:1","mid":"0"}""") as ClientMessage.Candidate
        assertEquals("0", candidate.mid)
        val s = (Protocol.parseClient(start()) as ClientMessage.Start)
        assertEquals(Triple("start-session", "7", 1920), Triple(s.type, s.appId, s.settings.width))
    }

    @Test fun refusesWhatTheGatewayRefuses() {
        assertEquals("invalid-json", code("not json")); assertEquals("invalid-json", code("""{"version":1} trailing"""))
        assertEquals("invalid-json", code("[1]"))
        assertEquals("unsupported-version", code("""{"version":2,"type":"get-apps"}"""))
        assertEquals("unsupported-version", code("""{"version":1.0,"type":"get-apps"}"""))
        assertEquals("unsupported-message", code("""{"version":1,"type":"get-things"}"""))
        assertEquals("invalid-message", code("""{"version":1,"type":"get-app-artwork","appId":""}"""))
        assertEquals("invalid-message", code("""{"version":1,"type":"get-app-artwork","appId":"1","requestId":0}"""))
        assertEquals("invalid-message", code("""{"version":1,"type":"get-app-artwork","appId":"1","requestId":4294967296}"""))
        assertEquals("invalid-message", code("""{"version":1,"type":"get-app-artwork","appId":"1","sourceId":""}"""))
        assertEquals("invalid-message", code("""{"version":1,"type":"answer","sessionId":0,"sdp":"x"}"""))
        assertEquals("invalid-message", code("""{"version":1,"type":"candidate","sessionId":1,"candidate":"c"}"""))
        assertEquals("unsupported-settings", code(start(extra = ""","unknown":1""")))
        assertEquals("unsupported-settings", code(start(video = """"width":1920,"height":1080,"fps":60,"codec":"h264","bitrateKbps":20000,"hdr":false,"extra":1""")))
        assertEquals("invalid-message", code(start(video = """"width":"1920","height":1080,"fps":60,"codec":"h264","bitrateKbps":20000,"hdr":false""")))
    }

    @Test fun errorsNameTheRequestSoTheTvCanReact() {
        try { Protocol.parseClient(start(extra = ""","x":1""")); fail() } catch (error: ProtocolError) { assertEquals("start-session", error.requestType) }
    }

    @Test fun refusesSettingsThisPhoneCannotHonour() {
        assertEquals("unsupported-settings", code(start(video = """"width":3840,"height":2160,"fps":60,"codec":"h264","bitrateKbps":80000,"hdr":false""")))
        assertEquals("unsupported-settings", code(start(video = """"width":1920,"height":1080,"fps":120,"codec":"h264","bitrateKbps":20000,"hdr":false""")))
        assertEquals("unsupported-settings", code(start(video = """"width":1920,"height":1080,"fps":60,"codec":"av1","bitrateKbps":20000,"hdr":false""")))
        assertEquals("unsupported-settings", code(start(video = """"width":1920,"height":1080,"fps":60,"codec":"hevc","bitrateKbps":20000,"hdr":true""")))
        assertEquals("unsupported-settings", code(start(audio = """"channels":6,"playHostAudio":false""")))
        assertEquals("unsupported-settings", code(start(video = """"width":1920,"height":1080,"fps":60,"codec":"h264","bitrateKbps":100,"hdr":false""")))
        assertEquals("unsupported-settings", code(start(video = """"width":1920,"height":1080,"fps":60,"codec":"h264","bitrateKbps":20000,"hdr":false,"refreshRateX100":100""")))
    }

    @Test fun anSdrHevcRequestKeepsTheBitrateWhenServedInH264() {
        val request = Protocol.parseClient(start(video = """"width":1920,"height":1080,"fps":60,"codec":"hevc","bitrateKbps":30000,"hdr":false""")) as ClientMessage.Start
        val effective = AndroidProfile.effective(request.settings)
        assertEquals("h264", effective.codec); assertEquals(30000, effective.bitrateKbps)
        assertEquals("what the TV asked for is kept", "hevc", request.settings.codec)
    }

    @Test fun rejectsOutOfRangeBitratesAndExplainsStereoOnly() {
        val video = """"width":1920,"height":1080,"fps":60,"codec":"h264","bitrateKbps":BITRATE,"hdr":false"""
        for (bitrate in listOf(499, 40_001, 90_000)) {
            assertEquals("unsupported-settings", code(start(video = video.replace("BITRATE", bitrate.toString()))))
        }
        for (bitrate in listOf(500, 40_000)) {
            val request = Protocol.parseClient(start(video = video.replace("BITRATE", bitrate.toString()))) as ClientMessage.Start
            assertEquals(bitrate, AndroidProfile.effective(request.settings).bitrateKbps)
        }
        try { Protocol.parseClient(start(audio = """"channels":6,"playHostAudio":false""")); fail() } catch (error: ProtocolError) {
            assertTrue(error.message.orEmpty().contains("stereo"))
        }
    }

    @Test fun theAuthenticationChallengeCarriesTheFingerprintTheKindAndTheName() {
        val hello = Protocol.authenticationRequired("a".repeat(64), "Pixel 8")
        assertEquals(1, hello.getInt("version")); assertEquals("authentication-required", hello.getString("type"))
        assertEquals("lan-ws", hello.getString("transport")); assertEquals("a".repeat(64), hello.getString("fingerprint"))
        assertEquals("android", hello.getString("deviceKind")); assertEquals("Pixel 8", hello.getString("name")); assertEquals(6, hello.length())
    }

    @Test fun anUnusableNameIsLeftOutOfTheChallenge() {
        for (bad in listOf("", "bad\nname", "x".repeat(97), "tab\there")) assertFalse(bad, Protocol.authenticationRequired("a".repeat(64), bad).has("name"))
        assertTrue(Protocol.authenticationRequired("a".repeat(64), "x".repeat(96)).has("name"))
        assertTrue("96 bytes, not 96 characters", !Protocol.authenticationRequired("a".repeat(64), "é".repeat(60)).has("name"))
    }

    @Test fun statusAndCapabilitiesDescribeThePhone() {
        val status = Protocol.gatewayStatus("Pixel 8", false, null)
        assertEquals("android", status.getString("deviceKind")); assertEquals("Pixel 8", status.getString("gatewayName")); assertFalse(status.has("runningAppId"))
        assertEquals("7", Protocol.gatewayStatus("x", true, "7").getString("runningAppId"))
        val capabilities = Protocol.capabilities()
        assertEquals("chunks-v1", capabilities.getString("artworkTransfer"))
        val modes = capabilities.getJSONArray("videoModes")
        assertEquals(AndroidProfile.modes.size, modes.length())
        for (i in 0 until modes.length()) assertEquals("h264", modes.getJSONObject(i).getJSONArray("codecs").getString(0))
        assertEquals(1, capabilities.getJSONArray("audioChannels").length()); assertFalse(capabilities.getBoolean("hdr"))
        assertFalse(capabilities.getBoolean("fullRange"))
        assertFalse(capabilities.getBoolean("optimizeGames"))
        assertFalse(capabilities.getBoolean("playHostAudio"))
    }

    @Test fun pairingMessagesHaveEveryFieldTheTvChecks() {
        val request = PairingRequest(1, "0123456789abcdef0123456789abcdef", "f".repeat(32), "0123-4567", 0)
        val pending = Protocol.pairingPending(request, 900000)
        assertEquals("pairing-pending", pending.getString("type")); assertEquals("0123-4567", pending.getString("code"))
        assertEquals(request.id, pending.getString("requestId")); assertEquals(request.nonce, pending.getString("nonce")); assertEquals(900000, pending.getLong("expiresInMs"))
        val approved = Protocol.pairingApproved(request, Credential("d".repeat(32), "e".repeat(64)))
        assertEquals("d".repeat(32), approved.getString("deviceId")); assertEquals("e".repeat(64), approved.getString("token")); assertEquals(request.id, approved.getString("requestId"))
        val failure = Protocol.pairingError(request.nonce, "pairing-denied", request.id)
        assertEquals("pairing-denied", failure.getString("code")); assertEquals(request.id, failure.getString("requestId"))
        assertFalse(Protocol.pairingError(request.nonce, "pairing-unavailable").has("requestId"))
    }

    @Test fun artworkIsChunkedAsTheTvReassemblesIt() {
        val bytes = ByteArray(Protocol.ARTWORK_CHUNK_BYTES * 2 + 100) { it.toByte() }
        val chunks = Protocol.artworkChunks("3", 9, "image/png", bytes)
        assertEquals(3, chunks.size)
        assertEquals(listOf(0, Protocol.ARTWORK_CHUNK_BYTES, Protocol.ARTWORK_CHUNK_BYTES * 2), chunks.map { it.getInt("offset") })
        assertEquals(listOf(false, false, true), chunks.map { it.getBoolean("last") })
        assertTrue(chunks.all { it.getInt("totalBytes") == bytes.size && it.getLong("requestId") == 9L && it.getBoolean("available") })
        assertEquals(65536, chunks[0].getString("data").length)
        val missing = Protocol.artworkChunks("3", 9, "", ByteArray(0)).single()
        assertFalse(missing.getBoolean("available")); assertTrue(missing.getBoolean("last")); assertEquals("", missing.getString("data")); assertEquals(0, missing.getInt("totalBytes"))
    }

    @Test fun sessionMessagesCarryTheSessionId() {
        assertEquals(4, Protocol.offer(4, "v=0").getLong("sessionId")); assertEquals("0", Protocol.candidate(4, "c", "0").getString("mid"))
        val status = Protocol.sessionStatus("streaming", 4)
        assertEquals(4, status.getLong("sessionId")); assertNull(Protocol.sessionStatus("idle").opt("sessionId"))
        assertEquals("start-session", Protocol.error("start-session", "session-active", "x").getString("requestType"))
        assertTrue(Protocol.parseObject(JSONObject().put("version", 1).toString()).has("version"))
    }

    @Test fun diagnosticMessagesCarryExactlyWhatTheTvValidates() {
        val stats = Protocol.hostStats(120, 4.04, 9.96)
        assertEquals(5, stats.length()); assertEquals(120, stats.getInt("frames")); assertEquals(4.0, stats.getDouble("processingMeanMs"), 0.0001); assertEquals(10.0, stats.getDouble("processingMaxMs"), 0.0001)
        assertTrue("the maximum never falls below the mean", Protocol.hostStats(1, 7.0, 3.0).getDouble("processingMaxMs") >= 7.0)
        assertEquals("poor", Protocol.connectionStatus(true).getString("state")); assertEquals("okay", Protocol.connectionStatus(false).getString("state"))
        val facts = Protocol.mediaFacts(true, "marked"); assertEquals(4, facts.length()); assertEquals("not-applied", Protocol.mediaFacts(false, "whatever").getString("networkPriority"))
        try { Protocol.hostStats(0, 1.0, 1.0); fail() } catch (_: IllegalArgumentException) { }
    }

    @Test fun captureBoundsRequiresExplicitAgreement() {
        assertTrue(Protocol.capabilities().getBoolean("captureBounds"))
        fun request(value: String) = start().replace("\"width\"", "\"captureBounds\":$value,\"width\"")
        assertFalse((Protocol.parseClient(start()) as ClientMessage.Start).settings.captureBounds)
        assertTrue((Protocol.parseClient(request("true")) as ClientMessage.Start).settings.captureBounds)
        assertEquals("invalid-message", code(request("1")))
    }
}
