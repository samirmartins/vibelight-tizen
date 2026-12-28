package com.vibelight.host.service

import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.drawable.Drawable
import android.os.Build
import com.vibelight.host.R
import com.vibelight.host.core.AppCatalog
import com.vibelight.host.core.AppCatalogModel
import com.vibelight.host.core.AppEntry
import com.vibelight.host.core.InstalledApp
import com.vibelight.host.storage.Prefs
import java.io.ByteArrayOutputStream

/** The phone's launchable apps as the TV sees them; the owner's choices live in [Prefs]. */
class AndroidAppCatalog(private val context: Context, private val prefs: Prefs, private val sourceId: String) : AppCatalog {
    override fun sourceId(): String = sourceId

    fun installed(): List<InstalledApp> {
        val pm = context.packageManager
        val launcher = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        return pm.queryIntentActivities(launcher, 0).mapNotNull { info ->
            val pkg = info.activityInfo.packageName
            if (pkg == context.packageName) return@mapNotNull null
            val label = info.loadLabel(pm)?.toString()?.ifBlank { pkg } ?: pkg
            InstalledApp(pkg, label.take(120), isGame(info.activityInfo.applicationInfo))
        }.distinctBy { it.packageName }
    }

    @Suppress("DEPRECATION")
    private fun isGame(info: ApplicationInfo): Boolean =
        (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && info.category == ApplicationInfo.CATEGORY_GAME) || (info.flags and ApplicationInfo.FLAG_IS_GAME) != 0

    override fun apps(): List<AppEntry> = AppCatalogModel.forTv(context.getString(R.string.android_screen_card), installed(), prefs.chosenApps)

    override fun artwork(appId: String): Pair<String, ByteArray>? {
        val drawable: Drawable = try {
            if (appId == AppCatalogModel.SCREEN_ID) context.packageManager.getApplicationIcon(context.packageName) else context.packageManager.getApplicationIcon(appId)
        } catch (_: Exception) { return null }
        val bitmap = Bitmap.createBitmap(SIZE, SIZE, Bitmap.Config.ARGB_8888)
        drawable.setBounds(0, 0, SIZE, SIZE); drawable.draw(Canvas(bitmap))
        val out = ByteArrayOutputStream()
        bitmap.compress(Bitmap.CompressFormat.PNG, 100, out); bitmap.recycle()
        return "image/png" to out.toByteArray()
    }

    /** Requests the app launch before streaming. Android may refuse a background launch without reporting it. */
    override fun launch(appId: String): Boolean {
        return try {
            val intent = context.packageManager.getLaunchIntentForPackage(appId) ?: return false
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(intent); true
        } catch (_: Exception) { false }
    }

    private companion object { const val SIZE = 256 }
}
