package com.vibelight.host.apps

data class HostAppItem(
    val id: Int,
    val packageName: String,
    val title: String,
    val isGame: Boolean = false,
    val selected: Boolean = true
)

enum class AppFilterMode { ALL, GAMES, SELECTED }

object AppCatalogFilter {
    const val ANDROID_SCREEN_ID = 1

    fun buildCatalog(
        screenTitle: String,
        installedApps: List<HostAppItem>,
        query: String = "",
        mode: AppFilterMode = AppFilterMode.ALL
    ): List<HostAppItem> {
        val screenItem = HostAppItem(
            id = ANDROID_SCREEN_ID,
            packageName = "__android_screen__",
            title = screenTitle,
            isGame = false,
            selected = true
        )
        val normalizedQuery = query.trim().lowercase()
        val filtered = installedApps
            .filter { it.id != ANDROID_SCREEN_ID }
            .filter { item ->
                when (mode) {
                    AppFilterMode.ALL -> true
                    AppFilterMode.GAMES -> item.isGame
                    AppFilterMode.SELECTED -> item.selected
                }
            }
            .filter { item ->
                normalizedQuery.isEmpty() || item.title.lowercase().contains(normalizedQuery)
            }
            .sortedBy { it.title.lowercase() }
        return listOf(screenItem) + filtered
    }
}
