package com.vibelight.host.ui

data class AndroidThemePalette(
    val id: String,
    val backgroundHex: String,
    val surfaceHex: String,
    val accentHex: String
)

object AndroidTheme {
    val ALL = listOf(
        AndroidThemePalette("prism", "#0B0D12", "#141822", "#38BDF8"),
        AndroidThemePalette("emerald", "#091311", "#10211D", "#10B981"),
        AndroidThemePalette("midnight", "#080B14", "#111626", "#818CF8"),
        AndroidThemePalette("classic", "#282C38", "#333846", "#38BDF8")
    )

    fun byId(id: String?): AndroidThemePalette =
        ALL.firstOrNull { it.id == id } ?: ALL.first()
}
