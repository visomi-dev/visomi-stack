package dev.visomi.stack

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import java.io.File
import java.io.IOException
import java.security.GeneralSecurityException
import java.security.KeyStore
import java.security.ProviderException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

private const val KEYSTORE = "AndroidKeyStore"
private const val SESSION_FILE = "native-session"
private const val SESSION_ALIAS = "visomi.android.session"
private const val KEY_BITS = 256
private const val TAG_BYTES = 16
private const val TAG_BITS = TAG_BYTES * Byte.SIZE_BITS
private const val IV_BYTES = 12
private const val MAX_FILE_BYTES = 4096
private const val TRANSFORMATION = "AES/GCM/NoPadding"

class SessionStore(context: Context, origin: String) {
    private val file = AtomicFile(File(context.noBackupFilesDir, SESSION_FILE))
    private val aad = "visomi.android.session.v1\n$origin".toByteArray(Charsets.UTF_8)

    // A missing or unauthentic store is an empty session.
    @Suppress("SwallowedException")
    fun load(): ByteArray? = try {
        val ciphertext = file.openRead().use { it.readBounded(MAX_FILE_BYTES) }
        require(ciphertext.size >= IV_BYTES + TAG_BYTES)
        val key = keyStore().getKey(SESSION_ALIAS, null) as? SecretKey
            ?: throw GeneralSecurityException("Missing session key")
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(
            Cipher.DECRYPT_MODE,
            key,
            GCMParameterSpec(TAG_BITS, ciphertext.copyOf(IV_BYTES))
        )
        cipher.updateAAD(aad)
        cipher.doFinal(ciphertext, IV_BYTES, ciphertext.size - IV_BYTES)
    } catch (_: IOException) {
        clear()
        null
    } catch (_: GeneralSecurityException) {
        clear()
        null
    } catch (_: ProviderException) {
        clear()
        null
    } catch (_: IllegalArgumentException) {
        clear()
        null
    }

    fun save(data: ByteArray) {
        val key = keyStore().getKey(SESSION_ALIAS, null) as? SecretKey ?: newKey()
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key)
        cipher.updateAAD(aad)
        val sealed = cipher.iv + cipher.doFinal(data)
        check(cipher.iv.size == IV_BYTES && sealed.size <= MAX_FILE_BYTES)
        val output = file.startWrite()
        var written = false
        try {
            output.write(sealed)
            file.finishWrite(output)
            written = true
        } finally {
            if (!written) file.failWrite(output)
        }
    }

    fun clear() {
        file.delete()
        keyStore().deleteEntry(SESSION_ALIAS)
    }

    private fun keyStore(): KeyStore = KeyStore.getInstance(KEYSTORE).apply { load(null) }

    private fun newKey(): SecretKey {
        val spec = KeyGenParameterSpec.Builder(
            SESSION_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        )
            .setKeySize(KEY_BITS)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setRandomizedEncryptionRequired(true)
            .build()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE).run {
            init(spec)
            generateKey()
        }
    }
}
