package com.vibelight.host.core

import com.vibelight.host.core.ws.WebSocketServer
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

private const val nonce = "0123456789abcdef0123456789abcdef"

class EndpointTest {

    private class FakeMedia : MediaEngine {
        @Volatile var bounds = false
        @Volatile var sink: MediaSink? = null
        val calls = java.util.concurrent.CopyOnWriteArrayList<String>()
        @Volatile var failStart: String? = null
        val startEntered = CountDownLatch(1)
        val stopEntered = CountDownLatch(1)
        @Volatile var holdStart: CountDownLatch? = null
        @Volatile var holdStop: CountDownLatch? = null
        override fun start(appId: String, settings: StreamSettings, sink: MediaSink) {
            bounds = settings.captureBounds
            calls.add("start:$appId:${settings.codec}:${settings.bitrateKbps}"); failStart?.let { throw IllegalStateException(it) }
            startEntered.countDown()
            holdStart?.await(5, TimeUnit.SECONDS)
            this.sink = sink; sink.offer("v=0 offer"); sink.candidate("candidate:1", "0")
        }
        override fun applyAnswer(sdp: String) { calls.add("answer:$sdp"); sink?.streaming() }
        override fun addCandidate(candidate: String, mid: String) { calls.add("candidate:$candidate:$mid") }
        override fun stop() {
            calls.add("stop")
            stopEntered.countDown()
            holdStop?.await(5, TimeUnit.SECONDS)
        }
    }

    private class Rig(val approve: Boolean? = true) {
        val registry = TvRegistry(MemoryStore())
        val offsetMs = java.util.concurrent.atomic.AtomicLong()
        val clock = Clock { MonotonicClock.nowMs() + offsetMs.get() }
        val pairing = TvPairing(registry, clock)
        val media = FakeMedia()
        val scheduler = Executors.newScheduledThreadPool(2)
        val shown = java.util.concurrent.CopyOnWriteArrayList<String>()
        @Volatile var showPrompt = true
        @Volatile var streamingEnabled = true
        @Volatile var launchAllowed = true
        val launches = java.util.concurrent.CopyOnWriteArrayList<String>()
        @Volatile var lastDecision: ((Boolean) -> Unit)? = null
        val identity = HostIdentity.loadOrCreate(MemoryStore())
        val catalog = object : AppCatalog {
            override fun launch(appId: String): Boolean { launches.add(appId); return launchAllowed }
            override fun sourceId() = "android-test"
            override fun apps() = listOf(AppEntry("1", "Android screen", false, false), AppEntry("com.game", "A Game", true, false))
            override fun artwork(appId: String) = if (appId == "com.game") "image/png" to ByteArray(120_000) { (it % 251).toByte() } else null
        }
        val endpoint = GatewayEndpoint(identity, registry, pairing, { code, valid, shown, decide ->
            this.shown.add(code); lastDecision = decide
            if (!showPrompt) return@GatewayEndpoint false
            shown(); if (approve != null) decide(approve); true
        }, { "Test Phone" }, catalog, media, scheduler, clock, authenticationTimeoutMs = 1500, canStream = { streamingEnabled })
        val server = WebSocketServer(0, endpoint)
        val port = server.start()
        fun client() = TestClient(port).handshake()

        /** Pairs a TV and returns its credentials. */
        fun pairTv(): Credential {
            pairing.open()
            client().use { c ->
                c.receiveJson()
                c.send("""{"version":1,"type":"pair-tv","nonce":"$nonce"}""")
                val pending = c.receiveJson()!!; check(pending.getString("type") == "pairing-pending")
                val approved = c.receiveJson()!!; check(approved.getString("type") == "pairing-approved") { approved.toString() }
                return Credential(approved.getString("deviceId"), approved.getString("token"))
            }
        }

        fun authenticated(credential: Credential): TestClient {
            val c = client(); c.receiveJson()
            c.send("""{"version":1,"type":"authenticate","deviceId":"${credential.deviceId}","token":"${credential.token}"}""")
            return c
        }

