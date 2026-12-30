package dev.visomi.stack

import java.net.SocketTimeoutException
import java.net.UnknownHostException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class VaultProtocolTest {
    @Test
    fun requiresAnExplicitChoiceWhenTheNoteRevisionChanges() {
        assertEquals(4, expectedRevision(4, 4, keepMine = false))
        val error = assertThrows(VaultFailure::class.java) {
            expectedRevision(4, 5, keepMine = false)
        }
        assertEquals(VaultNotice.Conflict, error.notice)
        assertEquals(5, expectedRevision(4, 5, keepMine = true))
    }

    @Test
    fun requiresAnExplicitChoiceWhenAReplacementCheckpointInvalidatesThePendingWrite() {
        val error = assertThrows(VaultFailure::class.java) {
            expectedRevision(4, 4, keepMine = false, requiresRebase = true)
        }
        assertEquals(VaultNotice.Conflict, error.notice)
        assertEquals(4, expectedRevision(4, 4, keepMine = true, requiresRebase = true))
    }

    @Test
    fun enrollmentDistinguishesNewActiveAndRevokedDevices() {
        assertEquals(
            DeviceEnrollment.New,
            deviceEnrollment(member = false, previouslyEnrolled = false, removalRequested = false)
        )
        assertEquals(
            DeviceEnrollment.Active,
            deviceEnrollment(member = true, previouslyEnrolled = true, removalRequested = false)
        )
        assertEquals(
            DeviceEnrollment.Revoked,
            deviceEnrollment(member = false, previouslyEnrolled = true, removalRequested = false)
        )
    }

    @Test
    fun removalRequestedRequiresRotationInsteadOfEnrollment() {
        val error = assertThrows(VaultFailure::class.java) {
            deviceEnrollment(member = true, previouslyEnrolled = true, removalRequested = true)
        }
        assertEquals(VaultNotice.RotationRequired, error.notice)
    }

    @Test
    fun distinguishesAuthenticationConnectionAndConflictFailures() {
        assertEquals(VaultNotice.SessionExpired, vaultNotice(HttpFailure(401, "unauthenticated")))
        assertEquals(
            VaultNotice.VerifySession,
            vaultNotice(HttpFailure(401, "reauthentication_required"))
        )
        assertEquals(VaultNotice.SessionExpired, vaultNotice(HttpFailure(403, "csrf_invalid")))
        assertEquals(VaultNotice.Offline, vaultNotice(UnknownHostException()))
        assertEquals(VaultNotice.Offline, vaultNotice(SocketTimeoutException()))
        assertEquals(VaultNotice.Conflict, vaultNotice(HttpFailure(409, "revision_conflict")))
        assertEquals(VaultNotice.Conflict, vaultNotice(HttpFailure(409, "sync_conflict")))
        assertEquals(
            VaultNotice.RotationRequired,
            vaultNotice(HttpFailure(409, "rotation_required"))
        )
        assertEquals(
            VaultNotice.WordsRejected,
            vaultNotice(VaultFailure(VaultNotice.WordsRejected))
        )
    }
}
