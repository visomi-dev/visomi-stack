package dev.visomi.stack

import androidx.credentials.exceptions.CreateCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialUnsupportedException
import androidx.credentials.exceptions.NoCredentialException
import java.net.SocketTimeoutException
import java.util.concurrent.CancellationException
import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeoutException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class VaultPasskeyTest {
    @Test
    fun offersSetupAndRemovalOnlyWhileOpen() {
        assertTrue(VaultAccess.Add.available(opened = true, configured = false, busy = false))
        assertFalse(VaultAccess.Add.available(opened = true, configured = true, busy = false))
        assertTrue(VaultAccess.Remove.available(opened = true, configured = true, busy = false))
        assertFalse(VaultAccess.Remove.available(opened = false, configured = true, busy = false))
    }

    @Test
    fun wordsRemainAvailableWithOrWithoutAPasskey() {
        assertTrue(VaultAccess.Words.available(opened = false, configured = false, busy = false))
        assertTrue(VaultAccess.Words.available(opened = false, configured = true, busy = false))
        assertTrue(VaultAccess.Passkey.available(opened = false, configured = true, busy = false))
        assertFalse(VaultAccess.Passkey.available(opened = false, configured = false, busy = false))
    }

    @Test
    fun anotherSheetCannotStartWhileUnlockOrSetupIsRunning() {
        for (action in VaultAccess.entries) {
            assertFalse(
                action.available(opened = action.requiresOpen, configured = true, busy = true)
            )
        }
    }

    @Test
    fun discardsAResultAfterItsDeadlineOrAfterLock() {
        val lifetime = VaultLifetime()
        val pending = lifetime.ticket
        assertTrue(lifetime.isCurrent(pending))
        assertFalse(lifetime.isCurrent(pending, beforeDeadline = false))
        lifetime.advance()
        assertFalse(lifetime.isCurrent(pending))
        assertTrue(lifetime.isCurrent(lifetime.ticket))
    }

    @Test
    fun requiresTheAndroidOriginAndAnAcceptedSigningCertificate() {
        val fingerprint = "A".repeat(43)
        val expected = "android:apk-key-hash:$fingerprint"
        assertTrue(matchesApkOrigin(expected) { it == fingerprint })
        assertFalse(matchesApkOrigin(expected) { false })
        assertFalse(matchesApkOrigin("https://vault.example.test") { true })
        assertFalse(matchesApkOrigin("$expected=") { true })
    }

    @Test
    fun distinguishesCancellationMissingProviderAndAssociationFailures() {
        val failures = listOf(
            CancellationException() to VaultNotice.PasskeyCancelled,
            TimeoutException() to VaultNotice.PasskeyCancelled,
            CreateCredentialCancellationException() to VaultNotice.PasskeyCancelled,
            GetCredentialCancellationException() to VaultNotice.PasskeyCancelled,
            NoCredentialException() to VaultNotice.PasskeyMissing,
            ExecutionException(NoCredentialException()) to VaultNotice.PasskeyMissing,
            ExecutionException(TimeoutException()) to VaultNotice.Unavailable,
            GetCredentialUnsupportedException() to VaultNotice.PasskeyUnsupported,
            SecurityException() to VaultNotice.PasskeyAssociation
        )
        for ((error, notice) in failures) assertEquals(notice, promptNotice(error))
    }

    @Test
    fun preservesOfflineAndExpiredSessionNotices() {
        assertEquals(VaultNotice.Offline, vaultNotice(SocketTimeoutException()))
        assertEquals(VaultNotice.SessionExpired, vaultNotice(HttpFailure(401, "unauthenticated")))
        assertEquals(
            VaultNotice.PasskeyAssociation,
            vaultNotice(HttpFailure(400, "passkey_invalid"))
        )
    }
}
