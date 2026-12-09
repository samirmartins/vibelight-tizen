package com.vibelight.host.service

import android.app.Service
import android.content.Intent
import android.os.IBinder

enum class CaptureState { IDLE, STARTING, STREAMING, STOPPING }

class StreamingForegroundService : Service() {
    @Volatile
    var state: CaptureState = CaptureState.IDLE
        private set

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        state = CaptureState.STREAMING
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        state = CaptureState.IDLE
        super.onDestroy()
    }
}
