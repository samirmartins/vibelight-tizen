package com.vibelight.host.service

import android.content.Context
import android.content.Intent
import android.net.wifi.WifiManager
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import com.vibelight.host.R
import com.vibelight.host.core.GatewayEndpoint
import com.vibelight.host.core.HostIdentity
import com.vibelight.host.core.PairingApprover
import com.vibelight.host.core.PairingOutcome
import com.vibelight.host.core.PairingScreen
import com.vibelight.host.core.ProjectionGate
import com.vibelight.host.core.StartTrace
import com.vibelight.host.core.StoreException
import com.vibelight.host.core.TvPairing
import com.vibelight.host.core.TvRegistry
import com.vibelight.host.core.ws.WebSocketServer
import com.vibelight.host.media.AndroidMediaEngine
import com.vibelight.host.media.CaptureSource
import com.vibelight.host.storage.KeystoreStore
import com.vibelight.host.storage.Prefs
import java.io.File
import java.io.IOException
import java.net.Inet4Address
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/** A TV asking to pair, waiting for the owner's answer on this phone. */
class PairingPrompt(val code: String, private val stillValid: () -> Boolean, private val answer: (allowed: Boolean, byOwner: Boolean) -> Unit) {
    fun valid(): Boolean = stillValid()
    fun decide(allowed: Boolean) = answer(allowed, true)
    /** Refused because pairing closed, not because the owner answered: nothing to report on screen. */
    fun dismiss() = answer(false, false)
}

enum class StartResult { STARTED, PORT_BUSY, STORAGE, REFUSED }

/**
 * Everything that lives while the host runs, owned by the process rather than by a screen: the screen only looks at it and
 * asks it to do things, so turning the phone or closing the app does not end a stream.
 */
class HostRuntime private constructor(private val app: Context) {
    val prefs = Prefs(app)
    val notifier = Notifier(app)
    private val store = KeystoreStore(File(app.filesDir, "host"))
    val registry = TvRegistry(store)
    val pairing = TvPairing(registry)
    val gate = ProjectionGate(singleUse = Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
    private val listeners = CopyOnWriteArrayList<() -> Unit>()
    private val scheduler = Executors.newScheduledThreadPool(2) { runnable -> Thread(runnable, "vibelight-host").also { it.isDaemon = true } }
    private var identity: HostIdentity? = null
    @Volatile private var projectionData: Intent? = null
    @Volatile var prompt: PairingPrompt? = null; private set
    @Volatile var pairingOutcome: PairingOutcome = PairingOutcome.NONE; private set
    /** Grows with each new window, request or closing, so a late answer cannot report on a screen that moved on. */
    @Volatile private var pairingRound = 0
    @Volatile var running = false; private set
    @Volatile var lastError: StartResult? = null; private set
    @Volatile var pairingError: StartResult? = null; private set
    /** Why Android refused to start the host, for the screen. */
    @Volatile var refusal: String = ""; private set

    fun startRefused(reason: String) { refusal = reason; lastError = StartResult.REFUSED; trace(reason); changed() }

    fun trace(step: String) { prefs.startTrace = StartTrace.add(prefs.startTrace, step) }

    private val streamLogLock = Any()

    /** What the media engine says during a stream: an independent lock also permits logging during service teardown. */
    fun recordStream(line: String) = synchronized(streamLogLock) {
        android.util.Log.i("VibeLight", line)
        prefs.streamLog = StartTrace.add(prefs.streamLog, line)
    }

    fun clearTrace() { prefs.startTrace = "" }

    /** A crash leaves its reason for the next time the screen opens. */
    private fun recordCrashes() {
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, error ->
            try { trace("${app.getString(R.string.trace_crash)}: ${error.javaClass.simpleName}: ${error.message}") } catch (_: Exception) { }
            previous?.uncaughtException(thread, error)
        }
    }

    lateinit var catalog: AndroidAppCatalog; private set
    private var endpoint: GatewayEndpoint? = null
    private var mediaEngine: AndroidMediaEngine? = null
    var timingEnabled: Boolean
        get() = mediaEngine?.timingEnabled == true
        set(value) { mediaEngine?.timingEnabled = value }
    private var server: WebSocketServer? = null
    private var screenVisible = false
    private var pairingExpiry: ScheduledFuture<*>? = null
    private var wifiLock: WifiManager.WifiLock? = null
    private var wakeLock: PowerManager.WakeLock? = null

    private val captureSource = object : CaptureSource {
        override fun projectionData(): Intent? = projectionData
        override fun captureStopped() { projectionData = null; changed() }
    }

    init {
        recordCrashes()
        try { identity = HostIdentity.loadOrCreate(store) } catch (_: StoreException) { lastError = StartResult.STORAGE }
        val sourceId = "android-" + (identity?.fingerprint?.take(16) ?: "unknown")
        catalog = AndroidAppCatalog(app, prefs, sourceId)
        registry.onChanged = { changed() }
        gate.onChange = { state ->
            if (state == ProjectionGate.State.NEEDED) {
                projectionData = null
                if (running && (endpoint?.connectedTvs() ?: 0) > 0) notifier.captureNeeded()
            } else notifier.cancelCapture()
            changed()
        }
        identity?.let { id ->
            val engine = AndroidMediaEngine(app, captureSource, gate) { line -> recordStream(line) }
            // GatewayEndpoint serializes engine start/stop; no service monitor may be taken inside that operation.
            mediaEngine = engine
            val approver = PairingApprover { code, valid, shown, decide ->
                // The answer writes to the TV's socket, which Android forbids on the screen's thread: it closed the app.
                pairingOutcome = PairingOutcome.NONE
                val round = ++pairingRound
                prompt = PairingPrompt(code, valid) { allowed, byOwner ->
                    prompt = null; notifier.cancelPairing()
                    scheduler.execute {
                        val before = savedTvs()
                        decide(allowed)
                        if (byOwner && round == pairingRound) pairingOutcome = PairingScreen.outcome(allowed, before, savedTvs())
                        changed()
                    }
                }
                notifier.pairingRequest(); changed(); shown(); true
            }
            endpoint = GatewayEndpoint(id, registry, pairing, approver, ::hostName, catalog, engine, scheduler,
                canStream = { running }).also { it.onActivity = { changed() } }
        }
    }

