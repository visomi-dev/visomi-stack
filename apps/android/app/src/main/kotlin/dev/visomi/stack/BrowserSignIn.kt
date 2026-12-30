package dev.visomi.stack

import java.net.URI
import java.net.URLEncoder
import java.security.MessageDigest
import java.security.SecureRandom
import kotlin.io.encoding.Base64

private const val CALLBACK = "dev.visomi.stack:/auth/return"
private const val APP_ID = "android"
private const val TOKEN_BYTES = 32
private val codePattern = Regex("[A-Za-z0-9_-]{43}")

internal fun pkceChallenge(verifier: String): String =
    base64Url(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.US_ASCII)))

private fun base64Url(bytes: ByteArray): String =
    Base64.UrlSafe.withPadding(Base64.PaddingOption.ABSENT).encode(bytes)

internal class BrowserSignIn(
    val state: String = randomToken(),
    val verifier: String = randomToken()
) {
    private var consumed = false

    fun url(origin: String, language: String): String {
        val locale = if (language == "es") "es" else "en"
        val redirect = URLEncoder.encode(CALLBACK, Charsets.UTF_8.name())
        return "$origin/$locale/native/sign-in?app=$APP_ID&redirect=$redirect" +
            "&challenge=${pkceChallenge(verifier)}&state=$state"
    }

    fun takeCode(uri: URI): String? {
        val query = uri.rawQuery.orEmpty().split('&')
        val code = query.singleOrNull { it.startsWith("code=") }?.substringAfter('=')
        val valid = uri.rawFragment == null &&
            uri.toString().substringBefore('?') == CALLBACK &&
            query.size == 2 &&
            query.count { it == "state=$state" } == 1 &&
            code != null &&
            codePattern.matches(code)
        return if (valid && !consumed) {
            consumed = true
            code
        } else {
            null
        }
    }

    fun exchange(code: String): Map<String, String> =
        mapOf("app" to APP_ID, "redirect" to CALLBACK, "code" to code, "verifier" to verifier)
}

private fun randomToken(): String =
    base64Url(ByteArray(TOKEN_BYTES).also(SecureRandom()::nextBytes))
