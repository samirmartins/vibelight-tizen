package com.vibelight.host.core

import com.vibelight.host.core.ws.WebSocketServer
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

/** What the phone shows the owner when a TV asks to be paired; returns false when it could not be shown at all. */
fun interface PairingApprover {
    /**
     * [code] is what the TV shows too. [stillValid] goes false when the request is over. [shown] must be called once the owner
     * can see the request; the TV learns the code only then. [decide] takes the owner's answer.
     */
    fun show(code: String, stillValid: () -> Boolean, shown: () -> Unit, decide: (Boolean) -> Unit): Boolean
}

interface AppCatalog {
    fun sourceId(): String
    fun apps(): List<AppEntry>
    /** Requests an app launch, not proof the app is foregrounded. */
    fun launch(appId: String): Boolean
    /** The cover of an app: a mime type and bytes, or null. */
    fun artwork(appId: String): Pair<String, ByteArray>?
}

/** Receives what the media side produces; every call may come from any thread. */
interface MediaSink {
    fun offer(sdp: String)
    fun candidate(candidate: String, mid: String)
    /** The first media is flowing to the TV. */
    fun streaming()
    fun failed(reason: String)
    /** The encode time over the last window; the TV shows it in its diagnosis. */
    fun hostStats(frames: Int, meanMs: Double, maxMs: Double)
    /** The connection became poor or okay again. */
    fun connection(poor: Boolean)
}

interface MediaEngine {
    /** Starts capturing the chosen app/screen and calls [MediaSink.offer]. Throws when it cannot start. */
    fun start(appId: String, settings: StreamSettings, sink: MediaSink)
    fun applyAnswer(sdp: String)
    fun addCandidate(candidate: String, mid: String)
    fun stop()
    /** The phone was turned or its screen changed size; a running capture follows. */
    fun screenChanged() {}
}

/**
 * The gateway protocol for one phone: the same conversation the TV has with the PC gateway. Nothing but pairing and
 * authentication is answered before a TV has authenticated, and only one TV streams at a time.
 */
