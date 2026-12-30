package dev.visomi.stack

import java.net.URI
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

private const val ORIGIN = "https://auth.example.test"
private const val PAIR = "__Host-visomi.auth=s%3Asynthetic.signature"
private const val FLAGS = "Path=/; HttpOnly; Secure; SameSite=Lax"
private const val TTL = "Max-Age=60"

class SessionCookiesTest {
    @Test
    fun acceptsOnlyTheConfiguredOriginAndRestoresTheCookie() {
        val jar = SessionCookies(ORIGIN)
        val url = URI("$ORIGIN/api/auth/session")
        jar.receive(url, "$PAIR; $FLAGS; $TTL")
        val copy = SessionCookies(ORIGIN)
        copy.restore(requireNotNull(jar.encode()))
        assertEquals(PAIR, copy.header(url))
        listOf("https://vault.example.test", "http://auth.example.test", "$ORIGIN:8443")
            .forEach { assertNull(copy.header(URI(it))) }
        jar.receive(url, "__Host-visomi.auth=; $FLAGS; Expires=Thu, 01 Jan 1970 00:00:00 GMT")
        assertNull(jar.header(url))
    }

    @Test
    fun rejectsCookiesOutsideTheSessionScope() {
        val jar = SessionCookies(ORIGIN)
        val url = URI(ORIGIN)
        jar.receive(URI("https://other.example.test"), "$PAIR; $FLAGS; $TTL")
        jar.receive(url, "$PAIR; $FLAGS; $TTL; Domain=example.test")
        jar.receive(url, "$PAIR; Path=/; HttpOnly; $TTL")
        jar.receive(url, "unrelated=other; $FLAGS; $TTL")
        assertNull(jar.header(url))
    }

    @Test
    fun acceptsAnExpressLoopbackCookieWithExpires() {
        val url = URI("http://127.0.0.1:4206")
        val jar = SessionCookies(url.toString())
        jar.receive(
            url,
            "visomi.sid=s%3Asynthetic.signature; Path=/; HttpOnly; SameSite=Lax; " +
                "Expires=Fri, 01 Jan 2038 00:00:00 GMT"
        )
        assertEquals("visomi.sid=s%3Asynthetic.signature", jar.header(url))
    }
}