        /** Authenticates and swallows the three opening messages. */
        fun ready(credential: Credential): TestClient = authenticated(credential).also { c -> repeat(3) { check(c.receiveJson() != null) } }

        fun stop() { server.stop(); scheduler.shutdownNow() }
    }

    private var rig: Rig? = null
    private fun rig(approve: Boolean? = true) = Rig(approve).also { rig = it }
    @After fun cleanup() { rig?.stop() }

    @Test fun greetsWithTheChallengeTheTvRequires() {
        val r = rig()
        r.client().use { c ->
            val hello = c.receiveJson()!!
            assertEquals("authentication-required", hello.getString("type")); assertEquals("lan-ws", hello.getString("transport"))
            assertEquals(r.identity.fingerprint, hello.getString("fingerprint"))
            assertEquals("android", hello.getString("deviceKind")); assertEquals("Test Phone", hello.getString("name"))
        }
    }

    @Test fun pairsATvWhenTheOwnerApproves() {
        val r = rig()
        val credential = r.pairTv()
        assertTrue(Hex.isHex(credential.deviceId, 32) && Hex.isHex(credential.token, 64))
        assertTrue(r.registry.accepts(credential.deviceId, credential.token))
        assertEquals(1, r.shown.size); assertTrue(Regex("[0-9a-f]{4}-[0-9a-f]{4}").matches(r.shown[0]))
    }

    @Test fun pairsAndOpensTheLibraryWhileStreamingIsDisabled() {
        val r = rig()
        r.streamingEnabled = false
        val credential = r.pairTv()
        r.ready(credential).use { c ->
            c.send("""{"version":1,"type":"get-apps"}""")
            assertEquals("apps", c.receiveJson()!!.getString("type"))
            c.send(start("1"))
            assertEquals("host-stopped", c.receiveJson()!!.getString("code"))
            assertTrue(r.media.calls.isEmpty())
            r.streamingEnabled = true
            c.send(start("1"))
            assertEquals("starting", c.receiveJson()!!.getString("state"))
        }
    }

    @Test fun pendingMessageMatchesTheCodeAndTimeTheTvChecks() {
        val r = rig(approve = null); r.pairing.open()
        r.client().use { c ->
            c.receiveJson(); c.send("""{"version":1,"type":"pair-tv","nonce":"$nonce"}""")
            val pending = c.receiveJson()!!
            val id = pending.getString("requestId")
            assertTrue(Hex.isHex(id, 32)); assertEquals(nonce, pending.getString("nonce"))
            assertEquals(id.substring(0, 4) + "-" + id.substring(4, 8), pending.getString("code")); assertEquals(r.shown[0], pending.getString("code"))
            val expires = pending.getLong("expiresInMs"); assertTrue(expires in 1..900000)
        }
    }

    @Test fun anUnansweredPairingExpiresAndClosesTheSocket() {
        val r = rig(approve = null)
        r.pairing.open()
        r.offsetMs.set(TvPairing.WINDOW_MS - 2000)
        r.client().use { c ->
            c.receiveJson(); c.send("""{"version":1,"type":"pair-tv","nonce":"$nonce"}""")
            assertEquals("pairing-pending", c.receiveJson()?.getString("type"))
            val error = c.receiveJson(4000)
            assertEquals("pairing-closed", error?.getString("code"))
            assertTrue(c.closedWithin(1000))
            assertEquals(0, r.registry.count())
        }
    }

    @Test fun anApprovedPairingSocketClosesIfTheTvDoesNotAcknowledgeReceipt() {
        val r = rig()
        r.pairing.open()
        r.client().use { c ->
            c.receiveJson(); c.send("""{"version":1,"type":"pair-tv","nonce":"$nonce"}""")
            assertEquals("pairing-pending", c.receiveJson()?.getString("type"))
            assertEquals("pairing-approved", c.receiveJson()?.getString("type"))
            assertTrue(c.closedWithin(TvPairing.RECEIPT_MS.toInt() + 2000))
            assertEquals("the saved pairing is retained", 1, r.registry.count())
        }
    }

