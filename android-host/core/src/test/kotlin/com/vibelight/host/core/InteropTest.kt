package com.vibelight.host.core

import com.vibelight.host.core.ws.WebSocketServer
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File
import java.net.Inet4Address
import java.net.NetworkInterface
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/** The TV's real client code (Node) against the core: the proof that what this host says is what the TV understands. */
class InteropTest {
    private fun nodeAvailable() = try { ProcessBuilder("node", "--version").redirectErrorStream(true).start().waitFor() == 0 } catch (_: Exception) { false }

    private fun privateLanAddress(): String? = NetworkInterface.getNetworkInterfaces().toList().flatMap { it.inetAddresses.toList() }
        .filterIsInstance<Inet4Address>().firstOrNull { !it.isLoopbackAddress && it.isSiteLocalAddress }?.hostAddress

    @Test fun theTvsRealClientPairsConnectsListsAppsAndStreams() {
        assumeTrue("Node is not installed", nodeAvailable())
        val repo = File(System.getProperty("vibelight.repoRoot"))
        assumeTrue("the TV client sources are not in this checkout", File(repo, "wasm/platform/webrtc/src/gateway-client.mjs").exists())
        val registry = TvRegistry(MemoryStore()); val pairing = TvPairing(registry); pairing.open()
        val media = object : MediaEngine {
            val calls = java.util.concurrent.CopyOnWriteArrayList<String>()
            @Volatile var sink: MediaSink? = null
            override fun start(appId: String, settings: StreamSettings, sink: MediaSink) { calls.add("start:$appId:${settings.codec}"); this.sink = sink; sink.offer("v=0\r\n") }
            // Media flows once the TV's answer is applied, as with the real engine.
            override fun applyAnswer(sdp: String) { calls.add("answer"); sink?.streaming(); sink?.hostStats(120, 4.0, 9.0); sink?.connection(true) }
            override fun addCandidate(candidate: String, mid: String) {}
            override fun stop() { calls.add("stop") }
        }
        val scheduler = Executors.newScheduledThreadPool(2)
        val catalog = object : AppCatalog {
            override fun launch(appId: String) = true
            override fun sourceId() = "android-interop"
            override fun apps() = listOf(AppEntry("1", "Android screen", false, false), AppEntry("com.game", "A Game", true, false))
            override fun artwork(appId: String) = if (appId == "com.game") "image/png" to ByteArray(120_000) { (it % 251).toByte() } else null
        }
        val endpoint = GatewayEndpoint(HostIdentity.loadOrCreate(MemoryStore()), registry, pairing, { _, _, shown, decide -> shown(); decide(true); true },
            { "Interop Phone" }, catalog, media, scheduler)
        val server = WebSocketServer(0, endpoint); val port = server.start()
        try {
            val node = ProcessBuilder("node", "--test", "--test-reporter=spec", File(repo, "android-host/core/src/test/interop/tv-client.interop.mjs").path)
                .redirectErrorStream(true)
            node.environment().putAll(mapOf("REPO_ROOT" to repo.path, "VL_HOST" to "127.0.0.1", "VL_PORT" to port.toString(), "VL_LAN_IP" to (privateLanAddress() ?: "")))
            val process = node.start()
            val output = process.inputStream.bufferedReader().readText()
            assertTrue("node did not finish", process.waitFor(120, TimeUnit.SECONDS))
            assertTrue("the TV's client code rejected the host:\n$output", process.exitValue() == 0)
            println(output)
            assertTrue(media.calls.toString(), media.calls.any { it == "start:1:h264" })
        } finally { server.stop(); scheduler.shutdownNow() }
    }
}
