package dev.visomi.stack

import android.os.Handler
import android.os.SystemClock

private const val VAULT_IDLE_MS = 5 * 60_000L

internal class VaultInactivity(private val elapsedRealtime: () -> Long) {
    @Volatile
    private var deadline: Long? = null

    fun open() {
        deadline = elapsedRealtime() + VAULT_IDLE_MS
    }

    fun close() {
        deadline = null
    }

    fun remaining(interaction: Boolean = false): Long? {
        val end = deadline ?: return null
        val now = elapsedRealtime()
        return when {
            now >= end -> 0L
            interaction -> {
                deadline = now + VAULT_IDLE_MS
                VAULT_IDLE_MS
            }
            else -> end - now
        }
    }
}

internal class VaultDeadline(private val main: Handler, private val onExpire: () -> Unit) {
    private val inactivity = VaultInactivity(SystemClock::elapsedRealtime)
    private val checkDeadline = Runnable { checkInactivity() }
    val hasTime: Boolean
        get() = (inactivity.remaining() ?: 0L) > 0L

    fun open() {
        inactivity.open()
        checkInactivity()
    }

    fun close() {
        inactivity.close()
        main.removeCallbacks(checkDeadline)
    }

    fun checkInactivity(interaction: Boolean = false): Boolean {
        val remaining = inactivity.remaining(interaction) ?: return false
        main.removeCallbacks(checkDeadline)
        return if (remaining == 0L) {
            inactivity.close()
            onExpire()
            false
        } else {
            main.postDelayed(checkDeadline, remaining)
            true
        }
    }
}
