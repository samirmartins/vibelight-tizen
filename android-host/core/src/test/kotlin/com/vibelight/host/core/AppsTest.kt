package com.vibelight.host.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class AppsTest {
    private val apps = listOf(
        InstalledApp("com.b.notes", "Notes", false), InstalledApp("com.a.hollow", "Hollow Knight", true),
        InstalledApp("com.c.racer", "Asphalt", true), InstalledApp("com.d.mail", "Mail", false)
    )

    @Test fun theAndroidScreenIsAlwaysFirstAndGamesAreShownByDefault() {
        val tv = AppCatalogModel.forTv("Android Screen", apps, null)
        assertEquals(listOf("1", "com.c.racer", "com.a.hollow"), tv.map { it.id })
        assertEquals("Android Screen", tv[0].title); assertTrue(tv.all { it.artworkAvailable })
    }

    @Test fun anAppTheOwnerChoseIsShownAndOnlyThat() {
        val tv = AppCatalogModel.forTv("Screen", apps, setOf("com.d.mail"))
        assertEquals(listOf("1", "com.d.mail"), tv.map { it.id })
    }

    @Test fun idsAreStableBetweenListingAndLaunching() {
        val first = AppCatalogModel.forTv("S", apps, null).map { it.id }
        val reordered = AppCatalogModel.forTv("S", apps.reversed(), null).map { it.id }
        assertEquals(first, reordered)
    }

    @Test fun anAppCannotImpersonateTheScreenItem() {
        val tv = AppCatalogModel.forTv("S", listOf(InstalledApp("1", "Fake", true)), null)
        assertEquals(listOf("1"), tv.map { it.id }); assertEquals("S", tv[0].title)
    }

    @Test fun markTheRunningApp() {
        assertTrue(AppCatalogModel.forTv("S", apps, null, running = "com.a.hollow").single { it.id == "com.a.hollow" }.running)
        assertFalse(AppCatalogModel.forTv("S", apps, null, running = null).any { it.running })
    }

    @Test fun thePhoneListFiltersByNameAndByKind() {
        assertEquals(listOf("Asphalt", "Hollow Knight"), AppCatalogModel.forPhone(apps, null, filter = AppFilter.GAMES).map { it.app.label })
        assertEquals(listOf("Hollow Knight"), AppCatalogModel.forPhone(apps, null, query = " holl ").map { it.app.label })
        assertEquals(listOf("Mail"), AppCatalogModel.forPhone(apps, setOf("com.d.mail"), filter = AppFilter.SHOWN).map { it.app.label })
        assertEquals(4, AppCatalogModel.forPhone(apps, null).size)
        assertTrue(AppCatalogModel.forPhone(apps, null).single { it.app.label == "Mail" }.shownOnTv.not())
    }

    @Test fun flippingOneAppKeepsTheDefaultsForTheRest() {
        val afterShowing = AppCatalogModel.toggled(apps, null, "com.d.mail")
        assertEquals(setOf("com.a.hollow", "com.c.racer", "com.d.mail"), afterShowing)
        assertEquals(setOf("com.c.racer"), AppCatalogModel.toggled(apps, null, "com.a.hollow"))
        assertEquals(afterShowing - "com.d.mail", AppCatalogModel.toggled(apps, afterShowing, "com.d.mail"))
    }

    @Test fun thePalettesAreThoseOfTheGatewayWindow() {
        val source = File(System.getProperty("vibelight.repoRoot"), "webrtc-gateway/src/gateway/ThemePalette.cpp").readText()
        val declared = Regex("""constexpr ThemePalette k\w+\{\s*((?:"[^"]+",?\s*)+)\}""").findAll(source).map { match -> Regex("\"([^\"]+)\"").findAll(match.groupValues[1]).map { it.groupValues[1] }.toList() }.toList()
        assertEquals(4, declared.size)
        for (values in declared) {
            val p = Palettes.byId(values[0])
            assertEquals(values, listOf(p.id, p.background, p.surface, p.border, p.text, p.muted, p.accent, p.accentAlt, p.onAccent))
        }
        assertEquals(listOf("prism", "emerald", "midnight", "classic"), Palettes.all.map { it.id })
        assertEquals("prism", Palettes.byId("nope").id)
    }
}
