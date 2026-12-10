package com.vibelight.host.signaling

import android.util.Base64
import java.io.BufferedInputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketTimeoutException
import java.security.MessageDigest
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicBoolean

class SignalingWebSocketServer(
    private val port: Int = 8000,
    private val protocol: GatewaySignalingProtocol,
    private val onRemoteAnswer: (String) -> Unit = {},
    private val onRemoteCandidate: (String) -> Unit = {},
    private val onDisconnect: () -> Unit = {}
) {
    private val running = AtomicBoolean(false)
    private var thread: Thread? = null
    private var serverSocket: ServerSocket? = null
    private val activeOutputs = CopyOnWriteArrayList<OutputStream>()

    fun start() {
        if (!running.compareAndSet(false, true)) return
        thread = Thread({
            try {
                val ss = ServerSocket(port).apply { soTimeout = 500 }
                serverSocket = ss
                while (running.get()) {
                    try {
                        val client = ss.accept()
                        Thread({ handleClient(client) }, "vibelight-ws-client").start()
                    } catch (_: SocketTimeoutException) {
                    }
                }
            } catch (_: Exception) {
            } finally {
                serverSocket?.close()
                serverSocket = null
            }
        }, "vibelight-ws-signaling").apply { start() }
    }

    fun stop() {
        running.set(false)
        serverSocket?.close()
        activeOutputs.clear()
        thread?.join(1000)
        thread = null
    }

    fun broadcast(json: String) {
        for (out in activeOutputs) {
            try {
                synchronized(out) { sendTextFrame(out, json) }
            } catch (_: Exception) {
                activeOutputs.remove(out)
            }
        }
    }

    private fun handleClient(socket: Socket) {
        socket.use { sock ->
            sock.soTimeout = 30_000
            val input = BufferedInputStream(sock.getInputStream())
            val out = sock.getOutputStream()
            val key = readHandshakeKey(input) ?: return
            val accept = computeWebSocketAccept(key)
            val response = "HTTP/1.1 101 Switching Protocols\r\n" +
                "Upgrade: websocket\r\n" +
                "Connection: Upgrade\r\n" +
                "Sec-WebSocket-Accept: $accept\r\n\r\n"
            out.write(response.toByteArray(Charsets.UTF_8))
            out.flush()

            activeOutputs.add(out)
            try {
                synchronized(out) {
                    sendTextFrame(out, protocol.buildStatusJson(authenticated = false, state = "idle"))
                }
                while (running.get() && !sock.isClosed) {
                    val frame = readFrame(input) ?: break
                    when (frame.opcode) {
                        0x8 -> break // Close
                        0x9 -> synchronized(out) { sendControlFrame(out, 0xA, frame.payload) } // Ping -> Pong
                        0x1 -> {
                            val text = String(frame.payload, Charsets.UTF_8)
                            val reply = protocol.handleMessage(text)
                            synchronized(out) { sendTextFrame(out, reply.json) }
                            reply.remoteAnswerSdp?.let { onRemoteAnswer(it) }
                            reply.remoteCandidate?.let { onRemoteCandidate(it) }
                            if (reply.disconnected) onDisconnect()
                        }
                    }
                }
            } catch (_: Exception) {
            } finally {
                activeOutputs.remove(out)
            }
        }
    }

    private fun readHandshakeKey(input: InputStream): String? {
        val sb = StringBuilder()
        var key: String? = null
        while (true) {
            val b = input.read()
            if (b < 0) return null
            sb.append(b.toChar())
            if (sb.endsWith("\r\n\r\n")) break
            if (sb.length > 8192) return null
        }
        for (line in sb.toString().split("\r\n")) {
            if (line.startsWith("Sec-WebSocket-Key:", ignoreCase = true)) {
                key = line.substringAfter(":").trim()
            }
        }
        return key
    }

    private data class WsFrame(val opcode: Int, val payload: ByteArray)

    private fun readFrame(input: InputStream): WsFrame? {
        val b0 = input.read()
        if (b0 < 0) return null
        val b1 = input.read()
        if (b1 < 0) return null
        val opcode = b0 and 0x0F
        val masked = (b1 and 0x80) != 0
        var length = (b1 and 0x7F).toLong()
        if (length == 126L) {
            val hi = input.read()
            val lo = input.read()
            if (hi < 0 || lo < 0) return null
            length = ((hi shl 8) or lo).toLong()
        } else if (length == 127L) {
            length = 0
            for (i in 0 until 8) {
                val v = input.read()
                if (v < 0) return null
                length = (length shl 8) or (v and 0xFF).toLong()
            }
        }
        if (length > 1_048_576L) return null
        val mask = if (masked) ByteArray(4) else null
        if (mask != null && !readFully(input, mask)) return null
        val payload = ByteArray(length.toInt())
        if (!readFully(input, payload)) return null
        if (mask != null) {
            for (i in payload.indices) {
                payload[i] = (payload[i].toInt() xor mask[i % 4].toInt()).toByte()
            }
        }
        return WsFrame(opcode, payload)
    }

    private fun readFully(input: InputStream, buf: ByteArray): Boolean {
        var offset = 0
        while (offset < buf.size) {
            val n = input.read(buf, offset, buf.size - offset)
            if (n < 0) return false
            offset += n
        }
        return true
    }

    private fun computeWebSocketAccept(key: String): String {
        val sha1 = MessageDigest.getInstance("SHA-1")
            .digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").toByteArray(Charsets.UTF_8))
        return Base64.encodeToString(sha1, Base64.NO_WRAP)
    }

    private fun sendTextFrame(out: OutputStream, text: String) {
        val payload = text.toByteArray(Charsets.UTF_8)
        out.write(0x81)
        when {
            payload.size <= 125 -> out.write(payload.size)
            payload.size <= 65535 -> {
                out.write(126)
                out.write((payload.size shr 8) and 0xFF)
                out.write(payload.size and 0xFF)
            }
            else -> return
        }
        out.write(payload)
        out.flush()
    }

    private fun sendControlFrame(out: OutputStream, opcode: Int, payload: ByteArray) {
        val size = minOf(payload.size, 125)
        out.write(0x80 or (opcode and 0x0F))
        out.write(size)
        if (size > 0) out.write(payload, 0, size)
        out.flush()
    }
}
