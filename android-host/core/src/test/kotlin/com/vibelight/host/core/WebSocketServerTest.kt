package com.vibelight.host.core

import com.vibelight.host.core.ws.WebSocketServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.ServerSocket
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class WebSocketServerTest {
    private val received = CopyOnWriteArrayList<String>()
    private val opened = CountDownLatch(1)
    private val closed = CountDownLatch(1)
    private val closeCount = java.util.concurrent.atomic.AtomicInteger()
    @Volatile private var last: WebSocketServer.Connection? = null
    private var server: WebSocketServer? = null

    private fun start(maxMessage: Int = 1_048_576, maxConnections: Int = 16, echo: Boolean = true, pingMs: Long = 15_000, idleMs: Long = 45_000): Int {
        val s = WebSocketServer(0, object : WebSocketServer.Listener {
            override fun onOpen(connection: WebSocketServer.Connection) { last = connection; opened.countDown() }
            override fun onText(connection: WebSocketServer.Connection, text: String) { received.add(text); if (echo) connection.sendText(text) }
            override fun onClose(connection: WebSocketServer.Connection) { closeCount.incrementAndGet(); closed.countDown() }
        }, maxConnections, maxMessage, pingIntervalMs = pingMs, idleTimeoutMs = idleMs)
        server = s
        return s.start()
    }

    @After fun stop() { server?.stop() }

    @Test fun completesTheHandshakeAndEchoesText() {
        TestClient(start()).use { c ->
            c.handshake()
            assertTrue(c.handshakeStatus, c.handshakeStatus.contains("101"))
            c.send("héllo ✓"); assertEquals("héllo ✓", c.receive()!!.text)
        }
    }

    @Test fun refusesRequestsThatAreNotWebSocketUpgrades() {
        val port = start()
        TestClient(port).use { it.handshake(upgrade = false); assertTrue(it.handshakeStatus, it.handshakeStatus.contains("400")) }
        TestClient(port).use { it.handshake(version = "8"); assertTrue(it.handshakeStatus, it.handshakeStatus.contains("400")) }
        TestClient(port).use { it.handshake(key = "short"); assertTrue(it.handshakeStatus, it.handshakeStatus.contains("400")) }
        assertEquals("nothing was announced to the listener", 1, opened.count.toInt())
    }

    @Test fun sendsMessagesLargerThan64KiBWhichTheOldHostDroppedSilently() {
        val port = start(echo = false)
        TestClient(port).use { c ->
            c.handshake(); assertTrue(opened.await(2, TimeUnit.SECONDS))
            val big = "x".repeat(70_000)
            last!!.sendText(big)
            assertEquals(big, c.receive()!!.text)
            val bigger = "y".repeat(200_000); last!!.sendText(bigger)
            assertEquals(bigger, c.receive()!!.text)
        }
    }

    @Test fun reassemblesFragmentedMessages() {
        TestClient(start(echo = false)).use { c ->
            c.handshake()
            c.sendFrame(0x1, "hel".toByteArray(), fin = false); c.sendFrame(0x0, "lo ".toByteArray(), fin = false); c.sendFrame(0x0, "wörld".toByteArray(), fin = true)
            c.send("after")
            val end = System.currentTimeMillis() + 2000
            while (received.size < 2 && System.currentTimeMillis() < end) Thread.sleep(20)
            assertEquals(listOf("hello wörld", "after"), received.toList())
        }
    }

    @Test fun answersPingWithPongAndKeepsTheConnection() {
        TestClient(start()).use { c ->
            c.handshake(); c.sendFrame(0x9, "beat".toByteArray())
            val pong = c.receive()!!; assertEquals(0xA, pong.opcode); assertEquals("beat", pong.text)
            c.send("still here"); assertEquals("still here", c.receive()!!.text)
        }
    }

    @Test fun anIdleConnectionIsNotDroppedByATimeout() {
        TestClient(start()).use { c ->
            c.handshake(); Thread.sleep(1500)
            c.send("late"); assertEquals("a TV waiting in its menu keeps its socket", "late", c.receive()!!.text)
        }
    }

    @Test fun closesOnProtocolViolations() {
        val port = start()
        TestClient(port).use { c -> c.handshake(); c.sendFrame(0x1, "x".toByteArray(), mask = false); assertTrue("unmasked frame", c.closedWithin(2000)) }
        TestClient(port).use { c -> c.handshake(); c.sendFrame(0x2, byteArrayOf(1)); assertTrue("binary frame", c.closedWithin(2000)) }
        TestClient(port).use { c -> c.handshake(); c.sendFrame(0x1, byteArrayOf(0xC3.toByte())); assertTrue("invalid UTF-8", c.closedWithin(2000)) }
        TestClient(port).use { c -> c.handshake(); c.sendFrame(0x0, "x".toByteArray()); assertTrue("continuation without a start", c.closedWithin(2000)) }
    }

    @Test fun closesMessagesOverTheLimit() {
        TestClient(start(maxMessage = 100)).use { c -> c.handshake(); c.send("z".repeat(101)); assertTrue(c.closedWithin(2000)); assertTrue(received.isEmpty()) }
    }

    @Test fun announcesEachClosedConnectionOnce() {
        val port = start()
        TestClient(port).use { c -> c.handshake(); assertTrue(opened.await(2, TimeUnit.SECONDS)); c.sendFrame(0x8, byteArrayOf(3, 232.toByte())) }
        assertTrue(closed.await(2, TimeUnit.SECONDS)); Thread.sleep(200); assertEquals(1, closeCount.get())
    }

    @Test fun limitsTheNumberOfConnections() {
        val port = start(maxConnections = 2)
        val a = TestClient(port).handshake(); val b = TestClient(port).handshake()
        Thread.sleep(200)
        TestClient(port).use { c -> c.handshake(); assertFalse("the third is refused", c.handshakeStatus.contains("101")) }
        a.close(); b.close()
    }

    @Test fun reservesCapacityBeforeTheUpgradeAndClosesPendingSocketsOnStop() {
        val port = start(maxConnections = 1)
        TestClient(port).use { pending ->
            pending.socket.getOutputStream().write("GET ".toByteArray())
            pending.socket.getOutputStream().flush()
            TestClient(port).use { next ->
                try { next.handshake() } catch (_: java.io.IOException) { }
                assertFalse("an unfinished handshake consumes a connection slot", next.handshakeStatus.contains("101"))
            }
            server!!.stop()
            assertTrue("stopping closes even an unfinished handshake", pending.closedWithin(1000))
            assertEquals(1, opened.count.toInt())
            assertEquals(0, closeCount.get())
        }
        val restartedPort = server!!.start()
        TestClient(restartedPort).use { c -> c.handshake(); assertTrue(c.handshakeStatus.contains("101")) }
    }

    @Test fun theHandshakeHasAnAbsoluteDeadlineEvenWithActivity() {
        val port = start()
        TestClient(port).use { pending ->
            val sender = Thread {
                try {
                    repeat(16) {
                        pending.socket.getOutputStream().write('G'.code)
                        pending.socket.getOutputStream().flush()
                        Thread.sleep(1000)
                    }
                } catch (_: Exception) { }
            }.also { it.isDaemon = true; it.start() }
            try {
                assertTrue("a slow sender cannot extend the ten-second handshake deadline", pending.closedWithin(12_000))
                assertEquals(1, opened.count.toInt())
            } finally { sender.interrupt() }
        }
    }

    @Test fun reportsABusyPortInsteadOfHidingIt() {
        ServerSocket(0).use { busy ->
            val second = WebSocketServer(busy.localPort, object : WebSocketServer.Listener {
                override fun onOpen(connection: WebSocketServer.Connection) {}
                override fun onText(connection: WebSocketServer.Connection, text: String) {}
                override fun onClose(connection: WebSocketServer.Connection) {}
            })
            try { second.start(); throw AssertionError("bound a busy port") } catch (_: java.io.IOException) { }
        }
    }

    @Test fun aTvThatAnswersPingsStaysConnected() {
        TestClient(start(pingMs = 150, idleMs = 600)).use { c ->
            c.handshake(); val end = System.currentTimeMillis() + 1800; var pings = 0
            while (System.currentTimeMillis() < end) { val f = c.receive(300); if (f?.opcode == 0x9) { pings++; c.sendFrame(0xA, f.payload) } }
            assertTrue("pings were sent ($pings)", pings >= 3)
            c.send("still connected"); assertEquals("still connected", c.receive()!!.text)
        }
    }

    @Test fun aTvThatVanishesIsDroppedSoItsStreamDoesNotHoldThePhone() {
        TestClient(start(pingMs = 150, idleMs = 500)).use { c ->
            c.handshake(); assertTrue(opened.await(2, TimeUnit.SECONDS))
            // Never answers: the Wi-Fi is gone as far as the phone can tell.
            assertTrue(closed.await(4, TimeUnit.SECONDS)); assertEquals(1, closeCount.get())
        }
    }
}
