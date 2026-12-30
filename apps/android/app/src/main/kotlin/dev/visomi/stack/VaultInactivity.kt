package dev.visomi.stack

private const val VAULT_IDLE_MS = 5 * 60_000L

internal class VaultInactivity(private val elapsedRealtime: () -> Long) {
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
        if (now >= end) return 0L
        if (!interaction) return end - now
        deadline = now + VAULT_IDLE_MS
        return VAULT_IDLE_MS
    }
}
