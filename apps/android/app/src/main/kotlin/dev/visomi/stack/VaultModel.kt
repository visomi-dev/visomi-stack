package dev.visomi.stack

import android.app.Application
import android.os.Handler
import android.os.SystemClock
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.util.concurrent.ExecutorService

internal class VaultModel(
    private val app: Application,
    private val requests: ExecutorService,
    private val main: Handler,
    private val connect: (String, () -> Unit) -> VaultHttp
) {
    private val inactivity = VaultInactivity(SystemClock::elapsedRealtime)
    private val checkDeadline = Runnable { checkInactivity() }
    private var owner: String? = null
    @Volatile
    private var lifetime = 0
    // Owned by the session executor, including its teardown.
    private var active: OpenVault? = null
    var visible by mutableStateOf(false)
        private set
    var entries by mutableStateOf(emptyList<VaultEntry>())
        private set
    var nextPage by mutableStateOf<String?>(null)
        private set
    var selected by mutableStateOf<VaultEntry?>(null)
        private set
    var notice by mutableStateOf<VaultNotice?>(null)
        private set
    var busy by mutableStateOf(false)
        private set
    var conflicted by mutableStateOf(false)
        private set
    var opened by mutableStateOf(false)
        private set
    var draft by mutableStateOf("")
        private set
    private var saved by mutableStateOf("")
    val dirty: Boolean
        get() = draft != saved

    fun bindAccount(id: String) {
        if (owner != id) lock()
        if (notice == VaultNotice.SessionExpired || notice == VaultNotice.VerifySession) {
            notice = null
        }
        owner = id
    }

    fun list(after: String? = null) {
        visible = true
        perform({ http, _ -> readVaultDirectory(http, after) }) { page ->
            entries = if (after == null) page.entries else entries + page.entries
            nextPage = page.next
            if (entries.isEmpty()) notice = VaultNotice.NoVault
        }
    }

    fun select(entry: VaultEntry?) {
        if (busy || dirty) return
        inactivity.close()
        main.removeCallbacks(checkDeadline)
        selected = entry
        notice = null
        conflicted = false
        opened = false
        draft = ""
        saved = ""
        requests.execute {
            active?.close()
            active = null
        }
    }

    fun unlock(words: String) {
        val target = selected?.target ?: return
        if (opened) return
        perform({ http, account ->
            val crypto = VaultCrypto()
            var replica: VaultReplica? = null
            var keep = false
            try {
                val openedReplica = VaultEnrollment(app, crypto, target, account).open(http, words)
                replica = openedReplica
                val note = openedReplica.note()
                active = OpenVault(crypto, openedReplica, VaultWriter(crypto, openedReplica))
                keep = true
                note
            } finally {
                if (!keep) {
                    replica?.close()
                    crypto.close()
                }
            }
        }) { note ->
            draft = note
            saved = note
            opened = true
            inactivity.open()
            checkInactivity()
        }
    }

    fun edit(text: String) {
        if (!busy && checkInactivity(interaction = true)) draft = text
    }

    fun save(keepMine: Boolean = false) {
        if (!checkInactivity()) return
        val text = draft
        perform({ http, _ ->
            checkNotNull(active).writer.save(http, text, keepMine)
        }) {
            saved = text
            conflicted = false
            notice = VaultNotice.Saved
        }
    }

    fun latest() {
        if (!checkInactivity()) return
        perform({ http, _ -> checkNotNull(active).writer.latest(http) }) { note ->
            draft = note
            saved = note
            conflicted = false
        }
    }

    fun checkInactivity(interaction: Boolean = false): Boolean {
        val remaining = inactivity.remaining(interaction) ?: return false
        main.removeCallbacks(checkDeadline)
        if (remaining == 0L) {
            expire()
            return false
        }
        main.postDelayed(checkDeadline, remaining)
        return true
    }

    fun lock(inactivityNotice: VaultNotice? = null) {
        inactivity.close()
        main.removeCallbacks(checkDeadline)
        lifetime++
        if (inactivityNotice == null) owner = null
        visible = false
        busy = false
        entries = emptyList()
        nextPage = null
        selected = null
        notice = inactivityNotice
        conflicted = false
        opened = false
        draft = ""
        saved = ""
        requests.execute {
            active?.close()
            active = null
        }
    }

    private fun expire() {
        inactivity.close()
        if (!dirty) {
            lock(VaultNotice.InactivityLocked)
            return
        }
        if (busy || conflicted) {
            lock(VaultNotice.InactivitySaveUnconfirmed)
            return
        }

        val text = draft
        opened = false
        selected = null
        draft = ""
        saved = ""
        perform(
            { http, _ -> checkNotNull(active).writer.save(http, text, keepMine = false) },
            failure = { lock(VaultNotice.InactivitySaveUnconfirmed) }
        ) { lock(VaultNotice.InactivityLocked) }
    }

    // Localize all transport, protocol and platform failures without logging payloads.
    @Suppress("TooGenericExceptionCaught", "SwallowedException")
    private fun <T> perform(
        work: (VaultHttp, String) -> T,
        failure: (VaultNotice) -> Unit = { notice = it },
        success: (T) -> Unit
    ) {
        val account = owner ?: return
        if (busy) return
        val ticket = lifetime
        busy = true
        requests.execute {
            val finish: () -> Unit = try {
                val current: () -> Unit = { check(lifetime == ticket) }
                current()
                val result = work(connect(account, current), account)
                val apply = { success(result) }
                apply
            } catch (error: Exception) {
                val message = vaultNotice(error)
                val apply = {
                    conflicted = conflicted || (opened && message == VaultNotice.Conflict)
                    failure(message)
                }
                apply
            }
            main.post {
                if (lifetime == ticket) {
                    notice = null
                    busy = false
                    finish()
                }
            }
        }
    }
}

private class OpenVault(
    private val crypto: VaultCrypto,
    private val replica: VaultReplica,
    val writer: VaultWriter
) : AutoCloseable {
    override fun close() {
        replica.close()
        crypto.close()
    }
}

internal class VaultEntry(val target: VaultTarget, val createdAt: String)

private class VaultDirectory(val entries: List<VaultEntry>, val next: String?)

private fun readVaultDirectory(http: VaultHttp, after: String?): VaultDirectory {
    check(after == null || uuidPattern.matches(after))
    val query = after?.let { "?after=$it" }.orEmpty()
    val page = http.call("/workspaces$query")
    val entries = page.getJSONArray("items").objects().map {
        val scope = it.getString("scopeId")
        val objectId = if (it.isNull("objectId")) scope else it.getString("objectId")
        val target = VaultTarget(it.getString("tenantId"), scope, objectId)
        VaultEntry(target, it.getString("createdAt"))
    }
    return VaultDirectory(entries, page.optString("next").takeUnless { page.isNull("next") })
}