class GatewayEndpoint(
    private val identity: HostIdentity,
    private val registry: TvRegistry,
    private val pairing: TvPairing,
    private val approver: PairingApprover,
    private val hostName: () -> String,
    private val catalog: AppCatalog,
    private val media: MediaEngine,
    private val scheduler: ScheduledExecutorService,
    private val clock: Clock = MonotonicClock,
    private val log: (String) -> Unit = {},
    private val authenticationTimeoutMs: Long = 10_000,
    private val canStream: () -> Boolean = { true }
) : WebSocketServer.Listener {

    private class Session(val connection: WebSocketServer.Connection, val clientId: Long, val deadlineMs: Long) {
        @Volatile var authorized = false
        @Volatile var pairingRequested = false
        @Volatile var deviceId: String? = null
    }

    private val nextClient = AtomicLong(1)
    private val lock = Any()
    // A single engine owns start, stop and negotiation. Never expose it to a new generation until teardown returns.
    private val mediaLock = Any()
    private val sessions = HashMap<Long, Session>()
    private var streamingClient = 0L
    private var sessionId = 0L
    private var lastSessionId = 0L
    private var runningAppId: String? = null
    private var sessionState = "idle"

    /** Fires when the owner needs to know something changed (a TV connected, a stream started or ended). */
    @Volatile var onActivity: () -> Unit = {}

    init {
        // A TV removed by its owner is disconnected at once, and its stream ends.
        val previous = registry.onChanged
        registry.onChanged = {
            previous()
            val allowed = registry.list().map { it.deviceId }.toSet()
            val revoked = synchronized(lock) { sessions.values.filter { it.authorized && it.deviceId != null && it.deviceId !in allowed } }
            revoked.forEach { it.connection.close(1008) }
        }
    }

    private fun session(connection: WebSocketServer.Connection) = connection.attachment as? Session

    override fun onOpen(connection: WebSocketServer.Connection) {
        val session = Session(connection, nextClient.getAndIncrement(), clock.nowMs() + authenticationTimeoutMs)
        connection.attachment = session
        synchronized(lock) { sessions[session.clientId] = session }
        log("TV connection opened")
        try { send(session, Protocol.authenticationRequired(identity.fingerprint, hostName())) } catch (_: IOException) { return }
        scheduler.schedule({
            // A socket that neither authenticated nor asked to pair is not kept open.
            if (!session.authorized && !session.pairingRequested) connection.close(1008)
        }, authenticationTimeoutMs, TimeUnit.MILLISECONDS)
    }

    override fun onClose(connection: WebSocketServer.Connection): Unit = synchronized(mediaLock) {
        val session = session(connection) ?: return
        pairing.cancel(session.clientId)
        val ended = synchronized(lock) {
            sessions.remove(session.clientId)
            if (streamingClient == session.clientId) { clearSession(); true } else false
        }
        if (ended) endMedia()
        log("TV connection closed")
        onActivity()
    }

    private fun send(session: Session, message: JSONObject) = session.connection.sendText(message.toString())

    private fun sendQuietly(session: Session, message: JSONObject) { try { send(session, message) } catch (_: IOException) { } }

    override fun onText(connection: WebSocketServer.Connection, text: String) {
        val session = session(connection) ?: return
        try {
            if (!session.authorized) preAuthenticated(session, text) else authenticated(session, text)
        } catch (error: IOException) { connection.close(1011) }
        catch (error: Exception) { log("Unexpected error: ${error.javaClass.simpleName}"); connection.close(1011) }
    }

    // ---- before a TV is trusted ----------------------------------------------------------------------------------

    private fun preAuthenticated(session: Session, text: String) {
        val connection = session.connection
        if (text.length > 512 || clock.nowMs() >= session.deadlineMs && !session.pairingRequested) { connection.close(1008); return }
        val message = try { Protocol.parseObject(text) } catch (_: ProtocolError) { connection.close(1008); return }
        if (!Protocol.hasVersion(message)) { connection.close(1008); return }
        when (message.opt("type")) {
            "pairing-received" -> { if (session.pairingRequested) connection.close(1000) else connection.close(1008) }
            "pair-tv" -> pairTv(session, message)
            "authenticate" -> authenticate(session, message)
            else -> connection.close(1008)
        }
    }

    private fun authenticate(session: Session, message: JSONObject) {
        val deviceId = message.opt("deviceId") as? String
        val token = message.opt("token") as? String
        if (session.pairingRequested || deviceId == null || token == null || !registry.accepts(deviceId, token)) { session.connection.close(1008); return }
        session.deviceId = deviceId
        session.authorized = true
        registry.touch(deviceId)
        send(session, Protocol.gatewayStatus(hostName(), activeStream(), runningAppId))
        send(session, Protocol.capabilities())
        send(session, Protocol.sessionStatus("idle"))
        log("TV authenticated")
        onActivity()
    }

    private fun refusePairing(session: Session, nonce: String, code: String, requestId: String? = null) {
        pairing.cancel(session.clientId)
        sendQuietly(session, Protocol.pairingError(nonce, code, requestId))
        session.connection.close(1000)
    }

    private fun pairTv(session: Session, message: JSONObject) {
        val connection = session.connection
        val nonce = message.opt("nonce") as? String
        if (session.pairingRequested || message.length() != 3 || nonce == null || !Hex.isHex(nonce, 32)) { connection.close(1008); return }
        val request = pairing.begin(session.clientId, nonce)
        if (request == null) { refusePairing(session, nonce, "pairing-unavailable"); return }
        session.pairingRequested = true
        val valid = { connection.isOpen && pairing.waiting(request.client, request.id) }
        val shown = {
            if (!connection.isOpen) throw IOException("Pairing cancelled")
            send(session, Protocol.pairingPending(request, (request.deadlineMs - clock.nowMs()).coerceAtLeast(1)))
        }
        val decisionLock = Any()
        var approved = false
        val decide = { allowed: Boolean ->
            synchronized(decisionLock) {
                if (!approved && connection.isOpen) {
                    var failure = if (!allowed && pairing.waiting(request.client, request.id)) "pairing-denied" else "pairing-closed"
                    if (allowed) {
                        var credential: Credential? = null
                        try { credential = pairing.approve(request.client, request.id) } catch (_: Exception) { failure = "pairing-pc-storage" }
                        if (credential != null) {
                            try {
                                send(session, Protocol.pairingApproved(request, credential))
                                approved = true
                                failure = ""
                                // The saved credential survives, but the pairing socket cannot wait forever for receipt.
                                scheduler.schedule({ connection.close(1000) }, TvPairing.RECEIPT_MS, TimeUnit.MILLISECONDS)
                            } catch (_: IOException) { failure = "pairing-closed" }
                        }
                    }
                    if (failure.isNotEmpty()) refusePairing(session, request.nonce, failure, request.id) else onActivity()
                }
            }
        }
        val displayed = try { approver.show(request.code, valid, { try { shown() } catch (_: IOException) { pairing.cancel(session.clientId) } }, decide) } catch (_: Exception) { false }
        if (!displayed) { refusePairing(session, nonce, "pairing-pc-dialog"); return }
        // A request nobody answers ends by itself when its time is over.
        scheduler.schedule({
            synchronized(decisionLock) {
                if (!approved && connection.isOpen) refusePairing(session, request.nonce, "pairing-closed", request.id)
            }
        }, (request.deadlineMs - clock.nowMs()).coerceAtLeast(1), TimeUnit.MILLISECONDS)
    }

    // ---- after ---------------------------------------------------------------------------------------------------

    private fun authenticated(session: Session, text: String) {
        val message = try { Protocol.parseClient(text) } catch (error: ProtocolError) {
            sendQuietly(session, Protocol.error(error.requestType, error.code, error.message ?: "")); return
        }
        when (message) {
            is ClientMessage.GetApps -> {
                val apps = catalog.apps().map { AppEntry(it.id, it.title, it.artworkAvailable, it.id == runningAppId && activeStream()) }
                send(session, Protocol.apps(catalog.sourceId(), apps))
            }
            is ClientMessage.GetAppArtwork -> sendArtwork(session, message)
            is ClientMessage.StopSession -> stopStream(session, "idle", true)
            is ClientMessage.StopHostSession -> { stopStream(session, "idle", true); sendQuietly(session, Protocol.hostSessionStatus("stopped")) }
            is ClientMessage.Start -> start(session, message)
            is ClientMessage.Answer -> answer(session, message)
            is ClientMessage.Candidate -> candidate(session, message)
        }
    }

    private fun sendArtwork(session: Session, request: ClientMessage.GetAppArtwork) {
        val known = request.sourceId == null || request.sourceId == catalog.sourceId()
        val cover = if (known) catalog.artwork(request.appId) else null
        val (mime, bytes) = cover ?: ("" to ByteArray(0))
        val requestId = request.requestId
        if (requestId == null) { // A TV that does not ask for chunks gets one message.
            val reply = JSONObject().put("version", 1).put("type", "app-artwork").put("appId", request.appId).put("available", bytes.isNotEmpty())
            if (bytes.isNotEmpty()) reply.put("mimeType", mime).put("data", java.util.Base64.getEncoder().encodeToString(bytes))
            send(session, reply); return
        }
        for (chunk in Protocol.artworkChunks(request.appId, requestId, mime, bytes)) send(session, chunk)
    }

    /** The one place a stream's state is reset; call with [lock] held. */
    private fun clearSession() { sessionId = 0; streamingClient = 0; runningAppId = null; sessionState = "idle" }

    private fun activeStream(): Boolean = synchronized(lock) { sessionId != 0L }

    private fun start(session: Session, request: ClientMessage.Start): Unit = synchronized(mediaLock) {
        if (!session.connection.isOpen) return
        if (request.type == "resume-session") { sendQuietly(session, Protocol.error(request.type, "unsupported-message", "Resume is not supported by this host")); return }
        val id: Long
        synchronized(lock) {
            if (sessionId != 0L) {
                if (request.type == "switch-session" && streamingClient == session.clientId) { /* handled below: stop, then start */ }
                else { sendQuietly(session, Protocol.error(request.type, "session-active", "Stop the active session before starting another")); return }
            }
        }
        if (request.type == "switch-session") stopStream(session, null, false)
        if (catalog.apps().none { it.id == request.appId }) { sendQuietly(session, Protocol.error(request.type, "invalid-application", "Selected application no longer exists")); return }
        synchronized(lock) {
            if (!canStream()) {
                sendQuietly(session, Protocol.error(request.type, "host-stopped", "Turn on the Android host to stream."))
                return
            }
            if (sessionId != 0L) { sendQuietly(session, Protocol.error(request.type, "session-active", "Stop the active session before starting another")); return }
            id = ++lastSessionId; sessionId = id; streamingClient = session.clientId; runningAppId = request.appId; sessionState = "starting"
        }
        val settings = AndroidProfile.effective(request.settings)
        val launchMessage = if (request.appId == AppCatalogModel.SCREEN_ID) null
            else "Requesting the app on Android. Android may prevent background launches; the stream shows the current screen."
        val notice = listOfNotNull(launchMessage, AndroidProfile.adjustmentNotice(request.settings)).joinToString(" ")
        sendQuietly(session, Protocol.sessionStatus("starting", id, notice)); sendQuietly(session, Protocol.sessionStatus("starting-webrtc", id))
        val sink = object : MediaSink {
            private fun current() = synchronized(lock) { sessionId == id && streamingClient == session.clientId }
            override fun offer(sdp: String) { if (current()) sendQuietly(session, Protocol.offer(id, sdp)) }
            override fun candidate(candidate: String, mid: String) { if (current()) sendQuietly(session, Protocol.candidate(id, candidate, mid)) }
            override fun streaming() {
                synchronized(lock) {
                    if (sessionId != id || streamingClient != session.clientId) return
                    sessionState = "streaming"
                }
                sendQuietly(session, Protocol.sessionStatus("streaming", id)); onActivity()
            }
            override fun hostStats(frames: Int, meanMs: Double, maxMs: Double) {
                if (current() && frames > 0) sendQuietly(session, Protocol.hostStats(frames, meanMs, maxMs))
            }
            override fun connection(poor: Boolean) { if (current()) sendQuietly(session, Protocol.connectionStatus(poor)) }
            override fun failed(reason: String): Unit = synchronized(mediaLock) {
                synchronized(lock) {
                    if (sessionId != id || streamingClient != session.clientId) return
                    clearSession()
                }
                endMedia()
                sendQuietly(session, Protocol.sessionStatus("error", id, reason)); onActivity()
            }
        }
        try {
            if (request.appId != AppCatalogModel.SCREEN_ID) {
                check(catalog.launch(request.appId)) { "Android could not open the selected app. Open Android Screen to stream what is visible." }
            }
            media.start(request.appId, settings, sink)
        }
        catch (error: Exception) {
            synchronized(lock) { if (sessionId == id) clearSession() }
            sendQuietly(session, Protocol.sessionStatus("error", id, error.message ?: "Could not start the stream")); onActivity()
        }
        onActivity()
    }

    private fun stopStream(session: Session, finalState: String?, reply: Boolean): Unit = synchronized(mediaLock) {
        val had = synchronized(lock) {
            if (sessionId == 0L || streamingClient != session.clientId) false
            else { clearSession(); true }
        }
        if (had) endMedia()
        if (reply && finalState != null) sendQuietly(session, Protocol.sessionStatus(finalState))
        onActivity()
    }

    private fun endMedia() { try { media.stop() } catch (error: Exception) { log("Media stop failed: ${error.javaClass.simpleName}") } }

    private fun answer(session: Session, message: ClientMessage.Answer): Unit = synchronized(mediaLock) {
        if (!isCurrent(session, message.sessionId)) { log("Ignored an answer for an inactive session"); return }
        try { media.applyAnswer(message.sdp) } catch (error: Exception) {
            stopStream(session, null, false); sendQuietly(session, Protocol.sessionStatus("error", message.sessionId, "The TV's answer was not accepted")); return
        }
        // Once per stream, what the TV's answer says about the low-latency playout (the PC gateway's media-facts).
        sendQuietly(session, Protocol.mediaFacts(SdpMunger.playoutDelayNegotiated(message.sdp), "not-applied"))
    }

    private fun candidate(session: Session, message: ClientMessage.Candidate): Unit = synchronized(mediaLock) {
        if (!isCurrent(session, message.sessionId)) return
        try { media.addCandidate(message.candidate, message.mid) } catch (_: Exception) { /* One bad candidate does not end a stream. */ }
    }

    private fun isCurrent(session: Session, id: Long) = synchronized(lock) { sessionId == id && streamingClient == session.clientId }

    // ---- for the screen ------------------------------------------------------------------------------------------

    /** Stops capture without closing the library or any ongoing pairing request. */
    fun stopActiveStream(): Unit = synchronized(mediaLock) {
        val owner = synchronized(lock) { sessions[streamingClient] } ?: return
        stopStream(owner, "idle", true)
    }

    /** Closes every connection (the service is stopping). */
    fun closeAll(): Unit = synchronized(mediaLock) {
        val all = synchronized(lock) { sessions.values.toList() }
        all.forEach { it.connection.close(1001) }
        val had = synchronized(lock) { val h = sessionId != 0L; clearSession(); h }
        if (had) endMedia()
    }

    fun connectedTvs(): Int = synchronized(lock) { sessions.values.count { it.authorized } }

    fun state(): String = synchronized(lock) { sessionState }
}
