package dev.visomi.stack

import android.content.Context

internal enum class VaultAccess(val requiresOpen: Boolean) {
    Words(false),
    Passkey(false),
    Add(true),
    Remove(true);

    fun available(opened: Boolean, configured: Boolean, busy: Boolean): Boolean =
        !busy &&
            opened == requiresOpen &&
            when (this) {
                Words -> true
                Passkey, Remove -> configured
                Add -> !configured
            }
}

internal class VaultLifetime {
    @Volatile
    var ticket: Int = 0
        private set

    fun advance() {
        ticket++
    }

    fun isCurrent(expected: Int, beforeDeadline: Boolean = true): Boolean =
        ticket == expected && beforeDeadline
}

internal class VaultOpenRequest(val words: String, val prompt: VaultPrompt?)

internal class VaultAccessResult(
    val configured: Boolean,
    val note: String? = null,
    val notice: VaultNotice? = null
)

internal fun openVault(
    app: Context,
    http: VaultHttp,
    target: VaultTarget,
    account: String,
    unlock: VaultOpenRequest
): OpenVault {
    val crypto = VaultCrypto()
    var replica: VaultReplica? = null
    var keep = false
    try {
        val enrollment = VaultEnrollment(app, crypto, target, account)
        val opened = if (unlock.prompt == null) {
            enrollment.open(http, unlock.words)
        } else {
            enrollment.openPasskey(http, unlock.prompt)
        }
        replica = opened
        val vault = OpenVault(crypto, opened, opened.note())
        keep = true
        return vault
    } finally {
        if (!keep) {
            replica?.close()
            crypto.close()
        }
    }
}

internal class OpenVault(
    private val crypto: VaultCrypto,
    private val replica: VaultReplica,
    private var initialNote: String
) : AutoCloseable {
    val writer = VaultWriter(crypto, replica)
    val configured: Boolean
        get() = replica.device.passkey != null

    fun takeNote(): String = initialNote.also { initialNote = "" }

    fun addPasskey(app: Context, http: VaultHttp, prompt: VaultPrompt): VaultAccessResult {
        val device = replica.device
        check(device.passkey == null)
        val owner = replica.membership.owner
        val custody = VaultCustody(replica.target, owner, device.id, http.origin, crypto)
        VaultPasskey(app, http, crypto, custody, prompt).add(device)
        return VaultAccessResult(configured = true, notice = VaultNotice.PasskeyAdded)
    }

    fun removePasskey(): VaultAccessResult {
        check(configured)
        replica.device.setPasskey(null)
        return VaultAccessResult(configured = false, notice = VaultNotice.PasskeyRemoved)
    }

    override fun close() {
        replica.close()
        crypto.close()
    }
}