    @Test fun declinedPairingEndsWithPairingDenied() {
        val r = rig(approve = false); r.pairing.open()
        r.client().use { c ->
            c.receiveJson(); c.send("""{"version":1,"type":"pair-tv","nonce":"$nonce"}""")
            c.receiveJson() // pending
            val error = c.receiveJson()!!
            assertEquals("pairing-error", error.getString("type")); assertEquals("pairing-denied", error.getString("code")); assertEquals(nonce, error.getString("nonce"))
            assertTrue(c.closedWithin(2000)); assertEquals(0, r.registry.count())
        }
    }

    @Test fun pairingIsRefusedWhileTheWindowIsClosed() {
        val r = rig()
        r.client().use { c ->
            c.receiveJson(); c.send("""{"version":1,"type":"pair-tv","nonce":"$nonce"}""")
            assertEquals("pairing-unavailable", c.receiveJson()!!.getString("code")); assertTrue(r.shown.isEmpty())
        }
    }

    @Test fun pairingIsRefusedWhenThePhoneCannotShowTheRequest() {
        val r = rig(); r.pairing.open(); r.showPrompt = false
        r.client().use { c ->
            c.receiveJson(); c.send("""{"version":1,"type":"pair-tv","nonce":"$nonce"}""")
            assertEquals("pairing-pc-dialog", c.receiveJson()!!.getString("code"))
        }
    }

    @Test fun malformedPairingRequestsCloseTheSocket() {
        val r = rig(); r.pairing.open()
        for (body in listOf("""{"version":1,"type":"pair-tv"}""", """{"version":1,"type":"pair-tv","nonce":"short"}""", """{"version":1,"type":"pair-tv","nonce":"$nonce","extra":1}""", "not json", """{"version":2,"type":"pair-tv","nonce":"$nonce"}""")) {
            r.client().use { c -> c.receiveJson(); c.send(body); assertTrue(body, c.closedWithin(2000)) }
        }
        assertTrue(r.shown.isEmpty())
    }

    @Test fun authenticatesATvAndSendsTheThreeOpeningMessages() {
        val r = rig(); val credential = r.pairTv()
        r.authenticated(credential).use { c ->
            val types = (1..3).map { c.receiveJson()!! }
            assertEquals(listOf("gateway-status", "capabilities", "session-status"), types.map { it.getString("type") })
            assertEquals("android", types[0].getString("deviceKind")); assertEquals("Test Phone", types[0].getString("gatewayName"))
            assertEquals("idle", types[2].getString("state"))
        }
    }

    @Test fun refusesWrongCredentialsAndTokensWithoutDeviceId() {
        val r = rig(); val credential = r.pairTv()
        for (body in listOf("""{"version":1,"type":"authenticate","deviceId":"${credential.deviceId}","token":"${"0".repeat(64)}"}""",
                """{"version":1,"type":"authenticate","token":"${credential.token}"}""",
                """{"version":1,"type":"authenticate","deviceId":"${"1".repeat(32)}","token":"${credential.token}"}""")) {
            r.client().use { c -> c.receiveJson(); c.send(body); assertTrue(body, c.closedWithin(2000)) }
        }
    }

    @Test fun nothingButPairingAndAuthenticationIsAnsweredBeforeAuthentication() {
        val r = rig()
        for (body in listOf("""{"version":1,"type":"get-apps"}""", """{"version":1,"type":"start-session","appId":"1"}""", """{"version":1,"type":"answer","sessionId":1,"sdp":"x"}""", """{"version":1,"type":"stop-session"}""")) {
            r.client().use { c -> c.receiveJson(); c.send(body); assertNull(body, c.receiveJson(500)); assertTrue(c.closedWithin(2000)) }
        }
        assertTrue(r.media.calls.isEmpty())
    }

    @Test fun anUnauthenticatedSocketNeverSeesAnotherTvsMessages() {
        val r = rig(); val credential = r.pairTv()
        r.client().use { spy ->
            spy.receiveJson()
            r.ready(credential).use { tv ->
                tv.send(start("1")); repeat(4) { tv.receiveJson() }
                assertNull("the spy received nothing", spy.receiveJson(600))
            }
        }
    }

