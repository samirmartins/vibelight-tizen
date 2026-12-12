package com.vibelight.host.core.discovery

import com.vibelight.host.core.Hex
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetSocketAddress
import java.net.SocketTimeoutException
import java.util.concurrent.atomic.AtomicBoolean

/** The answer to a TV's "who is out there?" (shared/discovery.hpp on the PC): a hint, never a proof of identity. */
object LanDiscoveryProtocol {
    const val DISCOVERY_PORT = 8001
    const val SIGNALING_PORT = 8000
    const val QUERY_BYTES = 256
    const val MAX_NAME = 96
    private const val QUERY_PREFIX = "VBL-RTC-QUERY/1\n"
    private const val HOST_PREFIX = "VBL-RTC-HOST/1\n"

    /** The nonce of a well-formed query (exactly 256 bytes, padded with zeros), or null. */
    fun parseQuery(packet: ByteArray, length: Int): String? {
        if (length != QUERY_BYTES) return null
        val text = String(packet, 0, length, Charsets.ISO_8859_1)
        if (!text.startsWith(QUERY_PREFIX) || text.length < QUERY_PREFIX.length + 33 || text[QUERY_PREFIX.length + 32] != '\n') return null
        if (text.substring(QUERY_PREFIX.length + 33).any { it != '\u0000' }) return null
        val nonce = text.substring(QUERY_PREFIX.length, QUERY_PREFIX.length + 32)
        return if (Hex.isHex(nonce, 32)) nonce else null
    }

    fun query(nonce: String): ByteArray {
        require(Hex.isHex(nonce, 32))
        return (QUERY_PREFIX + nonce + "\n").toByteArray(Charsets.ISO_8859_1).copyOf(QUERY_BYTES)
    }

    private fun validName(name: String) = name.isNotEmpty() && name.toByteArray(Charsets.UTF_8).size <= MAX_NAME && name.none { it.code < 32 || it.code == 127 }

    /** Null when the name cannot be shown (a control character, too long): the TV then simply does not list this phone. */
    fun reply(nonce: String, name: String, signalingPort: Int = SIGNALING_PORT): ByteArray? {
        if (!Hex.isHex(nonce, 32) || !validName(name) || signalingPort !in 1..65535) return null
        return "$HOST_PREFIX$nonce\n$signalingPort\n$name".toByteArray(Charsets.UTF_8)
    }
}

class LanDiscoveryServer(
    private val hostName: () -> String,
    private val signalingPort: () -> Int = { LanDiscoveryProtocol.SIGNALING_PORT },
    private val port: Int = LanDiscoveryProtocol.DISCOVERY_PORT,
    private val open: () -> Boolean = { true }
) {
    private val running = AtomicBoolean(false)
    private var socket: DatagramSocket? = null
    private var thread: Thread? = null

    /** Returns the UDP port bound. Throws when it cannot be bound, so a busy port is reported instead of hidden. */
    fun start(): Int {
        check(running.compareAndSet(false, true)) { "Already started" }
        val bound = DatagramSocket(null)
        try { bound.reuseAddress = true; bound.soTimeout = 300; bound.bind(InetSocketAddress(port)) }
        catch (error: Exception) { running.set(false); bound.close(); throw error }
        socket = bound
        thread = Thread({
            val buffer = ByteArray(512)
            while (running.get()) {
                try {
                    val packet = DatagramPacket(buffer, buffer.size)
                    bound.receive(packet)
                    if (!open()) continue
                    val nonce = LanDiscoveryProtocol.parseQuery(packet.data, packet.length) ?: continue
                    val reply = LanDiscoveryProtocol.reply(nonce, hostName(), signalingPort()) ?: continue
                    bound.send(DatagramPacket(reply, reply.size, packet.address, packet.port))
                } catch (_: SocketTimeoutException) {
                } catch (_: Exception) { if (!running.get()) break }
            }
        }, "vibelight-discovery").also { it.isDaemon = true; it.start() }
        return bound.localPort
    }

    fun stop() {
        if (!running.compareAndSet(true, false)) return
        socket?.close(); thread?.join(1000); socket = null; thread = null
    }
}
