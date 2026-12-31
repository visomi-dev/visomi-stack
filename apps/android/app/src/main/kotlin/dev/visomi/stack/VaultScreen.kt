// Compose UI functions use PascalCase.
@file:Suppress("FunctionNaming")

package dev.visomi.stack

import android.os.Build
import android.text.InputFilter
import android.text.InputType
import android.text.TextWatcher
import android.text.method.PasswordTransformationMethod
import android.view.View
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.widget.doAfterTextChanged
import java.text.DateFormat
import java.text.ParsePosition
import java.text.SimpleDateFormat
import java.util.Locale

private const val FIELD_TARGET_DP = 48
private const val MAX_WORDS_LENGTH = 256
private const val NOTE_MIN_LINES = 3
private const val NOTE_MAX_LINES = 8

@Composable
internal fun VaultScreen(vault: VaultModel, renew: () -> Unit, prompt: () -> VaultPrompt) {
    if (!vault.visible) {
        vault.notice?.let { Status(stringResource(it.message())) }
        SessionButton(stringResource(R.string.vault_title)) { vault.list() }
        return
    }

    BasicText(
        stringResource(R.string.vault_title),
        Modifier.semantics { heading() },
        style = titleText
    )
    val notice = vault.notice
    val message = if (notice == VaultNotice.Conflict && !vault.opened) {
        R.string.vault_open_changed
    } else {
        notice?.message()
    }
    if (message != null) Status(stringResource(message))
    if (vault.busy) Status(stringResource(R.string.vault_working))
    if (notice == VaultNotice.SessionExpired || notice == VaultNotice.VerifySession) {
        SessionButton(
            stringResource(R.string.vault_sign_in_again),
            enabled = !vault.busy,
            onClick = renew
        )
    }

    val entry = vault.selected
    when {
        entry == null -> Directory(vault)
        vault.opened -> Note(vault, prompt)
        vault.passkeyConfigured == null && vault.busy -> Unit
        else -> key(entry.target) { Recovery(vault, prompt) }
    }
}

@Composable
private fun Directory(vault: VaultModel) {
    val locale = LocalConfiguration.current.locales[0]
    for (entry in vault.entries) {
        val created = remember(entry, locale) { localDate(entry.createdAt, locale) }
        SessionButton(
            stringResource(R.string.vault_open_created, created),
            enabled = !vault.busy
        ) { vault.select(entry) }
    }
    val next = vault.nextPage
    if (next != null) {
        SessionButton(stringResource(R.string.vault_more), enabled = !vault.busy) {
            vault.list(next)
        }
    }
    if (vault.entries.isEmpty() && !vault.busy) {
        SessionButton(stringResource(R.string.retry)) { vault.list() }
    }
}

@Composable
private fun Recovery(vault: VaultModel, prompt: () -> VaultPrompt) {
    var words by remember { mutableStateOf("") }
    if (vault.passkeyConfigured == true) {
        SessionButton(stringResource(R.string.vault_passkey_open), enabled = !vault.busy) {
            vault.access(VaultAccess.Passkey, prompt = prompt())
        }
        BasicText(stringResource(R.string.vault_passkey_words_replace), style = bodyText)
    }
    BasicText(stringResource(R.string.vault_recovery_explanation), style = bodyText)
    PrivateField(
        stringResource(R.string.vault_recovery_words),
        words,
        !vault.busy,
        secret = true
    ) { words = it }
    SessionButton(
        stringResource(R.string.vault_unlock),
        enabled = !vault.busy && words.isNotBlank()
    ) {
        vault.access(VaultAccess.Words, words = words)
        words = ""
    }
    SessionButton(stringResource(R.string.vault_back), enabled = !vault.busy) { vault.select(null) }
}

@Composable
private fun Note(vault: VaultModel, prompt: () -> VaultPrompt) {
    val conflict = vault.conflicted
    val label = stringResource(R.string.vault_note)
    BasicText(label, Modifier.semantics { heading() }, style = bodyText)
    PrivateField(label, vault.draft, !vault.busy, onEdit = vault::edit)
    if (conflict) {
        SessionButton(
            stringResource(R.string.vault_keep_mine),
            enabled = !vault.busy
        ) { vault.save(keepMine = true) }
        SessionButton(
            stringResource(R.string.vault_use_latest),
            enabled = !vault.busy,
            onClick = vault::latest
        )
    } else {
        SessionButton(
            stringResource(R.string.vault_save),
            enabled = !vault.busy && vault.dirty
        ) { vault.save() }
    }
    if (!vault.dirty) {
        PasskeyControl(vault, prompt)
        SessionButton(
            stringResource(R.string.vault_back),
            enabled = !vault.busy
        ) { vault.select(null) }
    }
}