    @Test fun anIdleUnauthenticatedSocketIsClosed() {
        val r = rig()
        r.client().use { c -> c.receiveJson(); assertTrue(c.closedWithin(4000)) }
    }

    @Test fun revokingATvDisconnectsItAtOnce() {
        val r = rig(); val credential = r.pairTv()
        r.ready(credential).use { c ->
            assertEquals(1, r.endpoint.connectedTvs())
            r.registry.revoke(credential.deviceId)
            assertTrue(c.closedWithin(2000))
        }
        r.client().use { c -> c.receiveJson(); c.send("""{"version":1,"type":"authenticate","deviceId":"${credential.deviceId}","token":"${credential.token}"}"""); assertTrue(c.closedWithin(2000)) }
    }

    @Test fun listsAppsAndSendsCoversInChunks() {
        val r = rig(); val credential = r.pairTv()
        r.ready(credential).use { c ->
            c.send("""{"version":1,"type":"get-apps"}""")
            val apps = c.receiveJson()!!
            assertEquals("apps", apps.getString("type")); assertEquals("android-test", apps.getString("sourceId"))
            assertEquals(listOf("1", "com.game"), (0 until 2).map { apps.getJSONArray("apps").getJSONObject(it).getString("id") })
            c.send("""{"version":1,"type":"get-app-artwork","appId":"com.game","requestId":3,"sourceId":"android-test"}""")
            val chunks = ArrayList<JSONObject>(); do { chunks.add(c.receiveJson()!!) } while (!chunks.last().getBoolean("last"))
            assertEquals(3, chunks.size); assertEquals(120_000, chunks[0].getInt("totalBytes"))
            val rebuilt = chunks.joinToString("") { it.getString("data") }.let { java.util.Base64.getDecoder().decode(it) }
            assertEquals(120_000, rebuilt.size); assertEquals((120_000 - 1) % 251, rebuilt.last().toInt() and 0xFF)
            c.send("""{"version":1,"type":"get-app-artwork","appId":"1","requestId":4}""")
            assertFalse("an app without a cover", c.receiveJson()!!.getBoolean("available"))
            c.send("""{"version":1,"type":"get-app-artwork","appId":"com.game","requestId":5,"sourceId":"another-host"}""")
            assertFalse("a cover of another host is never shown", c.receiveJson()!!.getBoolean("available"))
        }
    }

    @Test fun badMessagesAfterAuthenticationGetAnErrorNotADisconnect() {
        val r = rig(); val credential = r.pairTv()
        r.ready(credential).use { c ->
            c.send("""{"version":1,"type":"nonsense"}""")
            val error = c.receiveJson()!!; assertEquals("error", error.getString("type")); assertEquals("unsupported-message", error.getString("code"))
            c.send("""{"version":1,"type":"get-apps"}"""); assertEquals("apps", c.receiveJson()!!.getString("type"))
        }
    }

    private fun start(appId: String, codec: String = "h264", bitrate: Int = 20000) =
        """{"version":1,"type":"start-session","appId":"$appId","optimizeGames":true,"video":{"width":1920,"height":1080,"fps":60,"codec":"$codec","bitrateKbps":$bitrate,"hdr":false,"fullRange":false},"audio":{"channels":2,"playHostAudio":false}}"""

    @Test fun runsASessionFromStartToStop() {
        val r = rig(); val credential = r.pairTv()
        r.ready(credential).use { c ->
            c.send(start("1"))
            val seen = (1..4).map { c.receiveJson()!! }
            assertEquals(listOf("session-status", "session-status", "offer", "candidate"), seen.map { it.getString("type") })
            assertEquals(listOf("starting", "starting-webrtc"), seen.take(2).map { it.getString("state") })
            val id = seen[2].getLong("sessionId"); assertTrue(id > 0); assertEquals(id, seen[3].getLong("sessionId")); assertEquals("0", seen[3].getString("mid"))
            c.send("""{"version":1,"type":"answer","sessionId":$id,"sdp":"v=0 answer"}""")
            val streaming = c.receiveJson()!!; assertEquals("streaming", streaming.getString("state")); assertEquals(id, streaming.getLong("sessionId"))
            assertEquals("media-facts", c.receiveJson()!!.getString("type"))
            c.send("""{"version":1,"type":"candidate","sessionId":$id,"candidate":"candidate:9","mid":"1"}""")
            c.send("""{"version":1,"type":"stop-session"}""")
            val idle = c.receiveJson()!!; assertEquals("idle", idle.getString("state"))
            assertEquals(listOf("start:1:h264:20000", "answer:v=0 answer", "candidate:candidate:9:1", "stop"), r.media.calls.toList())
        }
    }

