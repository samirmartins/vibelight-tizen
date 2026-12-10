package com.vibelight.host

import android.content.Intent
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import com.vibelight.host.apps.AppCatalogFilter
import com.vibelight.host.apps.AppFilterMode
import com.vibelight.host.apps.HostAppItem
import com.vibelight.host.service.StreamingForegroundService
import com.vibelight.host.ui.AndroidTheme

class MainActivity : AppCompatActivity() {
    private var currentThemeId = "prism"
    private var filterMode = AppFilterMode.ALL
    private var serviceRunning = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        renderUi()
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
        val notice = TextView(this).apply {
            text = getString(R.string.controller_notice)
            textSize = 14f
            setTextColor(Color.LTGRAY)
            setPadding(0, 12, 0, 20)
        }

        val toggleBtn = Button(this).apply {
            text = if (serviceRunning) "Stop Host Service" else "Start Host Service (UDP 8001)"
            setBackgroundColor(Color.parseColor(palette.accentHex))
            setTextColor(Color.parseColor("#081018"))
            setOnClickListener {
                val intent = Intent(this@MainActivity, StreamingForegroundService::class.java)
                if (serviceRunning) {
                    stopService(intent)
                    serviceRunning = false
                } else {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) startForegroundService(intent) else startService(intent)
                    serviceRunning = true
                }
                renderUi()
            }
        }

        val themeRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(0, 20, 0, 20)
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
            setTextColor(Color.WHITE)
            setHintTextColor(Color.GRAY)
        }

        val catalog = AppCatalogFilter.buildCatalog(
            screenTitle = getString(R.string.android_screen_card),
            installedApps = listOf(HostAppItem(2, packageName, getString(R.string.app_name), isGame = false, selected = true)),
            query = searchBox.text?.toString().orEmpty(),
            mode = filterMode
        )

        val listView = TextView(this).apply {
            text = catalog.joinToString("\n") { "• [${it.id}] ${it.title}" }
            setTextColor(Color.WHITE)
            setPadding(0, 16, 0, 16)
        }

        root.addView(title)
        root.addView(notice)
        root.addView(toggleBtn)
        root.addView(themeRow)
        root.addView(searchBox)
        root.addView(listView)

        val scroll = ScrollView(this).apply { addView(root) }
        setContentView(scroll)
    }
}