@Composable
private fun PasskeyControl(vault: VaultModel, prompt: () -> VaultPrompt) {
    val enabled = !vault.busy && !vault.conflicted
    if (vault.passkeyConfigured == true) {
        SessionButton(stringResource(R.string.vault_passkey_remove), enabled = enabled) {
            vault.access(VaultAccess.Remove)
        }
    } else if (BuildConfig.AUTH_ORIGIN.startsWith("https://")) {
        SessionButton(stringResource(R.string.vault_passkey_add), enabled = enabled) {
            vault.access(VaultAccess.Add, prompt = prompt())
        }
    }
}

@Composable
private fun PrivateField(
    label: String,
    value: String,
    enabled: Boolean,
    secret: Boolean = false,
    onEdit: (String) -> Unit
) {
    val edit = rememberUpdatedState(onEdit)
    AndroidView(
        modifier = Modifier.fillMaxWidth().heightIn(min = FIELD_TARGET_DP.dp),
        factory = { context ->
            EditText(context).apply {
                isSaveEnabled = false
                isSaveFromParentEnabled = false
                if (secret) {
                    setSingleLine(true)
                    inputType = InputType.TYPE_CLASS_TEXT or
                        InputType.TYPE_TEXT_VARIATION_PASSWORD or
                        InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
                    transformationMethod = PasswordTransformationMethod.getInstance()
                    filters = arrayOf(InputFilter.LengthFilter(MAX_WORDS_LENGTH))
                } else {
                    inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE
                    minLines = NOTE_MIN_LINES
                    maxLines = NOTE_MAX_LINES
                }
                imeOptions = EditorInfo.IME_FLAG_NO_EXTRACT_UI
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
                    imeOptions = imeOptions or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    importantForContentCapture =
                        View.IMPORTANT_FOR_CONTENT_CAPTURE_NO_EXCLUDE_DESCENDANTS
                }
                val watcher = doAfterTextChanged { edit.value(it?.toString().orEmpty()) }
                tag = watcher
            }
        },
        onRelease = { field ->
            field.removeTextChangedListener(field.tag as TextWatcher)
            field.text.clear()
        },
        update = { field ->
            field.hint = label
            field.isEnabled = enabled
            if (!value.contentEquals(field.text)) {
                val watcher = field.tag as TextWatcher
                field.removeTextChangedListener(watcher)
                field.setText(value)
                field.addTextChangedListener(watcher)
            }
        }
    )
}

private fun localDate(value: String, locale: Locale): String {
    val format = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSSX", Locale.ROOT)
    val date = format.parse(value, ParsePosition(0)) ?: return value
    return DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.MEDIUM, locale).format(date)
}

private fun VaultNotice.message(): Int = when (this) {
    VaultNotice.WordsRejected -> R.string.vault_words_rejected
    VaultNotice.SessionExpired -> R.string.vault_session_expired
    VaultNotice.VerifySession -> R.string.vault_verify_session
    VaultNotice.Offline -> R.string.vault_offline
    VaultNotice.Conflict -> R.string.vault_conflict
    VaultNotice.RateLimited -> R.string.vault_rate_limited
    VaultNotice.NoVault -> R.string.vault_no_existing
    VaultNotice.Saved -> R.string.vault_saved
    VaultNotice.InactivityLocked -> R.string.vault_inactivity_locked
    VaultNotice.InactivitySaveUnconfirmed -> R.string.vault_inactivity_save_unconfirmed
    VaultNotice.RotationRequired -> R.string.vault_rotation_required
    VaultNotice.Unavailable -> R.string.vault_unavailable
    VaultNotice.PasskeyUnsupported -> R.string.vault_passkey_unsupported
    VaultNotice.PasskeyCancelled -> R.string.vault_passkey_cancelled
    VaultNotice.PasskeyMissing -> R.string.vault_passkey_missing
    VaultNotice.PasskeyAssociation -> R.string.vault_passkey_association
    VaultNotice.PasskeyAdded -> R.string.vault_passkey_added
    VaultNotice.PasskeyRemoved -> R.string.vault_passkey_removed
}