    @Test fun hevcFallbackIsExplicitAndBitrateIsNeverSilentlyReduced() {
        val r = rig(); val credential = r.pairTv()
        r.ready(credential).use { c ->
            c.send(start("1", "hevc", 90000))
            assertEquals("unsupported-settings", c.receiveJson()!!.optString("code"))
            assertTrue(r.media.calls.isEmpty())
            c.send(start("1", "hevc", 30000))
            val states = (1..4).map { c.receiveJson()!! }
            val first = states.first()
            assertEquals("starting", first.optString("state"))
            assertTrue(first.optString("message").contains("H.264"))
            assertTrue(first.optString("message").contains("game optimization"))
            assertEquals("start:1:h264:30000", r.media.calls[0])
        }
    }

    @Test fun answersAndCandidatesOfAnotherSessionAreIgnored() {
        val r = rig(); val credential = r.pairTv()
        r.ready(credential).use { c ->
            c.send(start("1")); repeat(4) { c.receiveJson() }
            c.send("""{"version":1,"type":"answer","sessionId":99,"sdp":"intruder"}""")
            c.send("""{"version":1,"type":"candidate","sessionId":99,"candidate":"c","mid":"0"}""")
            Thread.sleep(300); assertEquals(listOf("start:1:h264:20000"), r.media.calls.toList())
        }
    }

    @Test fun onlyOneTvStreamsAtATime() {
        val r = rig(); val credential = r.pairTv()
        r.ready(credential).use { first ->
            first.send(start("1")); repeat(4) { first.receiveJson() }
            r.pairTv().let { second ->
                r.ready(second).use { c ->
                    c.send(start("1")); val error = c.receiveJson()!!
                    assertEquals("error", error.getString("type")); assertEquals("session-active", error.getString("code")); assertEquals("start-session", error.getString("requestType"))
                    c.send("""{"version":1,"type":"stop-session"}"""); c.receiveJson() // another TV's stop does not end the stream
                    assertEquals(listOf("start:1:h264:20000"), r.media.calls.toList())
                }
            }
        }
    }

    @Test fun aNewSessionCannotStartWhileTheOldMediaIsStillStopping() {
        val r = rig()
        val credential = r.pairTv()
        val release = CountDownLatch(1)
        r.media.holdStop = release
        r.ready(credential).use { first ->
            r.ready(credential).use { second ->
                first.send(start("1")); repeat(4) { first.receiveJson() }
                val oldSink = r.media.sink!!
                first.send("""{"version":1,"type":"stop-session"}""")
                assertTrue(r.media.stopEntered.await(2, TimeUnit.SECONDS))
                try {
                    second.send(start("1"))
                    assertNull("no new media start before teardown returns", second.receiveJson(600))
                    assertEquals(listOf("start:1:h264:20000", "stop"), r.media.calls.toList())
                } finally { release.countDown() }
                assertEquals("idle", first.receiveJson()!!.getString("state"))
                val newStates = (1..4).map { second.receiveJson()!! }
                assertEquals("starting", newStates[0].getString("state"))
                oldSink.failed("old failure")
                assertEquals("starting", r.endpoint.state())
                assertEquals(listOf("start:1:h264:20000", "stop", "start:1:h264:20000"), r.media.calls.toList())
            }
        }
    }

