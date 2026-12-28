package com.vibelight.host.core

import com.vibelight.host.core.ws.WebSocketServer
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicReference

/**
 * A phone-side host the TV's tests can drive from outside: Node starts this program, reads the port it prints and sends
 * commands on stdin. It is the same core the APK runs (protocol, trust, pairing), with fake media and a fixed catalog.
 *
 *   commands: open-pairing | close-pairing | approve | decline | auto approve|decline|off | revoke <deviceId> | tvs | count
 *             | control <text the TV sent on its control channel> | control-reset | stop
 *   events:   PORT <n> · PROMPT <code> · TV <deviceId> <name> · START <appId>:<codec> · STOP · CONTROL <text for the TV> · OK
 */
fun main() {
    val registry = TvRegistry(MemoryStore())
    val pairing = TvPairing(registry)
    val scheduler = Executors.newScheduledThreadPool(2) { r -> Thread(r).also { it.isDaemon = true } }
    val pending = AtomicReference<((Boolean) -> Unit)?>(null)
    var auto = "off" // read on the server threads: a stale read only delays one auto-answer
    fun say(line: String) { println(line); System.out.flush() }

    // What the phone answers on the control channel; the TV's tests carry the text both ways.
    val controller = ControllerLink({ say("CONTROL $it") })

    val media = object : MediaEngine {
        @Volatile var sink: MediaSink? = null
        override fun start(appId: String, settings: StreamSettings, sink: MediaSink) { this.sink = sink; say("START $appId:${settings.codec}:${settings.width}x${settings.height}@${settings.fps}"); sink.offer("v=0\r\n") }
        override fun applyAnswer(sdp: String) { sink?.streaming() }
        override fun addCandidate(candidate: String, mid: String) {}
        override fun stop() { say("STOP") }
    }
    val catalog = object : AppCatalog {
        override fun launch(appId: String) = true
        override fun sourceId() = "android-harness"
        override fun apps() = listOf(AppEntry("1", "Android Screen", true, false), AppEntry("com.game", "A Game", true, false))
        override fun artwork(appId: String) = if (appId == "com.game") "image/png" to ByteArray(120_000) { (it % 251).toByte() } else null
    }
    val approver = PairingApprover { code, _, shown, decide ->
        pending.set(decide); say("PROMPT $code"); shown()
        when (auto) { "approve" -> { pending.set(null); decide(true) }; "decline" -> { pending.set(null); decide(false) } }
        true
    }
    val endpoint = GatewayEndpoint(HostIdentity.loadOrCreate(MemoryStore()), registry, pairing, approver, { "Harness Phone" }, catalog, media, scheduler)
    val server = WebSocketServer(0, endpoint)
    say("PORT ${server.start()}")
    for (line in generateSequence(::readLine)) {
        val words = line.trim().split(" ")
        when (words[0]) {
            "open-pairing" -> { pairing.open(); say("OK") }
            "close-pairing" -> { pairing.close(); say("OK") }
            "approve" -> { pending.getAndSet(null)?.invoke(true); say("OK") }
            "decline" -> { pending.getAndSet(null)?.invoke(false); say("OK") }
            "auto" -> { auto = words.getOrElse(1) { "off" }; say("OK") }
            "revoke" -> say(if (registry.revoke(words.getOrElse(1) { "" })) "OK" else "NO")
            "control" -> { controller.onMessage(line.trim().removePrefix("control").trimStart()); say("OK") }
            "control-reset" -> { controller.close(); say("OK") }
            "count" -> say("COUNT " + server.connections().size)
            "tvs" -> say("TVS " + registry.list().joinToString(",") { "${it.deviceId}:${it.name}" })
            "stop" -> { server.stop(); say("OK"); return }
            else -> say("UNKNOWN $line")
        }
    }
    server.stop()
}
