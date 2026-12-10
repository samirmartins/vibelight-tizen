package com.vibelight.host

import com.vibelight.host.apps.AppCatalogFilter
import com.vibelight.host.apps.AppFilterMode
import com.vibelight.host.apps.HostAppItem
import com.vibelight.host.discovery.LanDiscoveryProtocol
import com.vibelight.host.media.SdpTuning
import com.vibelight.host.pairing.TrustStore
import com.vibelight.host.signaling.GatewaySignalingProtocol
import com.vibelight.host.ui.AndroidTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidHostProtocolTest {
    @Test
    fun discoveryParsesValidQueryAndRejectsInvalidNonce() {
        val nonce = LanDiscoveryProtocol.parseQueryNonce("VBL-RTC-QUERY/1\nabc123def456\n")
        assertEquals("abc123def456", nonce)
        assertNull(LanDiscoveryProtocol.parseQueryNonce("VBL-RTC-QUERY/1\nshort\n"))
        val resp = LanDiscoveryProtocol.buildHostReply("abc123def456", "Pixel 8", 8000)
        assertTrue(resp.startsWith("VBL-RTC-HOST/1\nabc123def456\n8000\nPixel 8"))
    }

    @Test
    fun appCatalogAlwaysKeepsAndroidScreenFirstAndFilters() {
        val apps = listOf(
            HostAppItem(2, "com.game.a", "Hollow Knight", isGame = true, selected = true),
            HostAppItem(3, "com.app.b", "Notes", isGame = false, selected = false)
        )
        val gamesOnly = AppCatalogFilter.buildCatalog("Tela do Android", apps, mode = AppFilterMode.GAMES)
        assertEquals(1, gamesOnly.first().id)
        assertEquals("Tela do Android", gamesOnly.first().title)
        assertEquals(2, gamesOnly.size)
    }

    @Test
    fun allFourVibeLightThemesExistWithPrismDefault() {
        assertEquals("prism", AndroidTheme.byId("unknown").id)
        assertEquals(4, AndroidTheme.ALL.size)
    }

    @Test
    fun trustStoreHandlesPairingApprovalRenameAndRevocation() {
        val store = TrustStore("abcd1234")
        val pending = store.beginPairing("tv-1", "Living Room TV")
        assertTrue(pending.code.matches(Regex("[0-9a-f]{4}-[0-9a-f]{4}")))
        val tv = store.approvePairing("tv-1")
        assertNotNull(tv)
        assertNotNull(store.authenticate(tv!!.token))
        assertTrue(store.renameTv("tv-1", "Bedroom TV"))
        assertEquals("Bedroom TV", store.listTrusted().first().name)
        assertTrue(store.revokeTv("tv-1"))
        assertNull(store.authenticate(tv.token))
    }

    @Test
    fun signalingProtocolSupportsFullGatewayV1Handshake() {
        val store = TrustStore("deadbeef")
        val proto = GatewaySignalingProtocol(
            hostNameProvider = { "Galaxy S24" },
            trustStore = store,
            catalogProvider = { listOf(HostAppItem(1, "", "Tela do Android", false, true)) },
            offerProvider = { "v=0\r\nm=video 9 RTP/SAVPF 96\r\n" }
        )
        val probe = proto.handleMessage("{\"type\":\"probe\"}")
        assertTrue(probe.json.contains("\"deviceKind\":\"android\""))
        val pair = proto.handleMessage("{\"type\":\"pair-tv\",\"tvId\":\"tv-9\",\"tvName\":\"QLED\"}")
        assertTrue(pair.json.contains("\"type\":\"pairing-pending\""))
        val tv = store.approvePairing("tv-9")!!
        val auth = proto.handleMessage("{\"type\":\"authenticate\",\"token\":\"${tv.token}\"}")
        assertTrue(auth.json.contains("\"authenticated\":true"))
        val apps = proto.handleMessage("{\"type\":\"list-apps\"}")
        assertTrue(apps.json.contains("Tela do Android"))
        val start = proto.handleMessage("{\"type\":\"start-session\",\"appId\":1}")
        assertEquals(1, start.startedAppId)
        assertTrue(start.json.contains("\"type\":\"offer\""))
        val disc = proto.handleMessage("{\"type\":\"disconnect-stream\"}")
        assertTrue(disc.disconnected)
    }

    @Test
    fun sdpTuningRemovesGoogRembAndEnforcesOpusPtime10() {
        val raw = "v=0\r\nm=video 9 RTP/SAVPF 96\r\na=rtcp-fb:96 goog-remb\r\nm=audio 9 RTP/SAVPF 111\r\na=rtpmap:111 opus/48000/2\r\n"
        val tuned = SdpTuning.tuneForSamsungTv(raw)
        assertFalse(tuned.contains("goog-remb"))
        assertTrue(tuned.contains("a=ptime:10"))
    }
}
