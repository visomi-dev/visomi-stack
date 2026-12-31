package dev.visomi.stack

import android.app.Application
import android.os.Handler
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
    val inactivity = VaultDeadline(main, ::expire)
    private var owner: String? = null
    private var openPrompt: VaultPrompt? = null

    private val lifetime = VaultLifetime()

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
    var passkeyConfigured by mutableStateOf<Boolean?>(null)
        private set
    var draft by mutableStateOf("")
        private set
    private var saved by mutableStateOf("")
    val dirty: Boolean
        get() = draft != saved

    private val canChangePasskey: Boolean
        get() = inactivity.checkInactivity() && opened && !dirty && !conflicted

    fun bindAccount(id: String) {
        if (owner != id) lock()
        if (notice == VaultNotice.SessionExpired || notice == VaultNotice.VerifySession) {
            notice = null
        }
        owner = id
    }

    fun list(after: String? = null) {
        visible = true
        perform({ account, current ->
            readVaultDirectory(connect(account, current), after)
        }) { page ->
            entries = if (after == null) page.entries else entries + page.entries
            nextPage = page.next
            if (entries.isEmpty()) notice = VaultNotice.NoVault
        }
    }

    fun select(entry: VaultEntry?) {
        if (busy || dirty) return
        inactivity.close()
        selected = entry
        passkeyConfigured = null
        notice = null
        conflicted = false
        opened = false
        draft = ""
        saved = ""
        requests.execute {
            active?.close()
            active = null
        }
        if (entry != null) {
            perform({ account, _ ->
                VaultDevice.load(app, BuildConfig.AUTH_ORIGIN, account, entry.target)?.use {
                    it.passkey != null
                } == true
            }) { passkeyConfigured = it }
        }
    }

    fun access(mode: VaultAccess, words: String = "", prompt: VaultPrompt? = null) {
        val target = selected?.target ?: return
        if (
            !mode.available(opened, passkeyConfigured == true, busy) ||
            (mode.requiresOpen && !canChangePasskey)
        ) {
            return
        }

        perform(
            { account, current ->
                when (mode) {
                    VaultAccess.Add -> checkNotNull(active).addPasskey(
                        app,
                        connect(account, current),
                        checkNotNull(prompt)
                    )
                    VaultAccess.Remove -> checkNotNull(active).removePasskey()
                    VaultAccess.Words, VaultAccess.Passkey -> {
                        val request = VaultOpenRequest(words, prompt)
                        val http = connect(account, current)
                        val vault = openVault(app, http, target, account, request)
                        active = vault
                        VaultAccessResult(vault.configured, vault.takeNote())
                    }
                }
            },
            prompt = prompt
        ) { result ->
            passkeyConfigured = result.configured
            notice = result.notice
            result.note?.let { note ->
                draft = note
                saved = note
                opened = true
                inactivity.open()
            }
        }
    }

    fun edit(text: String) {
        if (!busy && inactivity.checkInactivity(interaction = true)) draft = text
    }

    fun save(keepMine: Boolean = false) {
        if (!inactivity.checkInactivity()) return
        val text = draft
        perform({ account, current ->
            checkNotNull(active).writer.save(connect(account, current), text, keepMine)
        }) {
            saved = text
            conflicted = false
            notice = VaultNotice.Saved
        }
    }

    fun latest() {
        if (!inactivity.checkInactivity()) return
        perform({ account, current ->
            checkNotNull(active).writer.latest(connect(account, current))
        }) { note ->
            draft = note
            saved = note
            conflicted = false
        }
    }

    fun lock(inactivityNotice: VaultNotice? = null) {
        lifetime.advance()
        inactivity.close()
        openPrompt?.cancel()
        openPrompt = null
        if (inactivityNotice == null) owner = null
        visible = false
        busy = false
        entries = emptyList()
        nextPage = null
        selected = null
        passkeyConfigured = null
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
            { account, current ->
                checkNotNull(active).writer.save(connect(account, current), text, keepMine = false)
            },
            failure = { lock(VaultNotice.InactivitySaveUnconfirmed) }
        ) { lock(VaultNotice.InactivityLocked) }
    }

    // Localize all transport, protocol and platform failures without logging payloads.
    @Suppress("TooGenericExceptionCaught", "SwallowedException")
    private fun <T> perform(
        work: (String, () -> Unit) -> T,
        prompt: VaultPrompt? = null,
        failure: (VaultNotice) -> Unit = { notice = it },
        success: (T) -> Unit
    ) {
        val account = owner ?: return
        if (busy) return
        val ticket = lifetime.ticket
        val watchDeadline = prompt != null && opened
        openPrompt = prompt
        busy = true
        requests.execute {
            val finish: () -> Unit = try {
                val current: () -> Unit = {
                    check(lifetime.isCurrent(ticket, !watchDeadline || inactivity.hasTime))
                }
                current()
                val result = work(account, current)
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
                if (lifetime.isCurrent(ticket) &&
                    (!watchDeadline || inactivity.checkInactivity())
                ) {
                    openPrompt = null
                    notice = null
                    busy = false
                    finish()
                }
            }
        }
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
