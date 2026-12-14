package com.vibelight.host

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.media.projection.MediaProjectionConfig
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Switch
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import com.vibelight.host.core.AppCatalogModel
import com.vibelight.host.core.AppFilter
import com.vibelight.host.core.Palette
import com.vibelight.host.core.Palettes
import com.vibelight.host.core.ProjectionGate
import com.vibelight.host.core.StartStep
import com.vibelight.host.core.StartSteps
import com.vibelight.host.service.HostRuntime
import com.vibelight.host.service.HostService
import com.vibelight.host.service.StartResult
import java.text.DateFormat
import java.util.Date

/** Three screens (Home, Apps, TVs and settings) over [HostRuntime]; nothing here owns a stream or a connection. */
class MainActivity : AppCompatActivity() {
    private lateinit var runtime: HostRuntime
    private lateinit var palette: Palette
    private lateinit var body: LinearLayout
    private lateinit var tabs: LinearLayout
    private var tab = 0
    private var query = ""
    private var filter = AppFilter.ALL
    private var pendingStart = false
    private val handler = Handler(Looper.getMainLooper())
    private val listener: () -> Unit = { runOnUiThread { if (tab != 1) render() } }
    private var shownAddress: String? = null
    private var pairingCountdown: TextView? = null
    private var approvalVisible = false
    // Only what changes with time is redrawn: rebuilding the screen under the finger loses the tap.
    private val ticker = object : Runnable { override fun run() {
        if (tab == 2) {
            val remaining = runtime.pairing.remainingMs()
            if ((remaining > 0) != (pairingCountdown != null) ||
                approvalVisible != (runtime.prompt?.valid() == true) || runtime.address() != shownAddress) render()
            else if (remaining > 0) pairingCountdown?.text = getString(R.string.pairing_open, mmss(remaining))
        }
        handler.postDelayed(this, 1000)
    } }

