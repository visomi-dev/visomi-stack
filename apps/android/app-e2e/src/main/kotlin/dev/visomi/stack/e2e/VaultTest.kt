package dev.visomi.stack.e2e

import android.content.Intent
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiObject2
import androidx.test.uiautomator.Until
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class VaultTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext
    private val device = UiDevice.getInstance(instrumentation)

    @Test
    fun opensAndEditsWebVault() {
        val fixture = json("$FIXTURES/vault")
        val store = StoredSession(context, fixture.getString("origin"))
        val session = fixture.getString("session").toByteArray(Charsets.US_ASCII)
        try {
            store.save(session)
            startApp()
            text("Signed in as ${fixture.getString("email")}")
            text("Private vault").click()
            find(By.pkg(context.packageName).textStartsWith("Open vault created")).click()
            field("Recovery words").text = fixture.getString("words")
            find(By.pkg(context.packageName).text("Open with recovery words").enabled(true)).click()
            val note = field("Your note")
            assertTrue(
                "The vault returned the web note",
                note.text == fixture.getString("beforeEdit")
            )
            note.text = fixture.getString("afterEdit")
            find(By.pkg(context.packageName).text("Save note").enabled(true)).click()
            text("Note saved.")
        } finally {
            session.fill(0)
            store.clear()
        }
    }

    private fun startApp() {
        context.startActivity(
            Intent(Intent.ACTION_MAIN)
                .setClassName(context, MAIN_ACTIVITY)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
        )
    }

    private fun field(hint: String): UiObject2 =
        find(By.pkg(context.packageName).clazz("android.widget.EditText").hintStartsWith(hint))

    private fun text(label: String): UiObject2 = find(By.pkg(context.packageName).text(label))

    private fun find(selector: BySelector): UiObject2 =
        checkNotNull(device.wait(Until.findObject(selector), WAIT_MS)) {
            "The expected vault control did not appear"
        }
}
