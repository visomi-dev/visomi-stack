package dev.visomi.stack

import java.net.HttpCookie
import java.net.URI

private val cookieValue = Regex("""[\x21\x23-\x2B\x2D-\x3A\x3C-\x5B\x5D-\x7E]{1,2048}""")
private const val MILLIS_PER_SECOND = 1000L

internal class SessionCookies(origin: String) {
    private val scope = URI(origin)
    private var header: String? = null
    private var expiresAt = 0L

    fun receive(url: URI, value: String, now: Long = System.currentTimeMillis()) {
        if (sameOrigin(url)) {
            parse(value)?.let { cookie ->
                val seconds = cookie.maxAge.coerceIn(0L, Long.MAX_VALUE / MILLIS_PER_SECOND)
                val lifetime = (seconds * MILLIS_PER_SECOND).coerceAtMost(Long.MAX_VALUE - now)
                expiresAt = now + lifetime
                header = if (seconds > 0) "${cookie.name}=${cookie.value}" else null
            }
        }
    }

    fun header(url: URI, now: Long = System.currentTimeMillis()): String? =
        header.takeIf { sameOrigin(url) && now < expiresAt }

    fun encode(): ByteArray? = header(scope)?.let {
        "$expiresAt\n$it".toByteArray(Charsets.US_ASCII)
    }

    fun restore(data: ByteArray) {
        val (expiry, pair) = data.toString(Charsets.US_ASCII).split('\n', limit = 2).let {
            require(it.size == 2)
            it
        }
        val name = pair.substringBefore('=')
        require(name in names() && cookieValue.matches(pair.substringAfter('=', "")))
        expiresAt = expiry.toLong()
        header = pair
    }

    private fun sameOrigin(url: URI): Boolean = url.scheme == scope.scheme &&
        url.host == scope.host &&
        url.port == scope.port &&
        url.userInfo == null

    private fun names(): Set<String> = if (scope.scheme == "https") {
        setOf("__Host-visomi.sid", "__Host-visomi.auth")
    } else {
        setOf("visomi.sid", "visomi.auth")
    }

    // Ignore a malformed server header without retaining its contents.
    @Suppress("SwallowedException")
    private fun parse(value: String): HttpCookie? = try {
        HttpCookie.parse(value).singleOrNull()?.takeIf {
            it.name in names() &&
                it.domain == null &&
                it.path == "/" &&
                it.isHttpOnly &&
                it.secure == (scope.scheme == "https") &&
                (it.maxAge == 0L || cookieValue.matches(it.value))
        }
    } catch (_: IllegalArgumentException) {
        null
    }
}
