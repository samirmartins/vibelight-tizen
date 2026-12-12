package com.vibelight.host.service

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import com.vibelight.host.MainActivity
import com.vibelight.host.R

/** The three kinds of notice: the foreground one while the host runs, and the two that ask the owner to act. */
class Notifier(private val context: Context) {
    private val manager = context.getSystemService(NotificationManager::class.java)

    init {
        manager.createNotificationChannel(NotificationChannel(HOST_CHANNEL, context.getString(R.string.channel_host), NotificationManager.IMPORTANCE_LOW))
        manager.createNotificationChannel(NotificationChannel(ALERT_CHANNEL, context.getString(R.string.channel_alerts), NotificationManager.IMPORTANCE_HIGH))
    }

    private fun open(extra: String?): PendingIntent {
        val intent = Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        if (extra != null) intent.putExtra(extra, true)
        return PendingIntent.getActivity(context, extra.hashCode(), intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    fun host(address: String?): Notification {
        val stop = PendingIntent.getService(context, 1, Intent(context, HostService::class.java).setAction(HostService.ACTION_STOP), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        return Notification.Builder(context, HOST_CHANNEL).setSmallIcon(R.mipmap.ic_launcher).setContentTitle(context.getString(R.string.app_name))
            .setContentText(context.getString(R.string.notif_running, address ?: context.getString(R.string.no_address))).setOngoing(true)
            .setContentIntent(open(null)).addAction(Notification.Action.Builder(null, context.getString(R.string.notif_stop), stop).build()).build()
    }

    fun pairingRequest() = alert(PAIRING_ID, R.string.notif_pairing_title, R.string.notif_pairing_text, null)

    fun captureNeeded() = alert(CAPTURE_ID, R.string.notif_capture_title, R.string.notif_capture_text, MainActivity.EXTRA_ALLOW_CAPTURE)

    fun cancelCapture() = manager.cancel(CAPTURE_ID)

    fun cancelPairing() = manager.cancel(PAIRING_ID)

    private fun alert(id: Int, title: Int, text: Int, extra: String?) {
        val notification = Notification.Builder(context, ALERT_CHANNEL).setSmallIcon(R.mipmap.ic_launcher).setContentTitle(context.getString(title))
            .setContentText(context.getString(text)).setAutoCancel(true).setContentIntent(open(extra)).build()
        try { manager.notify(id, notification) } catch (_: SecurityException) { /* Without the notification permission the screen still shows it. */ }
    }

    companion object {
        const val HOST_CHANNEL = "vibelight_host"
        const val ALERT_CHANNEL = "vibelight_alerts"
        const val HOST_ID = 5002
        private const val PAIRING_ID = 5003
        private const val CAPTURE_ID = 5004
    }
}
