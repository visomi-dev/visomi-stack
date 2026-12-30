package dev.visomi.stack.e2e

import android.content.Context
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.security.KeyStore
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

private const val ALIAS = "visomi.android.session"
private const val PROVIDER = "AndroidKeyStore"
private const val ORIGIN = "http://127.0.0.1:4206"

@RunWith(AndroidJUnit4::class)
class KeystoreTest {
    @Test
    fun rejectsTamperingAndMissingKey() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val store = StoredSession(context, ORIGIN)
        val data = "synthetic private cookie".toByteArray()
        val keys = KeyStore.getInstance(PROVIDER).apply { load(null) }
        store.clear()
        try {
            store.save(data)
            assertTrue(data.contentEquals(store.load()))
            assertNull(keys.getKey(ALIAS, null)?.encoded)

            val sealed = store.file.readBytes()
            sealed[sealed.lastIndex] = (sealed.last().toInt() xor 1).toByte()
            store.file.writeBytes(sealed)
            assertNull(store.load())
            assertFalse(store.file.exists())
            assertFalse(keys.containsAlias(ALIAS))

            store.save(data)
            keys.deleteEntry(ALIAS)
            assertNull(store.load())
            assertFalse(store.file.exists())
            assertFalse(keys.containsAlias(ALIAS))
        } finally {
            data.fill(0)
            store.clear()
        }
    }
}

// The standalone test APK loads the real store from the target without a second copy of the app.
internal class StoredSession(context: Context, origin: String) {
    private val type = context.classLoader.loadClass("dev.visomi.stack.SessionStore")
    private val store = type.getConstructor(
        Context::class.java,
        String::class.java
    ).newInstance(context, origin)
    val file = File(context.noBackupFilesDir, "native-session")

    fun load(): ByteArray? = type.getMethod("load").invoke(store) as? ByteArray

    fun save(value: ByteArray) {
        type.getMethod("save", ByteArray::class.java).invoke(store, value)
    }

    fun clear() {
        type.getMethod("clear").invoke(store)
    }
}
