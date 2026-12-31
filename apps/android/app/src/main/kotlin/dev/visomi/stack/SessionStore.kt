package dev.visomi.stack

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import java.io.File
import java.io.FileInputStream
import java.io.FileNotFoundException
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

class SessionStore internal constructor(
    context: Context,
    name: String,
    private val alias: String,
    binding: String,
    private val maxBytes: Int
) {
    constructor(context: Context, origin: String) :
        this(
            context,
            SESSION_FILE,
            SESSION_ALIAS,
            "visomi.android.session.v1\n$origin",
            MAX_FILE_BYTES
        )

    private val file = AtomicFile(File(context.noBackupFilesDir, name))
    private val aad = binding.toByteArray(Charsets.UTF_8)

    // A missing or unauthentic store is an empty session.
    @Suppress("SwallowedException")
    fun load(): ByteArray? = try {
        read()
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

    // Vault custody fails closed if the file exists but cannot be authenticated.
    internal fun read(): ByteArray = decrypt(file.openRead())

    internal fun readIfPresent(): ByteArray? {
        // openRead restores the previous record after an interrupted atomic write.
        val input = try {
            file.openRead()
        } catch (error: FileNotFoundException) {
            if (file.baseFile.exists()) throw error
            null
        }
        return input?.let(::decrypt)
    }

    private fun decrypt(input: FileInputStream): ByteArray {
        val ciphertext = input.use { it.readBounded(maxBytes) }
        require(ciphertext.size >= IV_BYTES + TAG_BYTES)
        val key = keyStore().getKey(alias, null) as? SecretKey
            ?: throw GeneralSecurityException("Missing storage key")
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(
            Cipher.DECRYPT_MODE,
            key,
            GCMParameterSpec(TAG_BITS, ciphertext.copyOf(IV_BYTES))
        )
        cipher.updateAAD(aad)
        return ciphertext.useBytes { cipher.doFinal(it, IV_BYTES, it.size - IV_BYTES) }
    }

    fun save(data: ByteArray) {
        val key = keyStore().getKey(alias, null) as? SecretKey ?: newKey()
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key)
        cipher.updateAAD(aad)
        val sealed = cipher.iv + cipher.doFinal(data)
        check(cipher.iv.size == IV_BYTES && sealed.size <= maxBytes)
        val output = file.startWrite()
        var written = false
        try {
            sealed.useBytes { output.write(it) }
            file.finishWrite(output)
            written = true
        } finally {
            if (!written) file.failWrite(output)
        }
    }

    fun clear() {
        file.delete()
        keyStore().deleteEntry(alias)
    }

    private fun keyStore(): KeyStore = KeyStore.getInstance(KEYSTORE).apply { load(null) }

    private fun newKey(): SecretKey {
        val spec = KeyGenParameterSpec.Builder(
            alias,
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
