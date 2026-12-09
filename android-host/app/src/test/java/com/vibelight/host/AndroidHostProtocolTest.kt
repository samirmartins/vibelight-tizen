package com.vibelight.host

import com.vibelight.host.apps.AppCatalogFilter
import com.vibelight.host.apps.AppFilterMode
import com.vibelight.host.apps.HostAppItem
import com.vibelight.host.discovery.LanDiscoveryProtocol
import com.vibelight.host.ui.AndroidTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidHostProtocolTest {
    @Test
    fun discoveryProtocolMatchesGatewayV1() {
        assertEquals("abc-123", LanDiscoveryProtocol.parseQueryNonce("VBL-RTC-QUERY/1 abc-123"))
        assertNull(LanDiscoveryProtocol.parseQueryNonce("VBL-RTC-QUERY/1 bad!nonce"))
        val reply = LanDiscoveryProtocol.buildHostReply("abc-123", "Pixel 9", 8000)
        assertTrue(reply.startsWith("VBL-RTC-HOST/1 "))
        assertTrue(reply.contains("deviceKind=android"))
        assertTrue(reply.contains("port=8000"))
    }

    @Test
    fun catalogAlwaysKeepsAndroidScreenFirstAndFiltersApps() {
        val apps = listOf(
            HostAppItem(2, "com.example.retro", "RetroArch", isGame = true, selected = true),
            HostAppItem(3, "com.example.notes", "Notes", isGame = false, selected = false)
        )
        val games = AppCatalogFilter.buildCatalog("Tela do Android", apps, mode = AppFilterMode.GAMES)
        assertEquals(2, games.size)
        assertEquals(AppCatalogFilter.ANDROID_SCREEN_ID, games[0].id)
        assertEquals("Tela do Android", games[0].title)
        assertEquals("RetroArch", games[1].title)

        val searched = AppCatalogFilter.buildCatalog("Tela do Android", apps, query = "note")
        assertEquals(2, searched.size)
        assertEquals("Notes", searched[1].title)
    }

    @Test
    fun themeRegistryCoversAllFourVibeLightPalettes() {
        assertEquals("prism", AndroidTheme.byId(null).id)
        assertEquals("emerald", AndroidTheme.byId("emerald").id)
        assertEquals("midnight", AndroidTheme.byId("midnight").id)
        assertEquals("classic", AndroidTheme.byId("classic").id)
        assertEquals("prism", AndroidTheme.byId("unknown").id)
    }
}
