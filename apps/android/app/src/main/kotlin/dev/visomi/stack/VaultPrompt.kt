package dev.visomi.stack

import android.app.Activity
import android.os.CancellationSignal
import androidx.credentials.CreateCredentialResponse
import androidx.credentials.CreatePublicKeyCredentialRequest
import androidx.credentials.CreatePublicKeyCredentialResponse
import androidx.credentials.CredentialManager
import androidx.credentials.CredentialManagerCallback
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetCredentialResponse
import androidx.credentials.GetPublicKeyCredentialOption
import androidx.credentials.PublicKeyCredential
import androidx.credentials.exceptions.CreateCredentialCancellationException
import androidx.credentials.exceptions.CreateCredentialException
import androidx.credentials.exceptions.CreateCredentialNoCreateOptionException
import androidx.credentials.exceptions.CreateCredentialProviderConfigurationException
import androidx.credentials.exceptions.CreateCredentialUnsupportedException
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.GetCredentialProviderConfigurationException
import androidx.credentials.exceptions.GetCredentialUnsupportedException
import androidx.credentials.exceptions.NoCredentialException
import androidx.credentials.exceptions.domerrors.SecurityError
import androidx.credentials.exceptions.publickeycredential.CreatePublicKeyCredentialDomException
import androidx.credentials.exceptions.publickeycredential.GetPublicKeyCredentialDomException
import java.util.concurrent.CancellationException
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executor
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicReference

private const val SHEET_SECONDS = 60L

internal class VaultPrompt(private val activity: Activity) {
    private val manager = CredentialManager.create(activity)
    private val signal = CancellationSignal()
    private val pending = AtomicReference<CompletableFuture<String>?>()
    private val callbackExecutor = Executor { it.run() }

    fun create(options: String): String = ask<CreateCredentialResponse, CreateCredentialException>(
        read = { (it as? CreatePublicKeyCredentialResponse)?.registrationResponseJson }
    ) { callback ->
        manager.createCredentialAsync(
            activity,
            CreatePublicKeyCredentialRequest(options),
            signal,
            callbackExecutor,
            callback
        )
    }

    fun get(options: String): String = ask<GetCredentialResponse, GetCredentialException>(
        read = { (it.credential as? PublicKeyCredential)?.authenticationResponseJson }
    ) { callback ->
        val request = GetCredentialRequest(listOf(GetPublicKeyCredentialOption(options)))
        manager.getCredentialAsync(activity, request, signal, callbackExecutor, callback)
    }

    fun cancel() {
        pending.get()?.cancel(false)
        signal.cancel()
    }

    private fun <T : Any, E : Exception> ask(
        read: (T) -> String?,
        launch: (CredentialManagerCallback<T, E>) -> Unit
    ): String {
        val answer = CompletableFuture<String>()
        pending.set(answer)
        activity.runOnUiThread {
            if (signal.isCanceled || activity.isFinishing || activity.isDestroyed) {
                answer.cancel(false)
            } else {
                start(answer, read, launch)
            }
        }
        val result: Result<String> = try {
            Result.success(answer.get(SHEET_SECONDS, TimeUnit.SECONDS))
        } catch (error: CancellationException) {
            Result.failure(error)
        } catch (error: TimeoutException) {
            cancel()
            Result.failure(error)
        } catch (error: ExecutionException) {
            Result.failure(error)
        } finally {
            pending.compareAndSet(answer, null)
        }
        return result.getOrElse { throw VaultFailure(promptNotice(it)) }
    }

    private fun <T : Any, E : Exception> start(
        answer: CompletableFuture<String>,
        read: (T) -> String?,
        launch: (CredentialManagerCallback<T, E>) -> Unit
    ) {
        try {
            launch(object : CredentialManagerCallback<T, E> {
                override fun onResult(result: T) {
                    val data = read(result)
                    if (signal.isCanceled || activity.isFinishing || activity.isDestroyed) {
                        answer.cancel(false)
                    } else if (data == null) {
                        answer.completeExceptionally(VaultFailure(VaultNotice.PasskeyMissing))
                    } else {
                        answer.complete(data)
                    }
                }

                override fun onError(e: E) {
                    answer.completeExceptionally(e)
                }
            })
        } catch (error: SecurityException) {
            answer.completeExceptionally(error)
        } catch (error: IllegalArgumentException) {
            answer.completeExceptionally(error)
        } catch (error: IllegalStateException) {
            answer.completeExceptionally(error)
        }
    }
}

internal fun promptNotice(error: Throwable?): VaultNotice {
    if (error is CancellationException || error is TimeoutException) {
        return VaultNotice.PasskeyCancelled
    }
    return when (val failure = (error as? ExecutionException)?.cause ?: error) {
        is VaultFailure -> failure.notice
        is CreateCredentialCancellationException,
        is GetCredentialCancellationException -> VaultNotice.PasskeyCancelled
        is NoCredentialException,
        is CreateCredentialNoCreateOptionException -> VaultNotice.PasskeyMissing
        is CreateCredentialProviderConfigurationException,
        is GetCredentialProviderConfigurationException,
        is CreateCredentialUnsupportedException,
        is GetCredentialUnsupportedException -> VaultNotice.PasskeyUnsupported
        is CreatePublicKeyCredentialDomException -> domNotice(failure.domError is SecurityError)
        is GetPublicKeyCredentialDomException -> domNotice(failure.domError is SecurityError)
        is SecurityException -> VaultNotice.PasskeyAssociation
        else -> VaultNotice.Unavailable
    }
}

private fun domNotice(security: Boolean): VaultNotice =
    if (security) VaultNotice.PasskeyAssociation else VaultNotice.Unavailable
