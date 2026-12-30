package dev.visomi.stack

import java.net.URI
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

private const val RETURN = "dev.visomi.stack:/auth/return"
private const val VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
private const val CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
private const val STATE = "expected-state"
private const val RETURNED = "code=$VERIFIER&state=$STATE"

class BrowserSignInTest {
    @Test
    fun matchesRfc7636AppendixB() {
        assertEquals(CHALLENGE, pkceChallenge(VERIFIER))
    }

    @Test
    fun rejectsUnexpectedCallbacks() {
        val attempt = BrowserSignIn(STATE, VERIFIER)
        listOf(
            "https:/auth/return?$RETURNED",
            "dev.visomi.stack:/auth/other?$RETURNED",
            "dev.visomi.stack://host/auth/return?$RETURNED",
            "$RETURN?code=$VERIFIER&state=other",
            "$RETURN?$RETURNED&state=$STATE",
            "$RETURN?$RETURNED&code=$VERIFIER",
            "$RETURN?code=$VERIFIER",
            "$RETURN?state=$STATE",
            "$RETURN?$RETURNED#unexpected",
        ).forEach { assertNull(attempt.takeCode(URI(it))) }
        assertEquals(VERIFIER, attempt.takeCode(URI("$RETURN?$RETURNED")))
    }

    @Test
    fun consumesValidCallbackOnce() {
        val attempt = BrowserSignIn(STATE, VERIFIER)
        val callback = URI("$RETURN?state=$STATE&code=$VERIFIER")
        assertEquals(VERIFIER, attempt.takeCode(callback))
        assertNull(attempt.takeCode(callback))
    }
}
