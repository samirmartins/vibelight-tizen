package com.vibelight.host

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.ColorStateList
import android.graphics.Typeface
import android.graphics.drawable.Drawable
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
import android.view.Menu
import android.view.View
import android.view.ViewGroup
import androidx.recyclerview.widget.DiffUtil
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.ListAdapter
import androidx.recyclerview.widget.RecyclerView
import com.vibelight.host.core.AppRow
import android.widget.ImageView
import android.widget.CheckBox
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.google.android.material.bottomnavigation.BottomNavigationView
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.android.material.navigation.NavigationBarView
import com.vibelight.host.core.AppCatalogModel
import com.vibelight.host.core.AppFilter
import com.vibelight.host.core.PairingOutcome
import com.vibelight.host.core.PairingScreen
import com.vibelight.host.core.PairingStep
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
    private lateinit var ui: Ui
    private lateinit var header: LinearLayout
    private lateinit var body: LinearLayout
    private lateinit var scroll: ScrollView
    private lateinit var nav: BottomNavigationView
    private val icons = mutableMapOf<String, Drawable>()
    private var shownStep: PairingStep? = null
    private var tab = 0
    private var query = ""
    private var filter = AppFilter.ALL
    private var detailsOpen = false
    private var sharedCount: Int? = null
    private var countButton: android.widget.Button? = null
    private var pendingStart = false
    private val handler = Handler(Looper.getMainLooper())
    private val listener: () -> Unit = { runOnUiThread {
        // A TV asking to pair is shown at once, whichever screen is open.
        if (runtime.prompt?.valid() == true && tab != 2) showTab(2) else if (tab != 1) render()
    } }
    private var shownAddress: String? = null
    private var pairingCountdown: TextView? = null
    // Only what changes with time is redrawn: rebuilding the screen under the finger loses the tap.
    private val ticker = object : Runnable { override fun run() {
        if (tab == 2) {
            if (pairingStep() != shownStep || runtime.address() != shownAddress) render()
            else pairingCountdown?.text = getString(R.string.pair_wait_title, mmss(runtime.pairing.remainingMs()))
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
        buildFrame()
        render()
        if (intent?.getBooleanExtra(EXTRA_ALLOW_CAPTURE, false) == true) requestCapture()
    }

    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); if (intent.getBooleanExtra(EXTRA_ALLOW_CAPTURE, false)) requestCapture() }

    override fun onStart() {
        super.onStart()
        runtime.setScreenVisible(true)
        runtime.addListener(listener)
        render()
        handler.post(ticker)
        // Querying all launcher labels can be expensive on large phones.
        Thread {
            val installed = runtime.catalog.installed()
            runOnUiThread {
                if (!isDestroyed && !isFinishing) {
                    val chosen = runtime.prefs.chosenApps
                    sharedCount = installed.count { AppCatalogModel.isShown(it, chosen) }
                    countButton?.text = getString(R.string.shared_count, sharedCount)
                }
            }
        }.start()
    }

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

    private fun buildFrame() {
        header = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
        body = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        scroll = ScrollView(this).apply { addView(body) }
        nav = BottomNavigationView(this).apply {
            labelVisibilityMode = NavigationBarView.LABEL_VISIBILITY_LABELED
            listOf(R.string.tab_home to R.drawable.ic_tab_home, R.string.tab_apps to R.drawable.ic_tab_apps,
                R.string.tab_tvs to R.drawable.ic_tab_tvs).forEachIndexed { index, (title, icon) ->
                menu.add(Menu.NONE, index + 1, index, title).setIcon(icon)
            }
            selectedItemId = tab + 1
            setOnItemSelectedListener { item -> showTab(item.itemId - 1); true }
        }
        val root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; fitsSystemWindows = true }
        root.addView(header)
        root.addView(scroll, LinearLayout.LayoutParams(-1, 0, 1f))
        root.addView(nav, LinearLayout.LayoutParams(-1, -2))
        // While typing, the list needs the room more than the navigation does.
        // Asked of the window on each layout: the system keeps the keyboard's insets from reaching the views here.
        root.viewTreeObserver.addOnGlobalLayoutListener {
            val typing = ViewCompat.getRootWindowInsets(root)?.isVisible(WindowInsetsCompat.Type.ime()) == true
            val wanted = if (typing) View.GONE else View.VISIBLE
            if (nav.visibility != wanted) nav.visibility = wanted
        }
        setContentView(root)
    }

    private fun showTab(next: Int) {
        if (next == tab) return
        tab = next
        render()
        scroll.scrollTo(0, 0)
        if (nav.selectedItemId != tab + 1) nav.selectedItemId = tab + 1
    }

    private fun render() {
        ui = Ui(this, Palettes.byId(runtime.prefs.theme))
        val palette = ui.palette
        window.decorView.setBackgroundColor(ui.color(palette.background))
        window.statusBarColor = ui.color(palette.background)
        window.navigationBarColor = ui.color(palette.surface)
        val states = arrayOf(intArrayOf(android.R.attr.state_checked), intArrayOf())
        val tint = ColorStateList(states, intArrayOf(ui.color(palette.accent), ui.color(palette.muted)))
        nav.setBackgroundColor(ui.color(palette.surface)); nav.itemIconTintList = tint; nav.itemTextColor = tint

        header.removeAllViews()
        header.setPadding(ui.dp(16), ui.dp(12), ui.dp(16), ui.dp(4))
        header.addView(ImageView(this).apply { setImageResource(R.mipmap.ic_launcher); importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES },
            LinearLayout.LayoutParams(ui.dp(32), ui.dp(32)).apply { marginEnd = ui.dp(10) })
        header.addView(ui.heading(getString(R.string.app_name)))

        // Keep recycled rows in a bounded viewport, never inside the full-page ScrollView.
        val root = scroll.parent as LinearLayout
        if (tab == 1 && body.parent === scroll) {
            scroll.removeView(body)
            scroll.visibility = View.GONE
            root.addView(body, 2, LinearLayout.LayoutParams(-1, 0, 1f))
        } else if (tab != 1 && body.parent === root) {
            root.removeView(body)
            scroll.addView(body, android.widget.FrameLayout.LayoutParams(-1, -2))
            scroll.visibility = View.VISIBLE
        }
        body.removeAllViews()
        body.setPadding(ui.dp(16), ui.dp(8), ui.dp(16), ui.dp(16))
        body.addView(ui.screenTitle(getString(listOf(R.string.tab_home, R.string.tab_apps, R.string.tab_tvs)[tab])))
        pairingCountdown = null
        shownStep = null
        when (tab) { 0 -> home(); 1 -> apps(); else -> tvs() }
    }

    private fun mmss(ms: Long): String = "%d:%02d".format(ms / 60000, ms / 1000 % 60)

    private fun home() {
        val running = runtime.running
        val streaming = running && runtime.streaming()
        val badge = getString(if (streaming) R.string.status_streaming else if (running) R.string.status_running else R.string.status_stopped)
        val paired = runtime.registry.list().size
        val status = ui.card(
            ui.text((if (running) "● " else "○ ") + badge, 14f, bold = true).apply { setTextColor(ui.color(ui.palette.accent)) },
            ui.text(getString(if (streaming) R.string.host_streaming_detail else if (running) R.string.host_on_detail else R.string.host_off_detail), muted = true))
        runtime.address()?.let { status.addView(ui.text(getString(R.string.address_label) + ": " + it, muted = true)) }
        runtime.lastError?.let { error ->
            status.addView(ui.text(when (error) {
                StartResult.PORT_BUSY -> getString(R.string.error_port_busy)
                StartResult.REFUSED -> getString(R.string.error_refused, runtime.refusal)
                else -> getString(R.string.error_storage)
            }, bold = true))
        }
        if (running && paired == 0) {
            status.addView(ui.button(getString(R.string.pair_first), Ui.Style.PRIMARY) {
                showTab(2)
                if (pairingStep() == PairingStep.CLOSED) runtime.openPairing()
            })
        }
        status.addView(ui.button(getString(if (running) R.string.btn_stop else R.string.btn_start), if (running) Ui.Style.SECONDARY else Ui.Style.PRIMARY) {
            if (runtime.running) stopHost() else startHost()
        })
        if (streaming) status.addView(CheckBox(this).apply {
            text = getString(R.string.sender_timing)
            setTextColor(ui.color(ui.palette.text))
            isChecked = runtime.timingEnabled
            setOnCheckedChangeListener { _, checked -> runtime.timingEnabled = checked }
        })
        body.addView(status)

        val captureText = when (runtime.gate.state) {
            ProjectionGate.State.NEEDED -> if (running) R.string.capture_needed else R.string.capture_idle
            ProjectionGate.State.ARMED -> R.string.capture_ready
            ProjectionGate.State.IN_USE -> R.string.capture_in_use
        }
        val capture = ui.card(ui.heading(getString(R.string.capture_title)), ui.text(getString(captureText), muted = true))
        if (running && paired > 0 && runtime.gate.state == ProjectionGate.State.NEEDED)
            capture.addView(ui.button(getString(R.string.btn_allow_capture), Ui.Style.PRIMARY) { requestCapture() })
        if (!granted(Manifest.permission.RECORD_AUDIO)) {
            capture.addView(ui.text(getString(R.string.mic_hint), 12f, muted = true))
            capture.addView(ui.button(getString(R.string.btn_allow_mic)) { permissionLauncher.launch(Manifest.permission.RECORD_AUDIO) })
        }
        body.addView(capture)
        val count = ui.button(sharedCount?.let { getString(R.string.shared_count, it) } ?: getString(R.string.tab_apps)) { showTab(1) }
        countButton = count
        body.addView(ui.buttons(ui.button(getString(R.string.paired_count, paired)) { showTab(2) }, count))
        body.addView(ui.text(getString(R.string.unlocked_hint), 12f, muted = true))
        body.addView(ui.text(getString(R.string.controller_notice), 12f, muted = true))
        body.addView(ui.button(getString(if (detailsOpen) R.string.hide_details else R.string.technical_details)) {
            detailsOpen = !detailsOpen
            render()
        })
        if (detailsOpen) {
            val trace = runtime.prefs.startTrace
            if (!running && trace.isNotEmpty()) body.addView(ui.card(ui.text(getString(R.string.last_attempt), 12f, muted = true), ui.text(trace)))
            val streamLog = runtime.prefs.streamLog
            if (streamLog.isNotEmpty()) body.addView(ui.card(ui.text(getString(R.string.last_stream), 12f, muted = true), ui.text(streamLog, 12f)))
        }
    }

    private fun appIcon(packageName: String): Drawable = icons.getOrPut(packageName) {
        try { packageManager.getApplicationIcon(packageName) } catch (_: PackageManager.NameNotFoundException) { packageManager.defaultActivityIcon }
    }

    private class AppHolder(val box: CheckBox) : RecyclerView.ViewHolder(box)

    private fun apps() {
        val installed = runtime.catalog.installed()
        val search = EditText(this).apply {
            hint = getString(R.string.apps_search_hint); setText(query); inputType = InputType.TYPE_CLASS_TEXT; textSize = 15f
            setTextColor(ui.color(ui.palette.text)); setHintTextColor(ui.color(ui.palette.muted))
            background = ui.shape(ui.palette.surface, ui.palette.border, 12); minHeight = ui.dp(48); setPadding(ui.dp(14), ui.dp(8), ui.dp(14), ui.dp(8))
        }
        val empty = ui.text(getString(R.string.apps_none), muted = true)
        val list = RecyclerView(this).apply {
            layoutManager = LinearLayoutManager(this@MainActivity)
            itemAnimator = null
            background = ui.shape(ui.palette.surface, ui.palette.border)
        }
        lateinit var adapter: ListAdapter<AppRow, AppHolder>
        fun fill() {
            val rows = AppCatalogModel.forPhone(installed, runtime.prefs.chosenApps, query, filter)
            empty.visibility = if (rows.isEmpty()) View.VISIBLE else View.GONE
            adapter.submitList(rows)
        }
        adapter = object : ListAdapter<AppRow, AppHolder>(object : DiffUtil.ItemCallback<AppRow>() {
            override fun areItemsTheSame(old: AppRow, new: AppRow) = old.app.packageName == new.app.packageName
            override fun areContentsTheSame(old: AppRow, new: AppRow) = old == new
        }) {
            override fun onCreateViewHolder(parent: ViewGroup, type: Int) = AppHolder(CheckBox(parent.context))
            override fun onBindViewHolder(holder: AppHolder, position: Int) {
                val entry = getItem(position)
                val pkg = entry.app.packageName
                bindRow(holder.box, pkg, entry.app.label, entry.shownOnTv) {
                    val chosen = AppCatalogModel.toggled(installed, runtime.prefs.chosenApps, pkg)
                    runtime.prefs.chosenApps = chosen
                    sharedCount = installed.count { it.packageName in chosen }
                    fill()
                }
            }
        }
        list.adapter = adapter
        search.addTextChangedListener(object : TextWatcher {
            override fun afterTextChanged(s: Editable?) { query = s?.toString().orEmpty(); fill() }
            override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
            override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
        })
        body.addView(ui.text(getString(R.string.apps_note), muted = true))
        body.addView(search, LinearLayout.LayoutParams(-1, -2).apply { topMargin = ui.dp(6) })
        val filters = listOf(AppFilter.ALL to R.string.filter_all, AppFilter.GAMES to R.string.filter_games, AppFilter.SHOWN to R.string.filter_shown)
        lateinit var chips: List<android.widget.Button>
        fun selectFilter(mode: AppFilter) {
            filter = mode
            chips.forEachIndexed { index, button ->
                val selected = filters[index].first == mode
                button.isSelected = selected
                button.setTypeface(Typeface.DEFAULT, if (selected) Typeface.BOLD else Typeface.NORMAL)
                button.setTextColor(ui.color(if (selected) ui.palette.accent else ui.palette.text))
                button.background = ui.shape(ui.palette.surface, if (selected) ui.palette.accent else ui.palette.border)
            }
            fill()
        }
        chips = filters.map { (mode, title) -> ui.button(getString(title)) { selectFilter(mode) } }
        body.addView(ui.buttons(*chips.toTypedArray()), LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = ui.dp(14) })
        body.addView(empty)
        body.addView(list, LinearLayout.LayoutParams(-1, 0, 1f))
        selectFilter(filter)
    }

    /** Unbind the previous app before assigning the recycled checkbox state. */
    private fun bindRow(box: CheckBox, packageName: String, name: String, checked: Boolean, onToggle: () -> Unit) = with(box) {
        setOnCheckedChangeListener(null)
        text = name; setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f); setTextColor(ui.color(ui.palette.text))
        minHeight = ui.dp(56); gravity = Gravity.CENTER_VERTICAL; compoundDrawablePadding = ui.dp(12)
        setPadding(ui.dp(14), 0, ui.dp(14), 0)
        val mark = obtainStyledAttributes(intArrayOf(android.R.attr.listChoiceIndicatorMultiple)).let { attrs ->
            attrs.getDrawable(0)!!.mutate().also { attrs.recycle() }
        }
        mark.setTintList(ColorStateList(arrayOf(intArrayOf(android.R.attr.state_checked), intArrayOf()),
            intArrayOf(ui.color(ui.palette.accent), ui.color(ui.palette.muted))))
        mark.setBounds(0, 0, ui.dp(28), ui.dp(28))
        val icon = appIcon(packageName).constantState?.newDrawable() ?: appIcon(packageName)
        icon.setBounds(0, 0, ui.dp(34), ui.dp(34))
        buttonDrawable = null
        setCompoundDrawablesRelative(icon, null, mark, null)
        isChecked = checked
        setOnCheckedChangeListener { _, _ -> onToggle() }
    }

    private fun pairingStep(): PairingStep =
        if (runtime.prompt?.valid() == true) PairingStep.COMPARE
        else if (runtime.pairingOutcome == PairingOutcome.AUTHORIZED) PairingStep.AUTHORIZED
        else runtime.pairing.blockedStep() ?: PairingScreen.step(false, runtime.pairing.isOpen(), runtime.pairingOutcome)

    private fun tvs() {
        val address = runtime.address()
        shownAddress = address
        body.addView(pairingCard(address))

        val list = runtime.registry.list()
        val tvCard = ui.card(ui.heading(getString(R.string.tvs_title)))
        if (list.isEmpty()) tvCard.addView(ui.text(getString(R.string.tvs_empty), muted = true))
        else tvCard.addView(ui.text(getString(R.string.tvs_count, list.size), 12f, muted = true))
        for (tv in list) {
            tvCard.addView(ui.text(tv.name, 15f, bold = true).apply { setPadding(0, ui.dp(10), 0, 0) })
            tvCard.addView(ui.text(getString(R.string.tv_last_seen, DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT).format(Date(tv.lastSeenMs))), 12f, muted = true))
            tvCard.addView(ui.buttons(ui.button(getString(R.string.btn_rename)) { rename(tv.deviceId, tv.name) },
                ui.button(getString(R.string.btn_revoke)) { revoke(tv.deviceId) }))
        }
        body.addView(tvCard)

        val themes = listOf("prism" to R.string.theme_prism, "emerald" to R.string.theme_emerald,
            "midnight" to R.string.theme_midnight, "classic" to R.string.theme_classic)
        val chosen = themes.indexOfFirst { it.first == ui.palette.id }
        body.addView(ui.card(ui.heading(getString(R.string.appearance)),
            ui.button(getString(R.string.theme_choose, getString(themes[chosen].second)) + "  ▾") {
                MaterialAlertDialogBuilder(this).setTitle(R.string.appearance)
                    .setSingleChoiceItems(themes.map { getString(it.second) }.toTypedArray(), chosen) { dialog, which ->
                        runtime.prefs.theme = themes[which].first; dialog.dismiss(); render()
                    }.setNegativeButton(R.string.btn_cancel, null).show().tinted()
            }))
        body.addView(ui.text(getString(R.string.version_label, "5.0.2"), 12f, muted = true))
    }

    /** The guided pairing: one card that says where things stand and offers the next action. */
    private fun pairingCard(address: String?): View {
        val step = pairingStep()
        shownStep = step
        val card = ui.card()
        card.accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        fun title(value: String) = ui.heading(value).also { card.addView(it) }
        fun detail(value: String) = card.addView(ui.text(value, muted = true))
        fun addressLines() {
            card.addView(ui.text(getString(R.string.address_label), 12f, muted = true).apply { setPadding(0, ui.dp(10), 0, 0) })
            card.addView(ui.text(address ?: getString(R.string.no_address), 22f, bold = true))
        }
        fun action(label: Int, style: Ui.Style = Ui.Style.PRIMARY, onClick: () -> Unit) = card.addView(ui.button(getString(label), style, onClick))
        when (step) {
            PairingStep.FULL -> {
                title(getString(R.string.pair_full))
            }
            PairingStep.EXHAUSTED -> {
                title(getString(R.string.pair_exhausted))
                action(R.string.btn_try_again) { runtime.closePairing(); runtime.openPairing() }
            }
            PairingStep.CLOSED -> {
                title(getString(R.string.pair_title)); detail(getString(R.string.pair_detail)); addressLines()
                action(R.string.btn_pair_tv) { runtime.openPairing() }
            }
            PairingStep.WAITING -> {
                pairingCountdown = title(getString(R.string.pair_wait_title, mmss(runtime.pairing.remainingMs())))
                detail(if (address == null) getString(R.string.pair_wait_no_address) else getString(R.string.pair_wait_detail, address))
                addressLines()
                runtime.fingerprint?.let { fingerprint ->
                    card.addView(ui.text(getString(R.string.pair_identity), 12f, muted = true).apply { setPadding(0, ui.dp(10), 0, 0) })
                    // Sixteen groups of four, four per line, as the TV writes them.
                    card.addView(ui.text(fingerprint.chunked(4).chunked(4).joinToString("\n") { it.joinToString(" ") }, 16f).apply {
                        typeface = Typeface.MONOSPACE
                    })
                }
                action(R.string.btn_cancel, Ui.Style.SECONDARY) { runtime.closePairing() }
            }
            PairingStep.COMPARE -> {
                title(getString(R.string.pair_compare_title)); detail(getString(R.string.pair_compare_detail))
                val prompt = runtime.prompt
                card.addView(ui.text(prompt?.code.orEmpty().uppercase(), 34f, bold = true).apply {
                    gravity = Gravity.CENTER; typeface = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD)
                    setTextColor(ui.color(ui.palette.accent)); setPadding(0, ui.dp(10), 0, ui.dp(6))
                }, LinearLayout.LayoutParams(-1, -2))
                card.addView(ui.buttons(ui.button(getString(R.string.btn_decline)) { prompt?.decide(false); render() },
                    ui.button(getString(R.string.btn_approve), Ui.Style.PRIMARY) { prompt?.decide(true); render() }))
            }
            PairingStep.AUTHORIZED -> {
                title(getString(R.string.pair_done_title)); detail(getString(R.string.pair_done_detail))
                action(R.string.btn_pair_another, Ui.Style.SECONDARY) { runtime.openPairing() }
            }
            PairingStep.DECLINED -> {
                title(getString(R.string.pair_declined_title)); detail(getString(R.string.pair_declined_detail))
                action(R.string.btn_try_again) { runtime.openPairing() }
            }
            PairingStep.FAILED -> {
                title(getString(R.string.pair_failed_title)); detail(getString(R.string.pair_failed_detail))
                action(R.string.btn_try_again) { runtime.openPairing() }
            }
        }
        runtime.pairingError?.let { error ->
            card.addView(ui.text(getString(if (error == StartResult.PORT_BUSY) R.string.error_port_busy else R.string.error_storage), bold = true))
        }
        return card
    }

    private fun AlertDialog.tinted() {
        listOf(AlertDialog.BUTTON_POSITIVE, AlertDialog.BUTTON_NEGATIVE).forEach { getButton(it)?.setTextColor(ui.color(ui.palette.accent)) }
    }

    private fun rename(deviceId: String, current: String) {
        val input = EditText(this).apply { setText(current); setSelection(current.length); inputType = InputType.TYPE_CLASS_TEXT }
        MaterialAlertDialogBuilder(this).setTitle(R.string.rename_title).setView(input)
            .setPositiveButton(R.string.btn_ok) { _, _ -> runtime.registry.rename(deviceId, input.text.toString()); render() }.setNegativeButton(R.string.btn_cancel, null).show().tinted()
    }

    private fun revoke(deviceId: String) {
        MaterialAlertDialogBuilder(this).setMessage(R.string.revoke_confirm)
            .setPositiveButton(R.string.btn_revoke) { _, _ -> runtime.registry.revoke(deviceId); render() }.setNegativeButton(R.string.btn_cancel, null).show().tinted()
    }

    companion object { const val EXTRA_ALLOW_CAPTURE = "vibelight.allow_capture" }
}
