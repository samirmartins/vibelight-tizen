package com.vibelight.host.core.ws

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketException
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

/**
 * A small RFC 6455 server for the TV's signaling: text messages only, fragmentation, ping/pong and close handled, clients
 * must mask, nothing is dropped silently. Plain TCP on purpose (the TV connects with ws://, as to the PC gateway).
 */
class WebSocketServer(
    private val port: Int,
    private val listener: Listener,
    private val maxConnections: Int = 16,
    private val maxMessageBytes: Int = 1_048_576,
    private val bindAddress: InetAddress? = null,
    /** A ping goes out this often; a connection that sent nothing (not even a pong) for [idleTimeoutMs] is dropped. */
    private val pingIntervalMs: Long = 15_000,
    private val idleTimeoutMs: Long = 45_000
) {
    interface Listener {
        fun onOpen(connection: Connection)
        fun onText(connection: Connection, text: String)
        /** Exactly once per opened connection. */
        fun onClose(connection: Connection)
    }

    class Connection internal constructor(private val socket: Socket, val id: Long) {
        private val closed = AtomicBoolean(false)
        private val writeLock = Any()
        @Volatile internal var lastReceiveMs: Long = System.nanoTime() / 1_000_000
        /** Whatever the listener wants to keep with the connection. */
        @Volatile var attachment: Any? = null
        val isOpen: Boolean get() = !closed.get() && !socket.isClosed

        val remoteAddress: String get() = socket.inetAddress?.hostAddress ?: ""

        /** Throws [IOException] when the connection is gone. */
        fun sendText(text: String) {
            val payload = text.toByteArray(Charsets.UTF_8)
            if (!isOpen) throw IOException("Connection closed")
            writeFrame(0x1, payload)
        }

        fun close(code: Int = 1000) {
            if (!closed.compareAndSet(false, true)) return
            try { synchronized(writeLock) { writeRaw(0x8, byteArrayOf((code shr 8).toByte(), code.toByte())) } } catch (_: Exception) { }
            try { socket.close() } catch (_: Exception) { }
        }

        internal fun markClosed() { closed.set(true); try { socket.close() } catch (_: Exception) { } }

        internal fun writePong(payload: ByteArray) = writeFrame(0xA, payload)

        internal fun writePing() = writeFrame(0x9, ByteArray(0))

        private fun writeFrame(opcode: Int, payload: ByteArray) {
            try { synchronized(writeLock) { writeRaw(opcode, payload) } } catch (error: IOException) { markClosed(); throw error }
        }

        private fun writeRaw(opcode: Int, payload: ByteArray) {
            val out = socket.getOutputStream()
            val header = ByteArrayOutputStream(10)
            header.write(0x80 or opcode)
            when {
                payload.size <= 125 -> header.write(payload.size)
                payload.size <= 65535 -> { header.write(126); header.write(payload.size shr 8); header.write(payload.size) }
                else -> { header.write(127); for (shift in 56 downTo 0 step 8) header.write((payload.size.toLong() shr shift).toInt() and 0xFF) }
            }
            out.write(header.toByteArray()); out.write(payload); out.flush()
        }
    }

    private val running = AtomicBoolean(false)
    private var server: ServerSocket? = null
    private var acceptThread: Thread? = null
    private var liveness: java.util.concurrent.ScheduledExecutorService? = null
    private val nextId = AtomicLong(1)
    private val connectionLock = Any()
    private val reserved = HashSet<Connection>()
    private val open = HashSet<Connection>()

    /** The port really bound (0 asks for a free one). Throws [IOException] when it cannot be bound, so the caller can say so. */
    @Synchronized fun start(): Int {
        check(running.compareAndSet(false, true)) { "Already started" }
        val socket = ServerSocket()
        try {
            socket.reuseAddress = true
            socket.bind(if (bindAddress == null) InetSocketAddress(port) else InetSocketAddress(bindAddress, port), 16)
        } catch (error: IOException) { running.set(false); try { socket.close() } catch (_: Exception) { }; throw error }
        synchronized(connectionLock) { server = socket }
        acceptThread = Thread({ acceptLoop(socket) }, "vibelight-ws-accept").also { it.isDaemon = true; it.start() }
        // A TV that vanishes (Wi-Fi lost, powered off) leaves no close frame: pings find it, so its stream does not hold the phone.
        liveness = java.util.concurrent.Executors.newSingleThreadScheduledExecutor { Thread(it, "vibelight-ws-liveness").also { t -> t.isDaemon = true } }.also {
            it.scheduleWithFixedDelay({ checkLiveness() }, pingIntervalMs, pingIntervalMs, java.util.concurrent.TimeUnit.MILLISECONDS)
        }
        return socket.localPort
    }

    private fun checkLiveness() {
        val now = System.nanoTime() / 1_000_000
        for (connection in snapshot()) {
            if (now - connection.lastReceiveMs > idleTimeoutMs) { connection.close(1001); continue }
            try { connection.writePing() } catch (_: IOException) { }
        }
    }

    @Synchronized fun stop() {
        if (!running.compareAndSet(true, false)) return
        liveness?.shutdownNow(); liveness = null
        val connections = synchronized(connectionLock) {
            try { server?.close() } catch (_: Exception) { }
            server = null
            reserved.toList().also { reserved.clear(); open.clear() }
        }
        // Closing the transport also interrupts a partial HTTP upgrade or a blocked frame write.
        connections.forEach { it.markClosed() }
        acceptThread?.join(1000)
    }

    fun connections(): List<Connection> = snapshot()

    private fun snapshot(): List<Connection> = synchronized(connectionLock) { open.toList() }

    private fun acceptLoop(socket: ServerSocket) {
        while (running.get()) {
            val client = try { socket.accept() } catch (_: SocketException) { break } catch (_: IOException) { continue }
            val connection = Connection(client, nextId.getAndIncrement())
            val accepted = synchronized(connectionLock) {
                running.get() && server === socket && reserved.size < maxConnections && reserved.add(connection)
            }
            if (!accepted) { connection.markClosed(); continue }
            try { Thread({ serve(socket, client, connection) }, "vibelight-ws-client").also { it.isDaemon = true; it.start() } }
            catch (_: Exception) {
                connection.markClosed()
                synchronized(connectionLock) { reserved.remove(connection) }
            }
        }
    }

    private fun serve(owner: ServerSocket, socket: Socket, connection: Connection) {
        var announced = false
        try {
            socket.tcpNoDelay = true; socket.keepAlive = true
            socket.soTimeout = HANDSHAKE_TIMEOUT_MS
            val input = socket.getInputStream().buffered()
            if (!handshake(input, socket)) return
            socket.soTimeout = 0 // A TV may sit in its menu; liveness is TCP keep-alive's and the endpoint's business.
            announced = synchronized(connectionLock) {
                running.get() && server === owner && connection.isOpen && open.add(connection)
            }
            if (!announced) return
            connection.lastReceiveMs = System.nanoTime() / 1_000_000
            listener.onOpen(connection)
            readFrames(input, connection)
        } catch (_: Exception) {
        } finally {
            connection.markClosed()
            synchronized(connectionLock) { reserved.remove(connection); open.remove(connection) }
            if (announced) { try { listener.onClose(connection) } catch (_: Exception) { } }
        }
    }

    private fun refuse(socket: Socket, status: String): Boolean {
        try { socket.getOutputStream().write("HTTP/1.1 $status\r\nConnection: close\r\nContent-Length: 0\r\n\r\n".toByteArray()); socket.getOutputStream().flush() } catch (_: Exception) { }
        return false
    }

    private fun handshake(input: InputStream, socket: Socket): Boolean {
        val head = StringBuilder()
        val deadline = System.nanoTime() / 1_000_000 + HANDSHAKE_TIMEOUT_MS
        while (!head.endsWith("\r\n\r\n")) {
            val remaining = deadline - System.nanoTime() / 1_000_000
            if (remaining <= 0) return false
            socket.soTimeout = remaining.toInt()
            val b = input.read()
            if (b < 0 || head.length > 8192) return false
            head.append(b.toChar())
        }
        val lines = head.toString().split("\r\n")
        val request = lines[0].split(" ")
        if (request.size != 3 || request[0] != "GET" || !request[2].startsWith("HTTP/1.1")) return refuse(socket, "400 Bad Request")
        val headers = HashMap<String, String>()
        for (line in lines.drop(1)) {
            val colon = line.indexOf(':'); if (colon <= 0) continue
            headers[line.substring(0, colon).trim().lowercase()] = line.substring(colon + 1).trim()
        }
        val key = headers["sec-websocket-key"]
        val upgrade = headers["upgrade"]?.equals("websocket", ignoreCase = true) == true
        val connectionUpgrade = headers["connection"]?.lowercase()?.split(",")?.any { it.trim() == "upgrade" } == true
        if (!upgrade || !connectionUpgrade || key == null || headers["sec-websocket-version"] != "13" ||
            try { Base64.getDecoder().decode(key).size != 16 } catch (_: IllegalArgumentException) { true }) return refuse(socket, "400 Bad Request")
        val accept = Base64.getEncoder().encodeToString(MessageDigest.getInstance("SHA-1").digest((key + GUID).toByteArray(Charsets.UTF_8)))
        socket.getOutputStream().write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: $accept\r\n\r\n".toByteArray())
        socket.getOutputStream().flush()
        return true
    }

    private fun readFully(input: InputStream, buffer: ByteArray): Boolean {
        var offset = 0
        while (offset < buffer.size) { val n = input.read(buffer, offset, buffer.size - offset); if (n < 0) return false; offset += n }
        return true
    }

    private fun readFrames(input: InputStream, connection: Connection) {
        var message: ByteArrayOutputStream? = null
        while (connection.isOpen) {
            val b0 = input.read(); if (b0 < 0) return
            connection.lastReceiveMs = System.nanoTime() / 1_000_000
            val b1 = input.read(); if (b1 < 0) return
            val fin = b0 and 0x80 != 0
            if (b0 and 0x70 != 0) return connection.close(1002)
            val opcode = b0 and 0x0F
            if (b1 and 0x80 == 0) return connection.close(1002) // Clients must mask.
            var length = (b1 and 0x7F).toLong()
            if (length == 126L) { val raw = ByteArray(2); if (!readFully(input, raw)) return; length = ((raw[0].toInt() and 0xFF) shl 8 or (raw[1].toInt() and 0xFF)).toLong() }
            else if (length == 127L) {
                val raw = ByteArray(8); if (!readFully(input, raw)) return
                length = 0; for (byte in raw) length = (length shl 8) or (byte.toLong() and 0xFF)
                if (length < 0) return connection.close(1009)
            }
            val control = opcode and 0x8 != 0
            if (control && (length > 125 || !fin)) return connection.close(1002)
            if (length > maxMessageBytes) return connection.close(1009)
            val mask = ByteArray(4); if (!readFully(input, mask)) return
            val payload = ByteArray(length.toInt()); if (!readFully(input, payload)) return
            for (i in payload.indices) payload[i] = (payload[i].toInt() xor mask[i % 4].toInt()).toByte()
            when (opcode) {
                0x8 -> return connection.close(1000)
                0x9 -> try { connection.writePong(payload) } catch (_: IOException) { return }
                0xA -> Unit
                0x1, 0x0 -> {
                    val current: ByteArrayOutputStream
                    if (opcode == 0x1) { if (message != null) return connection.close(1002); current = ByteArrayOutputStream(); message = current }
                    else current = message ?: return connection.close(1002)
                    if (current.size() + payload.size > maxMessageBytes) return connection.close(1009)
                    current.write(payload)
                    if (fin) {
                        val text = try {
                            Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT)
                                .decode(ByteBuffer.wrap(current.toByteArray())).toString()
                        } catch (_: CharacterCodingException) { return connection.close(1007) }
                        message = null
                        listener.onText(connection, text)
                    }
                }
                else -> return connection.close(1003) // Binary and unknown frames are not part of this protocol.
            }
        }
    }

    companion object {
        private const val GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
        private const val HANDSHAKE_TIMEOUT_MS = 10_000
    }
}
