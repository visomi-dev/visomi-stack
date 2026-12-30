package vault.tests

import android.util.Base64
import androidx.test.ext.junit.runners.AndroidJUnit4
import conformancebridge.Conformancebridge
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import vaultbridge.Vaultbridge
import java.net.URI

@RunWith(AndroidJUnit4::class)
class FixtureTests {
    private val expected = mapOf(
        "crypto-v1.json" to 2,
        "data-matrix-v1.json" to 7,
        "devices-v1.json" to 2,
        "devices-history-v1.json" to 3,
        "pin-v1.json" to 1,
        "negative-v1.json" to 19,
        "checkpoint-v1.json" to 7,
        "sync-v1.json" to 44,
    )

    @Test
    fun allFixtures() {
        val bundle = JSONObject()
        for (name in expected.keys) {
            // 10.0.2.2 is the Android Emulator's alias for the runner's loopback.
            val connection = URI("http://10.0.2.2:8765/$name").toURL().openConnection()
            connection.connectTimeout = 10000
            connection.readTimeout = 10000
            val data = connection.getInputStream().use { it.readBytes() }
            bundle.put(name, Base64.encodeToString(data, Base64.NO_WRAP))
        }
        val input = bundle.toString().encodeToByteArray()
        var count = 0
        for ((name, cases) in expected) {
            val result = Conformancebridge.checkFixture(name, input)
            assertEquals(name, "", result.failure)
            assertEquals(name, cases.toString(), result.count)
            count++
        }
        assertEquals(8, count)
    }

    @Test
    fun productionBindingReportsErrors() {
        val session = Vaultbridge.newSession()
        try {
            val result = session.invoke("deserialize", "{}".encodeToByteArray())
            assertEquals("malformed", result.code)
            assertNull(result.data)
        } finally {
            session.close()
        }
    }
}
