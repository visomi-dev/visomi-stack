package dev.visomi.stack

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URI
import org.json.JSONException
import org.json.JSONObject

private const val SESSION = "/api/auth/session"
private const val TIMEOUT_MS = 10_000
private const val MAX_JSON_BYTES = 16_384
private const val BUFFER_BYTES = 4096
private const val NO_CONTENT = 204

internal class SessionApi(private val origin: String) {
    fun exchange(attempt: BrowserSignIn, code: String, cookies: SessionCookies): String {
        val anonymous = request(SESSION, cookies)
        val body = JSONObject(attempt.exchange(code))
        request(
            "/api/auth/native/exchange",
            cookies,
            body,
            anonymous.token(),
            exchange = true
        ).token()
        return read(cookies) ?: throw IOException("The session was not established")
    }

    fun read(cookies: SessionCookies): String? {
        val session = request(SESSION, cookies)
        return if (session.optString("access") == "full" && session.optBoolean("authenticated")) {
            session.optJSONObject("user")?.takeUnless { it.isNull("email") }?.optString("email")
                ?.takeIf(String::isNotBlank) ?: throw IOException("The account could not be read")
        } else if (session.optString("access") == "anonymous") {
            null
        } else {
            throw IOException("Unexpected session response")
        }
    }

    fun logout(cookies: SessionCookies) {
        val session = request(SESSION, cookies)
        if (session.optBoolean("authenticated")) {
            request("/api/auth/logout", cookies, JSONObject(), session.token())
        }
    }

    private fun JSONObject.token(): String = optString("csrfToken").takeIf(String::isNotBlank)
        ?: throw IOException("Missing session proof")

    private fun request(
        path: String,
        cookies: SessionCookies,
        body: JSONObject? = null,
        csrf: String? = null,
        exchange: Boolean = false
    ): JSONObject {
        val url = URI(origin + path)
        val connection = url.toURL().openConnection() as HttpURLConnection
        try {
            connection.instanceFollowRedirects = false
            connection.useCaches = false
            connection.connectTimeout = TIMEOUT_MS
            connection.readTimeout = TIMEOUT_MS
            cookies.header(url)?.let { connection.setRequestProperty("Cookie", it) }
            if (body != null) {
                connection.writeJson(body, origin, requireNotNull(csrf), exchange)
            }
            val status = connection.responseCode
            val expected = if (path == "/api/auth/logout") NO_CONTENT else HttpURLConnection.HTTP_OK
            if (status != expected) throw IOException("The session request failed")
            connection.receiveCookies(url, cookies)
            return if (status == NO_CONTENT) {
                JSONObject()
            } else {
                connection.inputStream.use {
                    JSONObject(it.readBounded(MAX_JSON_BYTES).toString(Charsets.UTF_8))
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
    outputStream.use { it.write(bytes) }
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
    var count = read(buffer)
    while (count != -1) {
        if (count > limit - output.size()) throw IOException("Response too large")
        output.write(buffer, 0, count)
        count = read(buffer)
    }
    return output.toByteArray()
}
