package com.vibelight.host.storage

import android.content.Context

/** What the owner chose on this phone: the theme and which apps the TV lists. */
class Prefs(context: Context) {
    private val prefs = context.getSharedPreferences("vibelight", Context.MODE_PRIVATE)

    var theme: String
        get() = prefs.getString("theme", "prism") ?: "prism"
        set(value) { prefs.edit().putString("theme", value).apply() }

    /** The steps of the last attempt to start the host; kept on disk so it survives the app closing. */
    var startTrace: String
        get() = prefs.getString("startTrace", "") ?: ""
        set(value) { prefs.edit().putString("startTrace", value).commit() }

    /** The last lines of the last stream (what the media engine said), so a stream that fails can be diagnosed from the phone. */
    var streamLog: String
        get() = prefs.getString("streamLog", "") ?: ""
        set(value) { prefs.edit().putString("streamLog", value).apply() }

    /** Null until the owner has chosen; the catalog then shows games only. */
    var chosenApps: Set<String>?
        get() = if (prefs.contains("apps")) prefs.getStringSet("apps", emptySet())?.toSet() else null
        set(value) { prefs.edit().apply { if (value == null) remove("apps") else putStringSet("apps", value) }.apply() }
}
