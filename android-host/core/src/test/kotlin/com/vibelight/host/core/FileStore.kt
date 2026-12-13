package com.vibelight.host.core

import java.io.File

/** Plain files with an atomic replace and owner-only permissions (for the tests of what survives a restart). */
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
