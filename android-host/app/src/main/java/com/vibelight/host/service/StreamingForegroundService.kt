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
import com.vibelight.host.discovery.LanDiscoveryServer
import com.vibelight.host.signaling.SignalingWebSocketServer

enum class CaptureState { IDLE, STARTING, STREAMING, STOPPING }

class StreamingForegroundService : Service() {
    companion object {
        const val CHANNEL_ID = "vibelight_streaming_channel"
        const val NOTIFICATION_ID = 5002
    }

    @Volatile
    var state: CaptureState = CaptureState.IDLE
        private set

    private var discoveryServer: LanDiscoveryServer? = null
    private var signalingServer: SignalingWebSocketServer? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        ensureChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        state = CaptureState.STARTING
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
        if (discoveryServer == null) {
            discoveryServer = LanDiscoveryServer(hostNameProvider = { Build.MODEL ?: "Android" }).also { it.start() }
        }
        if (signalingServer == null) {
            signalingServer = SignalingWebSocketServer(
                hostNameProvider = { Build.MODEL ?: "Android" },
                catalogProvider = { AppCatalogFilter.buildCatalog(getString(R.string.android_screen_card), emptyList()) }
            ).also { it.start() }
        }
        state = CaptureState.STREAMING
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        state = CaptureState.STOPPING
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
