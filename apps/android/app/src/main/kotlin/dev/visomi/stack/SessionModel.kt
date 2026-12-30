package dev.visomi.stack

import android.app.Application
import android.os.Handler
import android.os.Looper
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import java.io.IOException
import java.net.URI
import java.net.URISyntaxException
import java.security.GeneralSecurityException
import java.security.ProviderException
import java.util.concurrent.Executors

internal sealed interface SessionState {
    data object Checking : SessionState
    data object SignedOut : SessionState
    data object Browser : SessionState
    data object Exchanging : SessionState
    data object SigningOut : SessionState
    data object SignInFailed : SessionState
    data object ReadFailed : SessionState
    data class SignedIn(val email: String) : SessionState
}

internal class SessionModel(application: Application) : AndroidViewModel(application) {
    private val origin = BuildConfig.AUTH_ORIGIN
    private val api = SessionApi(origin)
    private val store = SessionStore(application, origin)
    private val requests = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private var pending: BrowserSignIn? = null
    private var started = false

    var state by mutableStateOf<SessionState>(SessionState.Checking)
        private set

    fun restore(retry: Boolean = false) {
        if (started && !retry) return

        started = true
        perform(SessionState.Checking, SessionState.ReadFailed) {
            val cookies = savedCookies()
            val email = cookies?.let(api::read)
            if (email == null) store.clear()
            if (email != null) SessionState.SignedIn(email) else SessionState.SignedOut
        }
    }

    fun signIn(language: String): String {
        val attempt = BrowserSignIn()
        pending = attempt
        state = SessionState.Browser
        return attempt.url(origin, language)
    }

    fun browserFailed() {
        pending = null
        state = SessionState.SignInFailed
    }

    fun cancel() {
        pending = null
        state = SessionState.SignedOut
    }

    fun returned(value: String) {
        val cold = !started
        started = true
        val attempt = pending
        val code = attempt?.let { parseCallback(value)?.let(it::takeCode) }
        when {
            attempt != null && code != null -> exchange(attempt, code)
            cold || state == SessionState.Browser || state == SessionState.SignedOut ->
                browserFailed()
        }
    }

    fun signOut() {
        perform(SessionState.SigningOut, SessionState.SignedOut) {
            val cookies = try {
                savedCookies()
            } finally {
                store.clear()
            }
            cookies?.let(api::logout)
            SessionState.SignedOut
        }
    }

    private fun exchange(attempt: BrowserSignIn, code: String) {
        pending = null
        perform(SessionState.Exchanging, SessionState.SignInFailed) {
            val cookies = SessionCookies(origin)
            val email = api.exchange(attempt, code, cookies)
            val data = cookies.encode() ?: throw IOException("Missing session cookie")
            try {
                store.save(data)
            } finally {
                data.fill(0)
            }
            SessionState.SignedIn(email)
        }
    }

    // Invalid protected data is treated as a signed-out session.
    @Suppress("SwallowedException")
    private fun savedCookies(): SessionCookies? = store.load()?.let { data ->
        try {
            val cookies = SessionCookies(origin).apply { restore(data) }
            cookies.takeIf { it.header(URI(origin)) != null }
        } catch (_: IllegalArgumentException) {
            store.clear()
            null
        } finally {
            data.fill(0)
        }
    }

    override fun onCleared() {
        pending = null
        requests.shutdown()
        super.onCleared()
    }

    // Surface a localized state without disclosing transport or key material.
    @Suppress("SwallowedException")
    private fun perform(working: SessionState, failed: SessionState, work: () -> SessionState) {
        state = working
        requests.execute {
            val next = try {
                work()
            } catch (_: IOException) {
                failed
            } catch (_: GeneralSecurityException) {
                failed
            } catch (_: ProviderException) {
                failed
            }
            main.post {
                if (!requests.isShutdown && state == working) state = next
            }
        }
    }
}

// Malformed callback data is rejected.
@Suppress("SwallowedException")
private fun parseCallback(value: String): URI? = try {
    URI(value)
} catch (_: URISyntaxException) {
    null
}