    /** This phone's certificate identity, which a TV shows before pairing so the owner can compare it. */
    val fingerprint: String? get() = identity?.fingerprint

    private fun savedTvs(): Set<String> = try { registry.list().map { it.deviceId }.toSet() } catch (_: StoreException) { emptySet() }

    fun addListener(listener: () -> Unit) { listeners.add(listener) }

    fun removeListener(listener: () -> Unit) { listeners.remove(listener) }

    private fun changed() { for (listener in listeners) try { listener() } catch (_: Exception) { } }

    /** The phone was turned or resized: a running capture follows. */
    fun screenChanged() { mediaEngine?.screenChanged() }

    fun grantCapture(data: Intent) { projectionData = data; gate.grant() }

    fun hostName(): String {
        val raw = try { Settings.Global.getString(app.contentResolver, "device_name") } catch (_: Exception) { null } ?: Build.MODEL ?: ""
        return raw.filter { it.code >= 32 && it.code != 127 }.trim().take(60).ifEmpty { "Android" }
    }

    /** The address a TV types or scans for, or null without Wi-Fi. */
    fun address(): String? = try {
        val manager = app.getSystemService(ConnectivityManager::class.java)
        val active = manager.activeNetwork
        // The default route can be cellular or a VPN while Wi-Fi remains on the TV's LAN.
        @Suppress("DEPRECATION")
        manager.allNetworks.sortedByDescending { it == active }.firstNotNullOfOrNull { network ->
            val caps = manager.getNetworkCapabilities(network) ?: return@firstNotNullOfOrNull null
            val lan = caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) || caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
            val addresses = manager.getLinkProperties(network)?.linkAddresses.orEmpty()
                .mapNotNull { (it.address as? Inet4Address)?.hostAddress }
            com.vibelight.host.core.LanAddress.choose(lan, caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN), addresses)
        }
    } catch (_: Exception) { null }

    fun streaming(): Boolean = endpoint?.state() == "streaming"

    fun connectedTvs(): Int = endpoint?.connectedTvs() ?: 0

    private fun listen(): StartResult {
        if (server != null) return StartResult.STARTED
        val endpoint = endpoint ?: return StartResult.STORAGE
        val ws = WebSocketServer(PORT, endpoint)
        try { ws.start() } catch (_: IOException) { return StartResult.PORT_BUSY }
        server = ws
        return StartResult.STARTED
    }

    // A foreground phone with an authorized TV can serve its library without capture.
    // The deliberate pairing window keeps the listener available when the owner switches away.
    private fun stopListenerIfUnused() {
        if (running || pairing.isOpen() || (screenVisible && registry.count() > 0)) return
        server?.stop()
        server = null
    }

    @Synchronized fun setScreenVisible(visible: Boolean) {
        screenVisible = visible
        if (visible && registry.count() > 0) {
            pairingError = listen().takeUnless { it == StartResult.STARTED }
        } else stopListenerIfUnused()
    }

    @Synchronized fun openPairing() {
        pairingOutcome = PairingOutcome.NONE
        pairingRound++
        if (prompt?.valid() == true) return
        if (pairing.isOpen() && pairing.blockedStep() == null) return changed()
        pairingExpiry?.cancel(false)
        pairingError = listen().takeUnless { it == StartResult.STARTED }
        if (pairingError == null) {
            pairing.open()
            pairingExpiry = scheduler.schedule({ closePairing() }, TvPairing.WINDOW_MS, TimeUnit.MILLISECONDS)
        }
        changed()
    }

    @Synchronized fun closePairing() {
        pairingExpiry?.cancel(false)
        pairingExpiry = null
        pairing.close()
        prompt?.dismiss()
        pairingRound++
        pairingOutcome = PairingOutcome.NONE
        stopListenerIfUnused()
        changed()
    }

    @Synchronized fun start(): StartResult {
        if (running) return StartResult.STARTED
        val result = listen()
        if (result != StartResult.STARTED) return result.also { lastError = it; changed() }
        val wifi = app.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
        wifiLock = wifi.createWifiLock(WifiManager.WIFI_MODE_FULL_LOW_LATENCY, "vibelight:host").apply { setReferenceCounted(false); acquire() }
        wakeLock = (app.getSystemService(Context.POWER_SERVICE) as PowerManager).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "vibelight:host").apply { setReferenceCounted(false); acquire() }
        running = true; lastError = null; trace(app.getString(R.string.trace_running)); changed()
        return StartResult.STARTED
    }

    @Synchronized fun stop() {
        if (!running) return
        running = false
        endpoint?.stopActiveStream()
        stopListenerIfUnused()
        try { wifiLock?.release() } catch (_: Exception) { }; try { wakeLock?.release() } catch (_: Exception) { }
        wifiLock = null; wakeLock = null
        gate.revoke(); notifier.cancelCapture(); changed()
    }

    companion object {
        const val PORT = 8000
        @Volatile private var instance: HostRuntime? = null

        fun get(context: Context): HostRuntime = instance ?: synchronized(this) { instance ?: HostRuntime(context.applicationContext).also { instance = it } }
    }
}
