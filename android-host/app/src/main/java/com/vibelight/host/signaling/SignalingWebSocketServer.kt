package com.vibelight.host.signaling

import android.util.Base64
import com.vibelight.host.apps.AppCatalogFilter
import com.vibelight.host.apps.HostAppItem
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStream
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketTimeoutException
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean

class SignalingWebSocketServer(
    private val port: Int = 8000,
    private val hostNameProvider: () -> String,
    private val catalogProvider: () -> List<HostAppItem>
) {
    private val running = AtomicBoolean(false)
    private var thread: Thread? = null
    private var serverSocket: ServerSocket? = null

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
        thread?.join(1000)
        thread = null
    }

    private fun handleClient(socket: Socket) {
        socket.use { sock ->
            sock.soTimeout = 5000
            val reader = BufferedReader(InputStreamReader(sock.getInputStream(), Charsets.UTF_8))
            var key: String? = null
            while (true) {
                val line = reader.readLine() ?: return
                if (line.isEmpty()) break
                if (line.startsWith("Sec-WebSocket-Key:", ignoreCase = true)) {
                    key = line.substringAfter(":").trim()
                }
            }
            if (key == null) return
            val accept = computeWebSocketAccept(key)
            val out = sock.getOutputStream()
            val response = "HTTP/1.1 101 Switching Protocols\r\n" +
                "Upgrade: websocket\r\n" +
                "Connection: Upgrade\r\n" +
                "Sec-WebSocket-Accept: $accept\r\n\r\n"
            out.write(response.toByteArray(Charsets.UTF_8))
            out.flush()

            val apps = catalogProvider()
            val appsJson = apps.joinToString(",") { "{\"id\":${it.id},\"title\":\"${it.title.replace("\"", "'")}\"}" }
            val statusJson = "{\"version\":1,\"type\":\"gateway-status\",\"deviceKind\":\"android\",\"hostname\":\"${hostNameProvider().replace("\"", "'")}\",\"apps\":[$appsJson]}"
            sendTextFrame(out, statusJson)
        }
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
}