    @Test fun stoppingDuringMediaStartWaitsForTheStartToReturn() {
        val r = rig(); val credential = r.pairTv()
        val release = CountDownLatch(1)
        val stopped = CountDownLatch(1)
        r.media.holdStart = release
        r.ready(credential).use { c ->
            c.send(start("1"))
            assertTrue(r.media.startEntered.await(2, TimeUnit.SECONDS))
            val stopper = Thread { r.endpoint.stopActiveStream(); stopped.countDown() }.also { it.isDaemon = true; it.start() }
            try {
                assertFalse("stop must not finish while start still owns the engine", stopped.await(600, TimeUnit.MILLISECONDS))
                assertEquals(listOf("start:1:h264:20000"), r.media.calls.toList())
            } finally { release.countDown(); stopper.join(3000) }
            assertTrue(stopped.await(1, TimeUnit.SECONDS))
            assertEquals("idle", r.endpoint.state())
            assertEquals(listOf("start:1:h264:20000", "stop"), r.media.calls.toList())
        }
    }

    @Test fun aTvThatDisconnectsEndsItsStream() {
        val r = rig(); val credential = r.pairTv()
        r.ready(credential).use { c -> c.send(start("1")); repeat(4) { c.receiveJson() } }
        val end = System.currentTimeMillis() + 3000
        while ("stop" !in r.media.calls && System.currentTimeMillis() < end) Thread.sleep(20)
        assertTrue(r.media.calls.toString(), "stop" in r.media.calls)
        // and the next TV can stream
        r.ready(credential).use { c -> c.send(start("1")); assertEquals("session-status", c.receiveJson()!!.getString("type")) }
    }

    @Test fun aFailedAppLaunchIsReportedAndAndroidScreenRemainsAnExplicitAlternative() {
        val r = rig(); val credential = r.pairTv()
        r.launchAllowed = false
        r.ready(credential).use { c ->
            c.send(start("com.game"))
            val states = (1..3).map { c.receiveJson()!! }
            assertEquals("error", states.last().optString("state"))
            assertTrue(states.last().optString("message").contains("Android Screen"))
            assertEquals(listOf("com.game"), r.launches.toList())
            assertTrue(r.media.calls.isEmpty())
            c.send(start("1"))
            assertEquals("starting", c.receiveJson()!!.getString("state"))
            repeat(3) { c.receiveJson() }
            assertEquals(listOf("com.game"), r.launches.toList())
            assertEquals(listOf("start:1:h264:20000"), r.media.calls.toList())
        }
    }

    @Test fun aRequestedAppLaunchIsNotPresentedAsVerifiedForegroundContent() {
        val r = rig(); val credential = r.pairTv()
        r.ready(credential).use { c ->
            c.send(start("com.game"))
            val states = (1..4).map { c.receiveJson()!! }
            assertTrue(states.any { it.optString("message").contains("current screen") })
            assertEquals(listOf("com.game"), r.launches.toList())
            assertEquals(listOf("start:com.game:h264:20000"), r.media.calls.toList())
        }
    }

    @Test fun unknownAppsAreRefused() {
        val r = rig(); val credential = r.pairTv()
        r.ready(credential).use { c ->
            c.send(start("nope")); val error = c.receiveJson()!!
            assertEquals("invalid-application", error.getString("code")); assertEquals("start-session", error.getString("requestType"))
        }
    }

    @Test fun aMediaFailureEndsTheSessionWithAnErrorTheTvUnderstands() {
        val r = rig(); val credential = r.pairTv(); r.media.failStart = "Screen capture permission is gone"
        r.ready(credential).use { c ->
            c.send(start("1"))
            val states = (1..3).map { c.receiveJson()!! }
            val error = states.last(); assertEquals("error", error.getString("state")); assertEquals("Screen capture permission is gone", error.getString("message"))
            r.media.failStart = null
            c.send(start("1")); assertEquals("a new session can start after a failure", "starting", c.receiveJson()!!.getString("state"))
        }
    }

    @Test fun anUnansweredPairingRequestEndsByItself() {
        // The owner never answers: the request is over when its time is.
        val r = rig(approve = null); r.pairing.open()
        r.client().use { c ->
            c.receiveJson(); c.send("""{"version":1,"type":"pair-tv","nonce":"$nonce"}""")
            val pending = c.receiveJson()!!
            r.pairing.close() // the owner closes pairing
            assertNotNull(pending)
            assertFalse("approving a closed window gives no credential", r.pairing.approve(1, pending.getString("requestId")) != null)
        }
    }

