package com.vibelight.host.discovery

import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.SocketTimeoutException
import java.util.concurrent.atomic.AtomicBoolean

class LanDiscoveryServer(
    private val hostNameProvider: () -> String,
    private val signalingPortProvider: () -> Int = { LanDiscoveryProtocol.DEFAULT_SIGNALING_PORT }
) {
    private val running = AtomicBoolean(false)
    private var thread: Thread? = null
    private var socket: DatagramSocket? = null

    fun start() {
        if (!running.compareAndSet(false, true)) return
        thread = Thread({
            try {
                val sock = DatagramSocket(LanDiscoveryProtocol.DEFAULT_DISCOVERY_PORT).apply {
                    reuseAddress = true
                    soTimeout = 500
                }
                socket = sock
                val buf = ByteArray(512)
                while (running.get()) {
                    try {
                        val packet = DatagramPacket(buf, buf.size)
                        sock.receive(packet)
                        val text = String(packet.data, 0, packet.length, Charsets.UTF_8)
                        val nonce = LanDiscoveryProtocol.parseQueryNonce(text) ?: continue
                        val reply = LanDiscoveryProtocol.buildHostReply(
                            nonce = nonce,
                            hostName = hostNameProvider(),
                            signalingPort = signalingPortProvider()
                        ).toByteArray(Charsets.UTF_8)
                        sock.send(DatagramPacket(reply, reply.size, packet.address, packet.port))
                    } catch (_: SocketTimeoutException) {
                        // Poll running flag cleanly
                    }
                }
            } catch (_: Exception) {
            } finally {
                socket?.close()
                socket = null
            }
        }, "vibelight-lan-discovery").apply { start() }
    }

    fun stop() {
        running.set(false)
        socket?.close()
        thread?.join(1000)
        thread = null
    }
}
