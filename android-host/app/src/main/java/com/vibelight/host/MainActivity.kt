package com.vibelight.host

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import com.vibelight.host.apps.AppCatalogFilter
import com.vibelight.host.apps.AppFilterMode
import com.vibelight.host.apps.HostAppItem
import com.vibelight.host.service.StreamingForegroundService
import com.vibelight.host.ui.AndroidTheme
import java.net.Inet4Address
import java.net.NetworkInterface

class MainActivity : AppCompatActivity() {
    private var currentThemeId = "prism"
    private var filterMode = AppFilterMode.ALL
    private var serviceRunning = false
    private var searchQuery = ""

    private val projectionLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val intent = Intent(this, StreamingForegroundService::class.java)
        if (result.resultCode == Activity.RESULT_OK && result.data != null) {
            intent.putExtra(StreamingForegroundService.EXTRA_PROJECTION_DATA, result.data)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            startForegroundService(intent)
        } else {
            startService(intent)
        }
        serviceRunning = true
        renderUi()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        renderUi()
    }

    private fun localLanIp(): String {
        return try {
            NetworkInterface.getNetworkInterfaces().toList()
                .flatMap { it.inetAddresses.toList() }
                .firstOrNull { !it.isLoopbackAddress && it is Inet4Address }
                ?.hostAddress ?: "LAN IP unavailable"
        } catch (_: Exception) {
            "LAN IP unavailable"
        }
    }

    private fun queryInstalledApps(): List<HostAppItem> {
        val pm = packageManager
        val launchIntent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        return pm.queryIntentActivities(launchIntent, 0).take(40).mapIndexed { idx, info ->
            val pkg = info.activityInfo.packageName
            val label = info.loadLabel(pm)?.toString()?.ifBlank { pkg } ?: pkg
            HostAppItem(idx + 2, pkg, label, isGame = false, selected = true)
        }
    }

    private fun renderUi() {
        val palette = AndroidTheme.byId(currentThemeId)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor(palette.backgroundHex))
            setPadding(40, 48, 40, 40)
        }

        val title = TextView(this).apply {
            text = "${getString(R.string.app_name)} · v5.0.2"
            textSize = 22f
            setTextColor(Color.WHITE)
        }
        val ipInfo = TextView(this).apply {
            text = "LAN: ${localLanIp()}:8000 (Discovery UDP 8001)"
            textSize = 14f
            setTextColor(Color.parseColor(palette.accentHex))
            setPadding(0, 8, 0, 8)
        }
        val notice = TextView(this).apply {
            text = getString(R.string.controller_notice)
            textSize = 13f
            setTextColor(Color.LTGRAY)
            setPadding(0, 4, 0, 18)
        }

        val toggleBtn = Button(this).apply {
            text = if (serviceRunning) "Stop Host Service" else "Start WebRTC Host (MediaProjection + WS 8000)"
            setBackgroundColor(Color.parseColor(palette.accentHex))
            setTextColor(Color.parseColor("#081018"))
            setOnClickListener {
                if (serviceRunning) {
                    stopService(Intent(this@MainActivity, StreamingForegroundService::class.java))
                    serviceRunning = false
                    renderUi()
                } else {
                    val mpm = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
                    projectionLauncher.launch(mpm.createScreenCaptureIntent())
                }
            }
        }

        val pending = StreamingForegroundService.trustStore.pendingRequests()
        val pairingBox = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(0, 14, 0, 14)
        }
        pending.forEach { req ->
            val pText = TextView(this).apply {
                text = "TV Pairing Request: ${req.tvName} · Code ${req.code}"
                setTextColor(Color.YELLOW)
                textSize = 15f
            }
            val approveBtn = Button(this).apply {
                text = "Approve ${req.tvName}"
                setOnClickListener {
                    StreamingForegroundService.activeInstance?.approvePendingTv(req.tvId)
                    renderUi()
                }
            }
            val declineBtn = Button(this).apply {
                text = "Decline"
                setOnClickListener {
                    StreamingForegroundService.activeInstance?.declinePendingTv(req.tvId)
                    renderUi()
                }
            }
            pairingBox.addView(pText)
            pairingBox.addView(approveBtn)
            pairingBox.addView(declineBtn)
        }

        val themeRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(0, 14, 0, 14)
        }
        AndroidTheme.ALL.forEach { t ->
            val btn = Button(this).apply {
                text = t.id.replaceFirstChar { it.uppercase() }
                setOnClickListener {
                    currentThemeId = t.id
                    renderUi()
                }
            }
            themeRow.addView(btn)
        }

        val searchBox = EditText(this).apply {
            hint = "Filter launchable apps..."
            setText(searchQuery)
            setTextColor(Color.WHITE)
            setHintTextColor(Color.GRAY)
        }
        val applyFilterBtn = Button(this).apply {
            text = "Apply Filter"
            setOnClickListener {
                searchQuery = searchBox.text?.toString().orEmpty()
                renderUi()
            }
        }

        val catalog = AppCatalogFilter.buildCatalog(
            screenTitle = getString(R.string.android_screen_card),
            installedApps = queryInstalledApps(),
            query = searchQuery,
            mode = filterMode
        )

        val listView = TextView(this).apply {
            text = catalog.joinToString("\n") { "• [${it.id}] ${it.title}" }
            setTextColor(Color.WHITE)
            setPadding(0, 16, 0, 16)
        }

        root.addView(title)
        root.addView(ipInfo)
        root.addView(notice)
        root.addView(toggleBtn)
        root.addView(pairingBox)
        root.addView(themeRow)
        root.addView(searchBox)
        root.addView(applyFilterBtn)
        root.addView(listView)

        val scroll = ScrollView(this).apply { addView(root) }
        setContentView(scroll)
    }
}
