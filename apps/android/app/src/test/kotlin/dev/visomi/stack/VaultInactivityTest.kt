package dev.visomi.stack

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

private const val FIVE_MINUTES_MS = 300_000L

class VaultInactivityTest {
    private var now = 0L
    private val inactivity = VaultInactivity { now }

    @Test
    fun interactionExtendsTheDeadline() {
        inactivity.open()
        now = FIVE_MINUTES_MS - 1
        assertEquals(1L, inactivity.remaining())
        assertEquals(FIVE_MINUTES_MS, inactivity.remaining(interaction = true))
        now += FIVE_MINUTES_MS - 1
        assertEquals(1L, inactivity.remaining())
    }

    @Test
    fun checkingDoesNotExtendTheDeadline() {
        inactivity.open()
        now = FIVE_MINUTES_MS - 1
        assertEquals(1L, inactivity.remaining())
        now++
        assertEquals(0L, inactivity.remaining())
    }

    @Test
    fun lateInteractionExpiresInsteadOfExtendingTheDeadline() {
        inactivity.open()
        now = FIVE_MINUTES_MS + 1
        assertEquals(0L, inactivity.remaining(interaction = true))
        assertEquals(0L, inactivity.remaining())
    }

    @Test
    fun nothingExpiresBeforeOpeningOrAfterClosing() {
        assertNull(inactivity.remaining(interaction = true))
        inactivity.open()
        inactivity.close()
        now = FIVE_MINUTES_MS
        assertNull(inactivity.remaining())
    }
}
