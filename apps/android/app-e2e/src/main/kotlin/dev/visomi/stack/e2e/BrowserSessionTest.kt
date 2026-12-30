package dev.visomi.stack.e2e

import android.app.Activity
import android.content.Intent
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry
import androidx.test.runner.lifecycle.Stage
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import androidx.test.uiautomator.Condition
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiObject2
import androidx.test.uiautomator.Until
import java.net.HttpURLConnection
import java.net.URI
import org.json.JSONObject
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

internal const val MAIN_ACTIVITY = "dev.visomi.stack.MainActivity"
private const val CHROME = "com.android.chrome"
internal const val FIXTURES = "http://127.0.0.1:8766"
internal const val WAIT_MS = 15_000L
private const val HTTP_TIMEOUT_MS = 15_000

@RunWith(AndroidJUnit4::class)
class BrowserSessionTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext
    private val device = UiDevice.getInstance(instrumentation)

    @Test
    fun signsInThroughChromeAndRevokesSession() {
        val credentials = json("$FIXTURES/account")
        val origin = credentials.getString("origin")
        val email = credentials.getString("email")
        val store = StoredSession(context, origin)
        store.clear()
        startApp()
        find(By.pkg(context.packageName).text("Sign in")).click()
        browserSignIn(email, credentials.getString("password"))
        awaitAccount(email)
        val bytes = checkNotNull(store.load())
        val oldCookie = try {
            bytes.toString(Charsets.US_ASCII).substringAfter('\n')
        } finally {
            bytes.fill(0)
        }

        assertTrue(
            "The saved cookie must refer to the native session",
            fullSession(origin, oldCookie)
        )
        relaunchApp()
        awaitAccount(email)
        find(By.pkg(context.packageName).text("Sign out")).click()
        find(By.pkg(context.packageName).text("Sign in"))
        assertFalse("The native session must be gone locally", store.file.exists())
        val revoked = json("$origin/api/auth/session", oldCookie)
        assertTrue(
            "The gateway must treat the old cookie as anonymous",
            revoked.optString("access") == "anonymous" && !revoked.optBoolean("authenticated")
        )
    }

    private fun startApp() {
        context.startActivity(
            Intent(Intent.ACTION_MAIN)
                .setClassName(context, MAIN_ACTIVITY)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
        )
    }

    private fun relaunchApp() {
        var previous: Activity? = null
        instrumentation.runOnMainSync {
            previous = ActivityLifecycleMonitorRegistry.getInstance()
                .getActivitiesInStage(Stage.RESUMED)
                .singleOrNull { it.javaClass.name == MAIN_ACTIVITY }
        }
        val firstActivity = checkNotNull(previous) { "The original MainActivity must be resumed" }

        startApp()
        val originalWindowGone = Condition<UiDevice, Boolean> {
            var gone = false
            instrumentation.runOnMainSync {
                gone = firstActivity.isFinishing &&
                    firstActivity.isDestroyed &&
                    !firstActivity.window.decorView.isAttachedToWindow
            }
            gone
        }
        check(device.wait(originalWindowGone, WAIT_MS) == true) {
            "The original MainActivity must finish and detach"
        }
    }

    private fun awaitAccount(email: String) {
        find(By.pkg(context.packageName).text("Sign out"))
        find(By.pkg(context.packageName).text("Signed in as $email"))
    }

    private fun browserSignIn(email: String, password: String) {
        find(By.pkg(CHROME).desc("Use a password")).click()
        fillBrowserField("Email address", email)
        fillBrowserField("Password", password)
        find(By.pkg(CHROME).clazz("android.widget.Button").text("Sign in").enabled(true)).click()
        find(By.pkg(CHROME).text("Confirm your sign-in"))
        val code = json("$FIXTURES/code").getString("code")
        fillBrowserField("Verification code", code)
        find(By.pkg(CHROME).text("Continue to Visomi Stack").enabled(true)).click()
    }

    private fun fillBrowserField(label: String, value: String) {
        find(
            By.pkg(CHROME).clazz("android.widget.EditText").hintStartsWith(label).enabled(true)
        ).text = value
    }

    private fun find(selector: BySelector): UiObject2 =
        checkNotNull(device.wait(Until.findObject(selector), WAIT_MS)) {
            "The expected screen or control did not appear"
        }
}

private fun fullSession(origin: String, cookie: String): Boolean =
    json("$origin/api/auth/session", cookie).let {
        it.optString("access") == "full" &&
            it.optBoolean("authenticated")
    }

internal fun json(url: String, cookie: String? = null): JSONObject {
    val connection = URI(url).toURL().openConnection() as HttpURLConnection
    try {
        connection.instanceFollowRedirects = false
        connection.connectTimeout = HTTP_TIMEOUT_MS
        connection.readTimeout = HTTP_TIMEOUT_MS
        cookie?.let { connection.setRequestProperty("Cookie", it) }
        check(connection.responseCode == HttpURLConnection.HTTP_OK) { "Fixture request failed" }
        return connection.inputStream.bufferedReader().use { JSONObject(it.readText()) }
    } finally {
        connection.disconnect()
    }
}