    private val answerWithPlayout = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:0\r\nm=video 9 UDP/TLS/RTP/SAVPF 102\r\na=extmap:5 http://www.webrtc.org/experiments/rtp-hdrext/playout-delay\r\na=mid:1\r\n"

    @Test fun tellsTheTvWhatItsAnswerNegotiatedOnceAfterAcceptingIt() {
        val r = rig(); val credential = r.pairTv()
        r.ready(credential).use { c ->
            c.send(start("1")); val seen = (1..4).map { c.receiveJson()!! }; val id = seen[2].getLong("sessionId")
            c.send(JSONObject().put("version", 1).put("type", "answer").put("sessionId", id).put("sdp", answerWithPlayout))
            val types = (1..2).map { c.receiveJson()!! }
            val facts = types.single { it.getString("type") == "media-facts" }
            assertTrue(facts.getBoolean("playoutDelayNegotiated")); assertEquals("not-applied", facts.getString("networkPriority")); assertEquals(4, facts.length())
        }
    }

    @Test fun forwardsEncodeStatsAndConnectionQualityOnlyToTheStreamingTv() {
        val r = rig(); val credential = r.pairTv()
        r.client().use { spy ->
            spy.receiveJson()
            r.ready(credential).use { c ->
                c.send(start("1")); repeat(4) { c.receiveJson() }
                r.media.sink!!.hostStats(120, 4.2, 9.0); r.media.sink!!.connection(true)
                val stats = c.receiveJson()!!; val quality = c.receiveJson()!!
                assertEquals("host-stats", stats.getString("type")); assertEquals(120, stats.getInt("frames")); assertEquals("connection-status", quality.getString("type")); assertEquals("poor", quality.getString("state"))
                assertNull("the spy sees nothing", spy.receiveJson(500))
                c.send("""{"version":1,"type":"stop-session"}"""); c.receiveJson()
                r.media.sink!!.hostStats(10, 1.0, 1.0); assertNull("nothing after the stream ended", c.receiveJson(500))
            }
        }
    }

    @Test fun singleMessageArtworkRuntimeFailureStopActiveStreamAndCloseAll() {
        val r = rig(); val credential = r.pairTv()
        assertEquals("idle", r.endpoint.state())
        r.ready(credential).use { c ->
            // Single-message artwork without requestId
            c.send("""{"version":1,"type":"get-app-artwork","appId":"com.game"}""")
            val art = c.receiveJson()!!
            assertEquals("app-artwork", art.getString("type"))
            assertTrue(art.getBoolean("available"))
            assertTrue(art.getString("data").isNotEmpty())

            // Start stream -> sink.failed() clears session and sends error
            c.send(start("1")); repeat(4) { c.receiveJson() }
            r.media.sink!!.failed("encoder lost")
            val err = c.receiveJson()!!
            assertEquals("error", err.getString("state"))
            assertEquals("encoder lost", err.getString("message"))
            assertEquals("idle", r.endpoint.state())

            // Start again -> stopActiveStream() stops it cleanly
            c.send(start("1")); repeat(4) { c.receiveJson() }
            r.endpoint.stopActiveStream()
            val idle = c.receiveJson()!!
            assertEquals("idle", idle.getString("state"))
            assertEquals("idle", r.endpoint.state())

            // Start again -> closeAll() stops media and closes the socket
            c.send(start("1")); repeat(4) { c.receiveJson() }
            r.endpoint.closeAll()
            assertTrue(c.closedWithin(2000))
            assertEquals("idle", r.endpoint.state())
        }
    }

    @Test fun passesNegotiatedBoundsToMedia() {
        val r = rig()
        r.ready(r.pairTv()).use { c ->
            c.send(start("1").replace("\"video\":{", "\"video\":{\"captureBounds\":true,"))
            repeat(4) { c.receiveJson() }
            assertTrue(r.media.bounds)
        }
    }
}
