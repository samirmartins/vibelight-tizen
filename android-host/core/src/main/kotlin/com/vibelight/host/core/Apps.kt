package com.vibelight.host.core

/** An app that can be launched on the phone, as the system lists it. */
data class InstalledApp(val packageName: String, val label: String, val isGame: Boolean)

enum class AppFilter { ALL, GAMES, SHOWN }

/** One row of the Apps screen: the app and whether the TV lists it. */
data class AppRow(val app: InstalledApp, val shownOnTv: Boolean)

/**
 * Which apps the TV lists. The Android screen always comes first (id "1"); the other ids are package names, which stay the
 * same between listing and launching (a list position would not). Until the owner chooses, games are shown and nothing else.
 */
object AppCatalogModel {
    const val SCREEN_ID = "1"

    fun isShown(app: InstalledApp, chosen: Set<String>?): Boolean = if (chosen == null) app.isGame else app.packageName in chosen

    fun forTv(screenTitle: String, installed: List<InstalledApp>, chosen: Set<String>?, running: String? = null): List<AppEntry> {
        val shown = installed.filter { it.packageName != SCREEN_ID && isShown(it, chosen) }.sortedBy { it.label.lowercase() }
        return listOf(AppEntry(SCREEN_ID, screenTitle, artworkAvailable = true, running = running == SCREEN_ID)) +
            shown.map { AppEntry(it.packageName, it.label, artworkAvailable = true, running = running == it.packageName) }
    }

    fun forPhone(installed: List<InstalledApp>, chosen: Set<String>?, query: String = "", filter: AppFilter = AppFilter.ALL): List<AppRow> {
        val needle = query.trim().lowercase()
        return installed.asSequence().map { AppRow(it, isShown(it, chosen)) }
            .filter { when (filter) { AppFilter.ALL -> true; AppFilter.GAMES -> it.app.isGame; AppFilter.SHOWN -> it.shownOnTv } }
            .filter { needle.isEmpty() || it.app.label.lowercase().contains(needle) }
            .sortedBy { it.app.label.lowercase() }.toList()
    }

    /** The choice after the owner flips one app; starts from the games shown by default, so one tap changes only that app. */
    fun toggled(installed: List<InstalledApp>, chosen: Set<String>?, packageName: String): Set<String> {
        val current = chosen ?: installed.filter { it.isGame }.map { it.packageName }.toSet()
        return if (packageName in current) current - packageName else current + packageName
    }
}

/** The four palettes of the gateway window, the same colors (a test compares them with ThemePalette.cpp). */
data class Palette(val id: String, val background: String, val surface: String, val border: String, val text: String, val muted: String, val accent: String, val accentAlt: String, val onAccent: String)

object Palettes {
    val all = listOf(
        Palette("prism", "#0b0d12", "#141822", "#263044", "#f1f5f9", "#94a3b8", "#38bdf8", "#fb923c", "#081018"),
        Palette("emerald", "#091311", "#10211d", "#1f3d36", "#ecfdf5", "#94b8ad", "#10b981", "#34d399", "#051a14"),
        Palette("midnight", "#080b14", "#111626", "#232c45", "#eef2ff", "#9aa5c4", "#818cf8", "#38bdf8", "#0b0f1c"),
        Palette("classic", "#282c38", "#333846", "#454c5e", "#f8fafc", "#cbd5e1", "#38bdf8", "#60a5fa", "#0f172a")
    )

    fun byId(id: String?): Palette = all.firstOrNull { it.id == id } ?: all.first()
}
