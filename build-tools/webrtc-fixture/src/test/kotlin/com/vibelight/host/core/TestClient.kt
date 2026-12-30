package com.vibelight.host.core

import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.Socket
import java.net.SocketTimeoutException
import java.security.SecureRandom
import java.util.Base64

/** A bare WebSocket client for the tests: it can also do what a correct client never does. */
class TestClient(port: Int) : AutoCloseable {
    val socket = Socket("127.0.0.1", port).also { it.soTimeout = 3000 }
    private val input: InputStream = socket.getInputStream().buffered()
    var handshakeStatus = ""

    fun handshake(extra: String = "", key: String = Base64.getEncoder().encodeToString(ByteArray(16).also { SecureRandom().nextBytes(it) }), version: String = "13", upgrade: Boolean = true): TestClient {
        val request = "GET / HTTP/1.1\r\nHost: x\r\n" + (if (upgrade) "Upgrade: websocket\r\nConnection: Upgrade\r\n" else "") +
            "Sec-WebSocket-Key: $key\r\nSec-WebSocket-Version: $version\r\n$extra\r\n"
        socket.getOutputStream().write(request.toByteArray()); socket.getOutputStream().flush()
        val head = StringBuilder()
        while (!head.endsWith("\r\n\r\n")) { val b = input.read(); if (b < 0) break; head.append(b.toChar()) }
        handshakeStatus = head.lineSequence().firstOrNull() ?: ""
        return this
    }

    data class Frame(val fin: Boolean, val opcode: Int, val payload: ByteArray) { val text get() = String(payload, Charsets.UTF_8) }

    fun sendFrame(opcode: Int, payload: ByteArray, fin: Boolean = true, mask: Boolean = true) {
        val out = ByteArrayOutputStream()
        out.write((if (fin) 0x80 else 0) or opcode)
        val flag = if (mask) 0x80 else 0
        when {
            payload.size <= 125 -> out.write(flag or payload.size)
            payload.size <= 65535 -> { out.write(flag or 126); out.write(payload.size shr 8); out.write(payload.size) }
            else -> { out.write(flag or 127); for (shift in 56 downTo 0 step 8) out.write((payload.size.toLong() shr shift).toInt() and 0xFF) }
        }
        if (mask) {
            val key = byteArrayOf(1, 2, 3, 4); out.write(key)
            out.write(ByteArray(payload.size) { (payload[it].toInt() xor key[it % 4].toInt()).toByte() })
        } else out.write(payload)
        socket.getOutputStream().write(out.toByteArray()); socket.getOutputStream().flush()
    }

    fun send(text: String) = sendFrame(0x1, text.toByteArray(Charsets.UTF_8))

    fun send(json: JSONObject) = send(json.toString())

    /** The next frame, or null when the connection ended or nothing came in time. */
    fun receive(timeoutMs: Int = 3000): Frame? {
        socket.soTimeout = timeoutMs
        try {
            val b0 = input.read(); if (b0 < 0) return null
            val b1 = input.read(); if (b1 < 0) return null
            var length = (b1 and 0x7F).toLong()
            if (length == 126L) length = ((input.read() shl 8) or input.read()).toLong()
            else if (length == 127L) { length = 0; repeat(8) { length = (length shl 8) or input.read().toLong() } }
            val payload = ByteArray(length.toInt()); var offset = 0
            while (offset < payload.size) { val n = input.read(payload, offset, payload.size - offset); if (n < 0) return null; offset += n }
            return Frame(b0 and 0x80 != 0, b0 and 0x0F, payload)
        } catch (_: SocketTimeoutException) { return null } catch (_: java.io.IOException) { return null }
    }

    /** The next text message as JSON, skipping control frames. */
    fun receiveJson(timeoutMs: Int = 3000): JSONObject? {
        while (true) {
            val frame = receive(timeoutMs) ?: return null
            if (frame.opcode == 0x1) return JSONObject(frame.text)
            if (frame.opcode == 0x8) return null
        }
    }

    /** True when the server ended the connection (a close frame or end of stream) within the time. */
    fun closedWithin(timeoutMs: Int): Boolean {
        val end = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < end) {
            val frame = receive(300)
            if (frame == null) { if (socket.isClosed || isEof()) return true; continue }
            if (frame.opcode == 0x8) return true
        }
        return false
    }

    private fun isEof(): Boolean = try { socket.soTimeout = 50; input.mark(1); val b = input.read(); if (b >= 0) input.reset(); b < 0 } catch (_: SocketTimeoutException) { false } catch (_: Exception) { true }

    override fun close() { try { socket.close() } catch (_: Exception) { } }
}
