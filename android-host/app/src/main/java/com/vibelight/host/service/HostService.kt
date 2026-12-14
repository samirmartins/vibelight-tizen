package com.vibelight.host.service

import android.Manifest
import android.app.Service
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder

/** Keeps the host alive in the foreground while the phone sleeps in a pocket; the work itself lives in [HostRuntime]. */
class HostService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val runtime = HostRuntime.get(this)
        if (intent?.action == ACTION_STOP) { runtime.stop(); stopSelf(); return START_NOT_STICKY }
        var type = ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
        // The microphone type exists from Android 11 and is only allowed once the permission is granted; without it there is no sound.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
        try { startForeground(Notifier.HOST_ID, runtime.notifier.host(runtime.address()), type) }
        catch (error: Exception) { runtime.startRefused(error.message ?: error.javaClass.simpleName); stopSelf(); return START_NOT_STICKY }
        if (runtime.start() != StartResult.STARTED) { stopSelf(); return START_NOT_STICKY }
        return START_NOT_STICKY
    }

    override fun onConfigurationChanged(newConfig: Configuration) { super.onConfigurationChanged(newConfig); HostRuntime.get(this).screenChanged() }

    override fun onDestroy() { HostRuntime.get(this).stop(); super.onDestroy() }

    companion object { const val ACTION_STOP = "com.vibelight.host.STOP" }
}