    private val projectionLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val data = result.data
        if (result.resultCode == Activity.RESULT_OK && data != null) {
            runtime.trace(getString(R.string.trace_capture_allowed))
            runtime.grantCapture(data)
            // Not only when this screen still remembers the tap: Android may have recreated it behind the system dialog.
            if (!runtime.running) startHostService()
        } else runtime.trace(getString(R.string.trace_capture_denied))
        pendingStart = false; render()
    }
    private val permissionLauncher = registerForActivityResult(ActivityResultContracts.RequestPermission()) { if (pendingStart) continueStart() else render() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        runtime = HostRuntime.get(this)
        tab = savedInstanceState?.getInt("selectedTab") ?: if (runtime.registry.count() == 0) 2 else 0
        palette = Palettes.byId(runtime.prefs.theme)
        val root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; fitsSystemWindows = true }
        tabs = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        body = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(16), dp(8), dp(16), dp(24)) }
        root.addView(tabs); root.addView(ScrollView(this).apply { addView(body) }, LinearLayout.LayoutParams(-1, 0, 1f))
        setContentView(root)
        render()
        if (intent?.getBooleanExtra(EXTRA_ALLOW_CAPTURE, false) == true) requestCapture()
    }

    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); if (intent.getBooleanExtra(EXTRA_ALLOW_CAPTURE, false)) requestCapture() }

    override fun onStart() { super.onStart(); runtime.setScreenVisible(true); runtime.addListener(listener); render(); handler.post(ticker) }

    override fun onStop() { runtime.removeListener(listener); handler.removeCallbacks(ticker); runtime.setScreenVisible(false); super.onStop() }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putInt("selectedTab", tab)
        super.onSaveInstanceState(outState)
    }

    // ---- actions -------------------------------------------------------------------------------------------------

    private fun granted(permission: String) = checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    private val asked = mutableSetOf<StartStep>()

    private fun startHost() { pendingStart = true; asked.clear(); runtime.clearTrace(); continueStart() }

    /** Optional permissions first (sound, notices), then the screen-capture permission, then the service. */
    private fun continueStart() {
        val step = StartSteps.next(granted(Manifest.permission.RECORD_AUDIO),
            Build.VERSION.SDK_INT < 33 || granted(Manifest.permission.POST_NOTIFICATIONS), asked, Build.VERSION.SDK_INT)
        asked.add(step)
        when (step) {
            StartStep.ASK_MICROPHONE -> permissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
            StartStep.ASK_NOTIFICATIONS -> permissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            StartStep.ASK_CAPTURE -> { runtime.trace(getString(R.string.trace_capture_asked)); requestCapture() }
        }
    }

    private fun requestCapture() {
        val manager = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        // The whole screen only: the host shows the apps it launches, and "a single app" would leave it in the background.
        projectionLauncher.launch(if (Build.VERSION.SDK_INT >= 34) manager.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay())
            else manager.createScreenCaptureIntent())
    }

    private fun startHostService() {
        runtime.trace(getString(R.string.trace_service))
        try { startForegroundService(Intent(this, HostService::class.java)) }
        catch (error: Exception) { runtime.startRefused(error.message ?: error.javaClass.simpleName) }
    }

    private fun stopHost() { runtime.stop(); stopService(Intent(this, HostService::class.java)); render() }

    // ---- drawing -------------------------------------------------------------------------------------------------

    private fun dp(value: Int) = (value * resources.displayMetrics.density).toInt()
    private fun color(hex: String) = Color.parseColor(hex)

    private fun label(text: CharSequence, size: Float = 14f, muted: Boolean = false, bold: Boolean = false) = TextView(this).apply {
        this.text = text; setTextSize(TypedValue.COMPLEX_UNIT_SP, size); setTextColor(color(if (muted) palette.muted else palette.text))
        if (bold) setTypeface(typeface, android.graphics.Typeface.BOLD); setPadding(0, dp(3), 0, dp(3))
    }

    private fun shape(fill: String, stroke: String? = null) = GradientDrawable().apply {
        cornerRadius = dp(10).toFloat(); setColor(color(fill)); if (stroke != null) setStroke(dp(1), color(stroke))
    }

    private fun card(vararg views: View) = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL; background = shape(palette.surface, palette.border); setPadding(dp(14), dp(10), dp(14), dp(12))
        for (view in views) addView(view)
        layoutParams = LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(10) }
    }

    private fun button(text: String, primary: Boolean = false, enabled: Boolean = true, onClick: () -> Unit) = Button(this).apply {
        this.text = text; isAllCaps = false; isEnabled = enabled; setTextColor(color(if (primary) palette.onAccent else palette.text))
        background = shape(if (primary) palette.accent else palette.surface, if (primary) palette.accent else palette.border)
        alpha = if (enabled) 1f else 0.5f; setOnClickListener { onClick() }
    }

    private fun row(vararg views: View) = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL; for (v in views) addView(v) }

    private fun render() {
        palette = Palettes.byId(runtime.prefs.theme)
        window.decorView.setBackgroundColor(color(palette.background))
        tabs.removeAllViews()
        listOf(R.string.tab_home, R.string.tab_apps, R.string.tab_tvs).forEachIndexed { index, title ->
            tabs.addView(Button(this).apply {
                text = getString(title); isAllCaps = false; setTextColor(color(if (index == tab) palette.onAccent else palette.text)); textSize = 13f
                background = shape(if (index == tab) palette.accent else palette.surface); setOnClickListener { tab = index; render() }
            }, LinearLayout.LayoutParams(0, -2, 1f).apply { setMargins(dp(4), dp(4), dp(4), 0) })
        }
        body.removeAllViews()
        pairingCountdown = null
        when (tab) { 0 -> home(); 1 -> apps(); else -> tvs() }
    }

    private fun mmss(ms: Long): String = "%d:%02d".format(ms / 60000, ms / 1000 % 60)

    private fun home() {
        val running = runtime.running
        val headline = when { !running -> R.string.headline_stopped; runtime.streaming() -> R.string.headline_streaming; else -> R.string.headline_ready }
        body.addView(label(getString(headline), 24f, bold = true))
        body.addView(label(getString(if (running) R.string.status_running else R.string.status_stopped), 13f, muted = true))
        runtime.lastError?.let { error ->
            val message = when (error) {
                StartResult.PORT_BUSY -> getString(R.string.error_port_busy)
                StartResult.REFUSED -> getString(R.string.error_refused, runtime.refusal)
                else -> getString(R.string.error_storage)
            }
            body.addView(card(label(message, 14f)))
        }
        val trace = runtime.prefs.startTrace
        if (!running && trace.isNotEmpty()) body.addView(card(label(getString(R.string.last_attempt), 12f, muted = true), label(trace, 14f)))
        body.addView(card(label(getString(R.string.step_one)), label(getString(R.string.step_two)), label(getString(R.string.step_three))))
        val captureText = when (runtime.gate.state) {
            ProjectionGate.State.NEEDED -> R.string.capture_needed; ProjectionGate.State.ARMED -> R.string.capture_ready; ProjectionGate.State.IN_USE -> R.string.capture_in_use
        }
        val actions = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        if (running && runtime.gate.state == ProjectionGate.State.NEEDED) actions.addView(button(getString(R.string.btn_allow_capture), primary = true) { requestCapture() })
        if (!granted(Manifest.permission.RECORD_AUDIO)) actions.addView(button(getString(R.string.btn_allow_mic)) { permissionLauncher.launch(Manifest.permission.RECORD_AUDIO) })
        body.addView(card(label(getString(captureText)), actions, label(getString(R.string.mic_hint), 12f, muted = true).also { if (granted(Manifest.permission.RECORD_AUDIO)) it.visibility = View.GONE }))
        body.addView(button(getString(if (running) R.string.btn_stop else R.string.btn_start), primary = !running) { if (running) stopHost() else startHost() }
            .also { it.layoutParams = LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(12) } })
        body.addView(label(getString(R.string.unlocked_hint), 12f, muted = true))
        body.addView(label(getString(R.string.controller_notice), 12f, muted = true))
    }

    private fun apps() {
        val installed = runtime.catalog.installed()
        val search = EditText(this).apply {
            hint = getString(R.string.apps_search_hint); setText(query); setTextColor(color(palette.text)); setHintTextColor(color(palette.muted)); inputType = InputType.TYPE_CLASS_TEXT
            background = shape(palette.surface, palette.border); setPadding(dp(12), dp(8), dp(12), dp(8))
        }
        val list = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        fun fill() {
            list.removeAllViews()
            for (entry in AppCatalogModel.forPhone(installed, runtime.prefs.chosenApps, query, filter)) {
                val toggle = Switch(this).apply {
                    isChecked = entry.shownOnTv
                    setOnCheckedChangeListener { _, _ -> runtime.prefs.chosenApps = AppCatalogModel.toggled(installed, runtime.prefs.chosenApps, entry.app.packageName) }
                }
                list.addView(row(label(entry.app.label, 15f).also { it.layoutParams = LinearLayout.LayoutParams(0, -2, 1f) }, toggle).apply { setPadding(0, dp(4), 0, dp(4)) })
            }
        }
        search.addTextChangedListener(object : TextWatcher {
            override fun afterTextChanged(s: Editable?) { query = s?.toString().orEmpty(); fill() }
            override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
            override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
        })
        body.addView(label(getString(R.string.apps_note), 12f, muted = true))
        body.addView(search)
        val chips = row()
        for ((mode, title) in listOf(AppFilter.ALL to R.string.filter_all, AppFilter.GAMES to R.string.filter_games, AppFilter.SHOWN to R.string.filter_shown)) {
            chips.addView(Button(this).apply {
                text = getString(title); isAllCaps = false; textSize = 12f; setTextColor(color(if (mode == filter) palette.onAccent else palette.text))
                background = shape(if (mode == filter) palette.accent else palette.surface, palette.border); setOnClickListener { filter = mode; render() }
            }, LinearLayout.LayoutParams(0, -2, 1f).apply { setMargins(dp(2), dp(6), dp(2), dp(6)) })
        }
        body.addView(chips); body.addView(card(list)); fill()
    }

    private fun tvs() {
        val pairing = runtime.pairing
        val address = runtime.address()
        shownAddress = address
        val request = runtime.prompt?.takeIf { it.valid() }
        approvalVisible = request != null
        request?.let { prompt ->
            body.addView(card(label(getString(R.string.pairing_request), 14f), label(prompt.code.uppercase(), 30f, bold = true).apply { gravity = Gravity.CENTER; setTextColor(color(palette.accent)) },
                row(button(getString(R.string.btn_decline)) { prompt.decide(false) }, button(getString(R.string.btn_approve), primary = true) { prompt.decide(true) })))
        }
        val remaining = pairing.remainingMs()
        val pairingStatus = label(getString(R.string.pairing_closed))
        if (remaining > 0) {
            pairingStatus.text = getString(R.string.pairing_open, mmss(remaining))
            pairingCountdown = pairingStatus
        }
        body.addView(card(
            pairingStatus,
            label(getString(R.string.address_label), 12f, muted = true),
            label(address ?: getString(R.string.no_address), 22f, bold = true),
            label(getString(R.string.pairing_find_phone), 13f, muted = true),
            if (remaining > 0) button(getString(R.string.btn_close_pairing)) { runtime.closePairing() }
            else button(getString(R.string.btn_pair_tv), primary = true) { runtime.openPairing() }
        ))
        runtime.pairingError?.let { error ->
            body.addView(label(getString(if (error == StartResult.PORT_BUSY) R.string.error_port_busy else R.string.error_storage)))
        }
        val list = runtime.registry.list()
        val tvCard = card(label(getString(R.string.tvs_title, list.size), 12f, muted = true))
        if (list.isEmpty()) tvCard.addView(label(getString(R.string.tvs_empty)))
        else tvCard.addView(label(getString(R.string.pairing_open_library), 13f, muted = true))
        for (tv in list) {
            tvCard.addView(label(tv.name, 16f, bold = true))
            tvCard.addView(label(getString(R.string.tv_last_seen, DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT).format(Date(tv.lastSeenMs))), 12f, muted = true))
            tvCard.addView(row(button(getString(R.string.btn_rename)) { rename(tv.deviceId, tv.name) }, button(getString(R.string.btn_revoke)) { revoke(tv.deviceId) }))
        }
        body.addView(tvCard)
        val themes = row()
        for ((id, name) in listOf("prism" to R.string.theme_prism, "emerald" to R.string.theme_emerald, "midnight" to R.string.theme_midnight, "classic" to R.string.theme_classic)) {
            themes.addView(Button(this).apply {
                text = getString(name); isAllCaps = false; textSize = 11f; setTextColor(color(if (id == palette.id) palette.onAccent else palette.text))
                background = shape(if (id == palette.id) palette.accent else palette.surface, palette.border); setOnClickListener { runtime.prefs.theme = id; render() }
            }, LinearLayout.LayoutParams(0, -2, 1f).apply { setMargins(dp(2), dp(6), dp(2), dp(6)) })
        }
        body.addView(card(label(getString(R.string.theme_title), 12f, muted = true), themes))
        body.addView(label(getString(R.string.version_label, "5.0.2"), 12f, muted = true))
    }

    private fun rename(deviceId: String, current: String) {
        val input = EditText(this).apply { setText(current); setSelection(current.length); inputType = InputType.TYPE_CLASS_TEXT }
        AlertDialog.Builder(this).setTitle(R.string.rename_title).setView(input)
            .setPositiveButton(R.string.btn_ok) { _, _ -> runtime.registry.rename(deviceId, input.text.toString()); render() }.setNegativeButton(R.string.btn_cancel, null).show()
    }

    private fun revoke(deviceId: String) {
        AlertDialog.Builder(this).setMessage(R.string.revoke_confirm)
            .setPositiveButton(R.string.btn_revoke) { _, _ -> runtime.registry.revoke(deviceId); render() }.setNegativeButton(R.string.btn_cancel, null).show()
    }

    companion object { const val EXTRA_ALLOW_CAPTURE = "vibelight.allow_capture" }
}
