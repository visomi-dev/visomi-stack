package dev.visomi.stack

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URI
import org.json.JSONException
import org.json.JSONObject

private const val SESSION = "/api/auth/session"
private const val NATIVE_EXCHANGE = "/api/auth/native/exchange"
private const val TIMEOUT_MS = 10_000
private const val MAX_JSON_BYTES = 16_384
private const val BUFFER_BYTES = 4096
private const val NO_CONTENT = 204

internal data class SessionAccount(val id: String, val email: String)

internal class SessionApi(private val origin: String, private val vaultPage: Boolean = false) {
    fun exchange(attempt: BrowserSignIn, code: String, cookies: SessionCookies): SessionAccount {
        val anonymous = request(SESSION, cookies)
        val body = JSONObject(attempt.exchange(code))
        request(
            NATIVE_EXCHANGE,
            cookies,
            body,
            anonymous.token()
        ).token()
        return read(cookies) ?: throw IOException("The session was not established")
    }

    fun read(cookies: SessionCookies): SessionAccount? = request(SESSION, cookies).account()

    fun authenticated(cookies: SessionCookies): Pair<SessionAccount, String> {
        val session = request(SESSION, cookies)
        val account = session.takeIf { it.optString("access") == "full" }?.account()
            ?: throw VaultFailure(VaultNotice.SessionExpired)
        return account to session.token()
    }

    private fun JSONObject.account(): SessionAccount? {
        if (optString("access") == "anonymous") return null
        if (optString("access") != "full" || !optBoolean("authenticated")) {
            throw IOException("Unexpected session response")
        }
        val user = optJSONObject("user")
        val email = user?.takeUnless { it.isNull("email") }?.optString("email").orEmpty()
        val id = user?.optString("id").orEmpty()
        if (email.isBlank() || id.isBlank()) throw IOException("Missing account")
        return SessionAccount(id, email)
    }

    fun logout(cookies: SessionCookies) {
        val session = request(SESSION, cookies)
        if (session.optBoolean("authenticated")) {
            request("/api/auth/logout", cookies, JSONObject(), session.token())
        }
    }

    private fun JSONObject.token(): String = optString("csrfToken").takeIf(String::isNotBlank)
        ?: throw IOException("Missing session proof")

    internal fun request(
        path: String,
        cookies: SessionCookies,
        body: JSONObject? = null,
        csrf: String? = null,
        responseLimit: Int = MAX_JSON_BYTES
    ): JSONObject {
        val url = URI(origin + path)
        val connection = url.toURL().openConnection() as HttpURLConnection
        try {
            connection.instanceFollowRedirects = false
            connection.useCaches = false
            connection.connectTimeout = TIMEOUT_MS
            connection.readTimeout = TIMEOUT_MS
            if (vaultPage) connection.setRequestProperty("X-Vault-Page", "1")
            cookies.header(url)?.let { connection.setRequestProperty("Cookie", it) }
            if (body != null) {
                connection.writeJson(body, origin, requireNotNull(csrf), path == NATIVE_EXCHANGE)
            }
            val status = connection.responseCode
            val expected = when (path) {
                "/api/auth/passkeys/vault/registration/verify" -> HttpURLConnection.HTTP_CREATED
                "/api/auth/passkeys/vault/authentication/verify",
                "/api/auth/logout" -> NO_CONTENT
                else -> HttpURLConnection.HTTP_OK
            }
            if (status != expected) throw connection.failure(status)
            connection.receiveCookies(url, cookies)
            return if (status == NO_CONTENT || status == HttpURLConnection.HTTP_CREATED) {
                JSONObject()
            } else {
                connection.inputStream.use {
                    it.readBounded(responseLimit).useBytes { bytes ->
                        JSONObject(bytes.toString(Charsets.UTF_8))
                    }
                }
            }
        } catch (error: JSONException) {
            throw IOException("Invalid session response", error)
        } finally {
            connection.disconnect()
        }
    }
}

private fun HttpURLConnection.writeJson(
    body: JSONObject,
    origin: String,
    csrf: String,
    exchange: Boolean
) {
    val bytes = body.toString().toByteArray(Charsets.UTF_8)
    requestMethod = "POST"
    doOutput = true
    setRequestProperty("Content-Type", "application/json")
    setRequestProperty("Origin", origin)
    setRequestProperty("X-CSRF-Token", csrf)
    if (exchange) setRequestProperty("X-Client-Platform", "android")
    setFixedLengthStreamingMode(bytes.size)
    bytes.useBytes { outputStream.use { stream -> stream.write(it) } }
}

private fun HttpURLConnection.receiveCookies(url: URI, cookies: SessionCookies) {
    headerFields.forEach { (name, values) ->
        if ("Set-Cookie".equals(name, ignoreCase = true)) {
            values.forEach { cookies.receive(url, it) }
        }
    }
}

internal fun InputStream.readBounded(limit: Int): ByteArray {
    val output = ByteArrayOutputStream()
    val buffer = ByteArray(BUFFER_BYTES)
    return buffer.useBytes {
        var count = read(buffer)
        while (count != -1) {
            if (count > limit - output.size()) throw IOException("Response too large")
            output.write(buffer, 0, count)
            count = read(buffer)
        }
        output.toByteArray()
    }
}

internal class HttpFailure(val status: Int, val code: String) : IOException("HTTP request failed")

// Error payloads are used only to select a localized state.
@Suppress("SwallowedException")
private fun HttpURLConnection.failure(status: Int): HttpFailure {
    val code = try {
        errorStream?.use { stream ->
            stream.readBounded(MAX_JSON_BYTES).useBytes {
                JSONObject(it.toString(Charsets.UTF_8)).optString("error")
            }
        }
    } catch (_: IOException) {
        null
    } catch (_: JSONException) {
        null
    }
    return HttpFailure(status, code.orEmpty())
}

internal inline fun <T> ByteArray.useBytes(block: (ByteArray) -> T): T = try {
    block(this)
} finally {
    fill(0)
}
