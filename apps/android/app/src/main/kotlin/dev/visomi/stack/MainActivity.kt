package dev.visomi.stack

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.ViewModelProvider

private const val PAGE_PADDING_DP = 24
private const val SPACING_DP = 16
private const val BUTTON_TARGET_DP = 48
private const val BODY_SP = 18
private const val TITLE_SP = 28
internal val bodyText = TextStyle(color = Color.Black, fontSize = BODY_SP.sp)
internal val titleText = bodyText.copy(fontSize = TITLE_SP.sp)

class MainActivity : ComponentActivity() {
    private val session by lazy { ViewModelProvider(this)[SessionModel::class.java] }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        enableEdgeToEdge()
        accept(intent)
        session.restore()
        setContent {
            SessionScreen(session, ::openBrowser) { VaultPrompt(this) }
        }
    }

    override fun onResume() {
        super.onResume()
        session.vault.inactivity.checkInactivity()
    }

    override fun onUserInteraction() {
        super.onUserInteraction()
        session.vault.inactivity.checkInactivity(interaction = true)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        accept(intent)
    }

    private fun accept(intent: Intent) {
        if (intent.action == Intent.ACTION_VIEW) {
            setIntent(Intent(Intent.ACTION_MAIN))
            session.returned(intent.dataString.orEmpty())
        }
    }

    // The retry state also covers devices without a browser.
    @Suppress("SwallowedException")
    private fun openBrowser() {
        val url = session.signIn(resources.configuration.locales[0].language)
        try {
            startActivity(
                Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE)
            )
        } catch (_: ActivityNotFoundException) {
            session.browserFailed()
        }
    }
}

// Compose UI functions use PascalCase.
@Suppress("FunctionNaming")
@Composable
private fun SessionScreen(
    session: SessionModel,
    openBrowser: () -> Unit,
    prompt: () -> VaultPrompt
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(Color.White)
            .safeDrawingPadding()
            .imePadding()
            .verticalScroll(rememberScrollState())
            .padding(PAGE_PADDING_DP.dp),
        verticalArrangement = Arrangement.spacedBy(SPACING_DP.dp)
    ) {
        BasicText(
            stringResource(R.string.app_name),
            Modifier.semantics {
                heading()
            },
            style = titleText
        )
        when (val state = session.state) {
            SessionState.Checking -> Status(stringResource(R.string.checking_session))
            SessionState.SignedOut -> {
                Status(stringResource(R.string.signed_out))
                SessionButton(stringResource(R.string.sign_in), onClick = openBrowser)
            }
            SessionState.Browser -> {
                Status(stringResource(R.string.signing_in))
                SessionButton(stringResource(R.string.cancel_sign_in), onClick = session::cancel)
            }
            SessionState.Exchanging -> Status(stringResource(R.string.signing_in))
            SessionState.SigningOut -> Status(stringResource(R.string.signing_out))
            SessionState.SignInFailed -> {
                Status(stringResource(R.string.sign_in_failed))
                SessionButton(stringResource(R.string.retry), onClick = openBrowser)
            }
            SessionState.ReadFailed -> {
                Status(stringResource(R.string.session_read_failed))
                SessionButton(stringResource(R.string.retry)) { session.restore(retry = true) }
                SessionButton(stringResource(R.string.sign_out), onClick = session::signOut)
            }
            is SessionState.SignedIn -> {
                Status(stringResource(R.string.signed_in_as, state.account.email))
                SessionButton(stringResource(R.string.sign_out), onClick = session::signOut)
                VaultScreen(session.vault, openBrowser, prompt)
            }
        }
    }
}

// Compose UI functions use PascalCase.
@Suppress("FunctionNaming")
@Composable
internal fun Status(message: String) {
    BasicText(message, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, style = bodyText)
}

// Compose UI functions use PascalCase.
@Suppress("FunctionNaming")
@Composable
internal fun SessionButton(label: String, enabled: Boolean = true, onClick: () -> Unit) {
    Box(
        modifier = Modifier
            .sizeIn(minWidth = BUTTON_TARGET_DP.dp, minHeight = BUTTON_TARGET_DP.dp)
            .background(if (enabled) Color.Black else Color.DarkGray)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = SPACING_DP.dp, vertical = (SPACING_DP / 2).dp),
        contentAlignment = Alignment.Center
    ) {
        BasicText(label, style = bodyText.copy(color = Color.White))
    }
}
