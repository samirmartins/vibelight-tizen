package com.vibelight.host.storage

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import com.vibelight.host.core.SecureStore
import com.vibelight.host.core.StoreException
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Identity and trusted TVs, encrypted with a key that never leaves the Android Keystore. */
class KeystoreStore(private val folder: File) : SecureStore {
    init { folder.mkdirs() }

    private fun key(): SecretKey {
        val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (keyStore.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build())
        return generator.generateKey()
    }

    override fun read(name: String): ByteArray? {
        val file = File(folder, name)
        if (!file.exists()) return null
        try {
            val bytes = file.readBytes()
            if (bytes.size <= IV_BYTES) throw StoreException("Private storage is damaged")
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes, 0, IV_BYTES))
            return cipher.doFinal(bytes, IV_BYTES, bytes.size - IV_BYTES)
        } catch (error: StoreException) { throw error } catch (error: Exception) { throw StoreException("Private storage is unavailable", error) }
    }

    override fun write(name: String, data: ByteArray) {
        try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, key())
            val temporary = File(folder, "$name.tmp")
            temporary.writeBytes(cipher.iv + cipher.doFinal(data))
            if (!temporary.renameTo(File(folder, name))) throw StoreException("Private storage is unavailable")
        } catch (error: StoreException) { throw error } catch (error: Exception) { throw StoreException("Private storage is unavailable", error) }
    }

    private companion object {
        const val ALIAS = "vibelight-host-v1"
        const val IV_BYTES = 12
    }
}
