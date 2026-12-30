package dev.visomi.stack.e2e

import android.app.Activity
import android.content.Intent
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiObject2
import androidx.test.uiautomator.Until
import java.net.HttpURLConnection
import java.net.URI
import java.util.regex.Pattern
import org.json.JSONObject
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

private const val CHROME = "com.android.chrome"
private const val FIXTURES = "http://127.0.0.1:8766"
private const val WAIT_MS = 15_000L
private const val HTTP_TIMEOUT_MS = 15_000
private const val FIRST_RUN_STEPS = 4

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
        val oldCookie = startApp().use {
            find(By.pkg(context.packageName).text("Sign in")).click()
            browserSignIn(email, credentials.getString("password"))
            awaitAccount(email)
            checkNotNull(store.load()).let { bytes ->
                try {
                    bytes.toString(Charsets.US_ASCII).substringAfter('\n')
                } finally {
                    bytes.fill(0)
                }
            }
        }

        assertTrue("The saved cookie must refer to the native session", fullSession(origin, oldCookie))
        startApp().use {
            awaitAccount(email)
            find(By.pkg(context.packageName).text("Sign out")).click()
            find(By.pkg(context.packageName).text("Sign in"))
            assertFalse("The native session must be gone locally", store.file.exists())
            val revoked = json("$origin/api/auth/session", oldCookie)
            assertTrue(
                "The gateway must treat the old cookie as anonymous",
                revoked.optString("access") == "anonymous" && !revoked.optBoolean("authenticated"),
            )
        }
    }

    private fun startApp(): ActivityScenario<Activity> = ActivityScenario.launch(
        Intent(Intent.ACTION_MAIN).setClassName(context, "dev.visomi.stack.MainActivity"),
    )

    private fun awaitAccount(email: String) {
        find(By.pkg(context.packageName).text("Sign out"))
        find(By.pkg(context.packageName).text("Signed in as $email"))
    }

    private fun browserSignIn(email: String, password: String) {
        openPasswordForm()
        val field = By.clazz("android.widget.EditText")
        val web = find(By.pkg(CHROME).clazz("android.webkit.WebView").hasDescendant(field))
        val fields = web.findObjects(field)
        check(fields.size == 2) { "The browser did not show both credential fields" }
        fields[0].text = email
        fields[1].text = password
        find(By.pkg(CHROME).clazz("android.widget.Button").text("Sign in").enabled(true)).click()
        find(By.pkg(CHROME).text("Confirm your sign-in"))
        val code = json("$FIXTURES/code").getString("code")
        find(By.pkg(CHROME).clazz("android.webkit.WebView").hasDescendant(field))
            .findObject(field).text = code
        find(By.pkg(CHROME).text("Continue to Visomi Stack").enabled(true)).click()
    }

    private fun openPasswordForm() {
        val actions = Pattern.compile(
            "Use a password|Use without an account|Continue without an account|No thanks|Got it|Accept & continue",
        )
        repeat(FIRST_RUN_STEPS) {
            val action = find(By.pkg(CHROME).text(actions))
            val ready = action.text == "Use a password"
            action.click()
            if (ready) return
        }
        error("Chrome onboarding did not reach the sign-in page")
    }

    private fun find(selector: BySelector): UiObject2 = checkNotNull(device.wait(Until.findObject(selector), WAIT_MS)) {
        "The expected screen or control did not appear"
    }
}

private fun fullSession(origin: String, cookie: String): Boolean =
    json("$origin/api/auth/session", cookie).let { it.optString("access") == "full" && it.optBoolean("authenticated") }

private fun json(url: String, cookie: String? = null): JSONObject {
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
