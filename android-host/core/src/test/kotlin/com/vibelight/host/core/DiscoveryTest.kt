package com.vibelight.host.core

import com.vibelight.host.core.discovery.LanDiscoveryProtocol
import com.vibelight.host.core.discovery.LanDiscoveryServer
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.SocketTimeoutException

class DiscoveryTest {
    private val nonce = "0123456789abcdef0123456789abcdef"

    @Test fun theQueryIsExactlyWhatSharedDiscoveryHppBuilds() {
        val query = LanDiscoveryProtocol.query(nonce)
        assertEquals(256, query.size)
        assertEquals("VBL-RTC-QUERY/1\n$nonce\n", String(query, 0, 16 + 32 + 1))
        assertEquals(nonce, LanDiscoveryProtocol.parseQuery(query, query.size))
    }

    @Test fun refusesQueriesThatAreNotExactlyTheFormat() {
        val ok = LanDiscoveryProtocol.query(nonce)
        assertNull("short", LanDiscoveryProtocol.parseQuery(ok, 100))
        assertNull("nonce too short (the old host accepted 8 characters)", LanDiscoveryProtocol.parseQuery(("VBL-RTC-QUERY/1\nabc12345\n").toByteArray().copyOf(256), 256))
        assertNull("nonce not hexadecimal", LanDiscoveryProtocol.parseQuery(("VBL-RTC-QUERY/1\n" + "g".repeat(32) + "\n").toByteArray().copyOf(256), 256))
        assertNull("upper case", LanDiscoveryProtocol.parseQuery(("VBL-RTC-QUERY/1\n" + "A".repeat(32) + "\n").toByteArray().copyOf(256), 256))
        assertNull("the old space-separated form", LanDiscoveryProtocol.parseQuery(("VBL-RTC-QUERY/1 $nonce").toByteArray().copyOf(256), 256))
        val trailing = ok.copyOf(); trailing[200] = 1
        assertNull("data after the padding", LanDiscoveryProtocol.parseQuery(trailing, 256))
    }

    @Test fun theReplyMatchesTheTvsReadReply() {
        assertArrayEquals("VBL-RTC-HOST/1\n$nonce\n8000\nPixel 8".toByteArray(), LanDiscoveryProtocol.reply(nonce, "Pixel 8"))
        assertArrayEquals("VBL-RTC-HOST/1\n$nonce\n8123\nPixel 8".toByteArray(), LanDiscoveryProtocol.reply(nonce, "Pixel 8", 8123))
        assertNull(LanDiscoveryProtocol.reply(nonce, "")); assertNull(LanDiscoveryProtocol.reply(nonce, "bad\nname"))
        assertNull(LanDiscoveryProtocol.reply(nonce, "x".repeat(97))); assertNull(LanDiscoveryProtocol.reply("short", "ok")); assertNull(LanDiscoveryProtocol.reply(nonce, "ok", 0))
    }

    @Test fun theServerAnswersAQueryAndIgnoresTheRest() {
        val server = LanDiscoveryServer(hostName = { "Galaxy S24" }, port = 0)
        val port = server.start()
        try {
            DatagramSocket().use { client ->
                client.soTimeout = 1500
                val query = LanDiscoveryProtocol.query(nonce)
                client.send(DatagramPacket("garbage".toByteArray(), 7, InetAddress.getLoopbackAddress(), port))
                client.send(DatagramPacket(query, query.size, InetAddress.getLoopbackAddress(), port))
                val buffer = ByteArray(512); val packet = DatagramPacket(buffer, buffer.size)
                client.receive(packet)
                assertEquals("VBL-RTC-HOST/1\n$nonce\n8000\nGalaxy S24", String(packet.data, 0, packet.length))
                client.soTimeout = 400
                try { client.receive(DatagramPacket(buffer, buffer.size)); throw AssertionError("garbage was answered") } catch (_: SocketTimeoutException) { }
            }
        } finally { server.stop() }
    }
}
