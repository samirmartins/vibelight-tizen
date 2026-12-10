package com.vibelight.host.service

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import com.vibelight.host.R
import com.vibelight.host.apps.AppCatalogFilter
import com.vibelight.host.apps.HostAppItem
import com.vibelight.host.discovery.LanDiscoveryServer
import com.vibelight.host.media.AndroidWebRtcStreamer
import com.vibelight.host.pairing.TrustStore
import com.vibelight.host.signaling.GatewaySignalingProtocol
import com.vibelight.host.signaling.SignalingWebSocketServer

enum class CaptureState { IDLE, STARTING, STREAMING, STOPPING }

class StreamingForegroundService : Service() {
    companion object {
        const val CHANNEL_ID = "vibelight_streaming_channel"
        const val NOTIFICATION_ID = 5002
        const val EXTRA_PROJECTION_DATA = "vibelight.extra.PROJECTION_DATA"

        val trustStore = TrustStore()

        @Volatile
        var activeInstance: StreamingForegroundService? = null
            private set
    }

    @Volatile
    var state: CaptureState = CaptureState.IDLE
        private set

    private var discoveryServer: LanDiscoveryServer? = null
    private var signalingServer: SignalingWebSocketServer? = null
    private var streamer: AndroidWebRtcStreamer? = null
    private var projectionIntent: Intent? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        activeInstance = this
        ensureChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        state = CaptureState.STARTING
        @Suppress("DEPRECATION")
        projectionIntent = intent?.getParcelableExtra(EXTRA_PROJECTION_DATA)

        val notification = Notification.Builder(this, CHANNEL_ID)
            .setContentTitle(getString(R.string.app_name))
            .setContentText(getString(R.string.controller_notice))
            .setSmallIcon(R.mipmap.ic_launcher)
            .setOngoing(true)
            .build()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }

        if (streamer == null) {
            streamer = AndroidWebRtcStreamer(applicationContext) { candidate ->
                val safeCand = candidate.sdp.replace("\\", "\\\\").replace("\"", "\\\"")
                val safeMid = (candidate.sdpMid ?: "0").replace("\"", "")
                signalingServer?.broadcast(
                    "{\"version\":1,\"type\":\"candidate\",\"sdpMid\":\"$safeMid\"," +
                        "\"sdpMLineIndex\":${candidate.sdpMLineIndex},\"candidate\":\"$safeCand\"}"
                )
            }
        }

        if (discoveryServer == null) {
            discoveryServer = LanDiscoveryServer(hostNameProvider = { Build.MODEL ?: "Android" }).also { it.start() }
        }
        if (signalingServer == null) {
            val protocol = GatewaySignalingProtocol(
                hostNameProvider = { Build.MODEL ?: "Android" },
                trustStore = trustStore,
                catalogProvider = { queryLaunchableCatalog() },
                offerProvider = { appId ->
                    launchAppIfSelected(appId)
                    streamer?.startAndCreateOffer(projectionIntent) ?: ""
                }
            )
            signalingServer = SignalingWebSocketServer(
                protocol = protocol,
                onRemoteAnswer = { sdp -> streamer?.applyRemoteAnswer(sdp) },
                onRemoteCandidate = { cand -> streamer?.addRemoteCandidate("0", 0, cand) },
                onDisconnect = { streamer?.stop() }
            ).also { it.start() }
        }
        state = CaptureState.STREAMING
        return START_NOT_STICKY
    }

    fun approvePendingTv(tvId: String): Boolean {
        val approved = trustStore.approvePairing(tvId) ?: return false
        signalingServer?.broadcast(
            "{\"version\":1,\"type\":\"pairing-approved\",\"tvId\":\"${approved.id}\",\"token\":\"${approved.token}\"}"
        )
        return true
    }

    fun declinePendingTv(tvId: String): Boolean {
        val declined = trustStore.declinePairing(tvId)
        if (declined) {
            signalingServer?.broadcast("{\"version\":1,\"type\":\"pairing-declined\",\"tvId\":\"$tvId\"}")
        }
        return declined
    }

    private fun queryLaunchableCatalog(): List<HostAppItem> {
        val pm = packageManager
        val launchIntent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        val resolved = pm.queryIntentActivities(launchIntent, 0)
        val installed = resolved.mapIndexed { idx, info ->
            val pkg = info.activityInfo.packageName
            val label = info.loadLabel(pm)?.toString()?.ifBlank { pkg } ?: pkg
            HostAppItem(id = idx + 2, packageName = pkg, title = label, isGame = false, selected = true)
        }
        return AppCatalogFilter.buildCatalog(getString(R.string.android_screen_card), installed)
    }

    private fun launchAppIfSelected(appId: Int) {
        if (appId <= 1) return
        val item = queryLaunchableCatalog().firstOrNull { it.id == appId } ?: return
        val launch = packageManager.getLaunchIntentForPackage(item.packageName) ?: return
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        startActivity(launch)
    }

    override fun onDestroy() {
        state = CaptureState.STOPPING
        activeInstance = null
        streamer?.stop()
        streamer = null
        discoveryServer?.stop()
        discoveryServer = null
        signalingServer?.stop()
        signalingServer = null
        state = CaptureState.IDLE
        super.onDestroy()
    }

    private fun ensureChannel() {
        val manager = getSystemService(NotificationManager::class.java) ?: return
        if (manager.getNotificationChannel(CHANNEL_ID) == null) {
            val channel = NotificationChannel(CHANNEL_ID, getString(R.string.app_name), NotificationManager.IMPORTANCE_LOW)
            manager.createNotificationChannel(channel)
        }
    }
}
