package com.vibelight.host.core

import java.io.File
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap

/** Monotonic milliseconds; the tests move it by hand. */
fun interface Clock { fun nowMs(): Long }

object MonotonicClock : Clock {
    override fun nowMs(): Long = System.nanoTime() / 1_000_000
}

object Hex {
    private const val DIGITS = "0123456789abcdef"

    fun encode(bytes: ByteArray): String {
        val out = StringBuilder(bytes.size * 2)
        for (b in bytes) { out.append(DIGITS[(b.toInt() shr 4) and 15]); out.append(DIGITS[b.toInt() and 15]) }
        return out.toString()
    }

    /** Exactly [length] lowercase hexadecimal characters, as the TV and the gateway require. */
    fun isHex(value: String?, length: Int): Boolean =
        value != null && value.length == length && value.all { it in '0'..'9' || it in 'a'..'f' }

    fun random(random: SecureRandom, byteCount: Int): String = encode(ByteArray(byteCount).also { random.nextBytes(it) })

    fun sha256Hex(bytes: ByteArray): String = encode(MessageDigest.getInstance("SHA-256").digest(bytes))

    fun sha256Hex(text: String): String = sha256Hex(text.toByteArray(Charsets.UTF_8))

    fun sameText(a: String, b: String): Boolean = MessageDigest.isEqual(a.toByteArray(Charsets.UTF_8), b.toByteArray(Charsets.UTF_8))
}

class StoreException(message: String, cause: Throwable? = null) : RuntimeException(message, cause)

/** Where identity and trusted TVs live. The app backs it with the Android Keystore; tests use memory or a folder. */
interface SecureStore {
    /** Null when nothing was saved yet; [StoreException] when what was saved cannot be read. */
    fun read(name: String): ByteArray?
    fun write(name: String, data: ByteArray)
}

class MemoryStore : SecureStore {
    private val files = ConcurrentHashMap<String, ByteArray>()
    override fun read(name: String): ByteArray? = files[name]?.copyOf()
    override fun write(name: String, data: ByteArray) { files[name] = data.copyOf() }
}

/** Plain files with an atomic replace and owner-only permissions (the JVM tests; the app wraps this with encryption). */
class FileStore(private val folder: File) : SecureStore {
    init { folder.mkdirs(); folder.setReadable(false, false); folder.setReadable(true, true); folder.setWritable(true, true); folder.setExecutable(true, true) }

    override fun read(name: String): ByteArray? {
        val file = File(folder, name)
        if (!file.exists()) return null
        return try { file.readBytes() } catch (error: Exception) { throw StoreException("Private storage is unavailable", error) }
    }

    override fun write(name: String, data: ByteArray) {
        try {
            val temporary = File(folder, "$name.tmp")
            temporary.writeBytes(data)
            temporary.setReadable(false, false); temporary.setReadable(true, true)
            if (!temporary.renameTo(File(folder, name))) throw StoreException("Private storage is unavailable")
        } catch (error: StoreException) { throw error } catch (error: Exception) { throw StoreException("Private storage is unavailable", error) }
    }
}

/** The identity a TV pins: 64 hexadecimal characters that stay the same across restarts. */
class HostIdentity private constructor(val fingerprint: String) {
    companion object {
        private const val FILE = "identity.v1"

        fun loadOrCreate(store: SecureStore, random: SecureRandom = SecureRandom()): HostIdentity {
            val saved = store.read(FILE)
            if (saved != null) {
                if (saved.size != 32) throw StoreException("The saved host identity is invalid")
                return HostIdentity(Hex.sha256Hex(saved))
            }
            val secret = ByteArray(32).also { random.nextBytes(it) }
            store.write(FILE, secret)
            return HostIdentity(Hex.sha256Hex(secret))
        }
    }
}
