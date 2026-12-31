package dev.visomi.stack

import android.util.Base64
import androidx.annotation.StringRes
import java.io.IOException
import java.net.HttpURLConnection
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import org.json.JSONArray
import org.json.JSONObject
import vaultbridge.Vaultbridge

private const val VAULT_API = "/api/example/vault"
private const val VAULT_RESPONSE_BYTES = 72 * 1024 * 1024
private const val BASE64_FLAGS = Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING
private const val RATE_LIMITED = 429
private const val PRODUCT = "visomi-stack"
private const val DOMAIN = "private-resources"

internal enum class VaultNotice(@get:StringRes val message: Int) {
    WordsRejected(R.string.vault_words_rejected),
    SessionExpired(R.string.vault_session_expired),
    VerifySession(R.string.vault_verify_session),
    Offline(R.string.vault_offline),
    Conflict(R.string.vault_conflict),
    RateLimited(R.string.vault_rate_limited),
    NoVault(R.string.vault_no_existing),
    Saved(R.string.vault_saved),
    InactivityLocked(R.string.vault_inactivity_locked),
    InactivitySaveUnconfirmed(R.string.vault_inactivity_save_unconfirmed),
    RotationRequired(R.string.vault_rotation_required),
    Unavailable(R.string.vault_unavailable),
    PasskeyUnsupported(R.string.vault_passkey_unsupported),
    PasskeyCancelled(R.string.vault_passkey_cancelled),
    PasskeyMissing(R.string.vault_passkey_missing),
    PasskeyAssociation(R.string.vault_passkey_association),
    PasskeyAdded(R.string.vault_passkey_added),
    PasskeyRemoved(R.string.vault_passkey_removed)
}

internal class VaultFailure(val notice: VaultNotice) : IOException("Vault operation failed")

internal fun vaultNotice(error: Exception): VaultNotice = when (error) {
    is VaultFailure -> error.notice
    is HttpFailure -> httpVaultNotice(error)
    is UnknownHostException, is SocketException, is SocketTimeoutException -> VaultNotice.Offline
    else -> VaultNotice.Unavailable
}

private fun httpVaultNotice(error: HttpFailure): VaultNotice = when {
    error.code == "reauthentication_required" -> VaultNotice.VerifySession
    error.status == HttpURLConnection.HTTP_UNAUTHORIZED -> VaultNotice.SessionExpired
    error.code == "csrf_invalid" -> VaultNotice.SessionExpired
    error.code == "passkey_invalid" -> VaultNotice.PasskeyAssociation
    error.code == "key_scope_uninitialized" -> VaultNotice.NoVault
    error.code == "rotation_required" || error.code == "nonce_budget_exhausted" ->
        VaultNotice.RotationRequired
    error.code in conflictCodes -> VaultNotice.Conflict
    error.status == RATE_LIMITED -> VaultNotice.RateLimited
    else -> VaultNotice.Unavailable
}

private val conflictCodes = setOf(
    "sync_conflict",
    "revision_conflict",
    "idempotency_conflict",
    "device_state_conflict",
    "operation_expired"
)

internal class VaultHttp(
    private val api: SessionApi,
    private val cookies: SessionCookies,
    val origin: String,
    owner: String,
    val current: () -> Unit
) {
    val csrf: String

    init {
        current()
        val (account, proof) = api.authenticated(cookies)
        if (account.id != owner) throw VaultFailure(VaultNotice.SessionExpired)
        csrf = proof
    }

    fun passkey(path: String, body: JSONObject): JSONObject {
        current()
        val result = api.request("/api/auth/passkeys/vault$path", cookies, body, csrf)
        current()
        return result
    }

    fun call(path: String, body: JSONObject? = null): JSONObject {
        current()
        val result = api.request(
            VAULT_API + path,
            cookies,
            body,
            csrf,
            responseLimit = VAULT_RESPONSE_BYTES
        )
        current()
        return result
    }
}

internal data class VaultTarget(val tenant: String, val scopeId: String, val objectId: String) {
    init {
        check(listOf(tenant, scopeId, objectId).all(uuidPattern::matches))
    }

    val path = "/tenants/$tenant/scopes/$scopeId/domains/$DOMAIN"
    val scope: JSONObject
        get() = json(
            "kind" to "resource",
            "tenantId" to tenant,
            "groupId" to JSONObject.NULL,
            "resourceId" to scopeId
        )

    fun key(generation: Int): JSONObject = json(
        "product" to PRODUCT,
        "domain" to DOMAIN,
        "scope" to scope,
        "generation" to generation
    )

    fun requireKey(key: JSONObject) {
        val remoteScope = key.getJSONObject("scope")
        check(
            key.getString("product") == PRODUCT &&
                key.getString("domain") == DOMAIN &&
                remoteScope.getString("kind") == "resource" &&
                remoteScope.getString("tenantId") == tenant &&
                remoteScope.getString("resourceId") == scopeId &&
                remoteScope.has("groupId") &&
                remoteScope.isNull("groupId")
        )
    }
}

internal val uuidPattern = Regex("[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}")

internal class VaultCrypto : AutoCloseable {
    private val session = Vaultbridge.newSession()

    fun bytes(operation: String, argument: JSONObject = JSONObject()): ByteArray =
        argument.toString().toByteArray(Charsets.UTF_8).useBytes {
            val result = session.invoke(operation, it)
            val delivered = result.data ?: byteArrayOf()
            val data = if (operation == "passkey-assertion") {
                try {
                    delivered.copyOf()
                } finally {
                    delivered.fill(0)
                    result.clear()
                }
            } else {
                delivered
            }
            if (result.code.isNotEmpty()) {
                data.fill(0)
                val notice = when (result.code) {
                    "recovery-required" -> if (operation == "open-recovery") {
                        VaultNotice.WordsRejected
                    } else {
                        VaultNotice.Unavailable
                    }
                    "revision-conflict" -> VaultNotice.Conflict
                    "passkey-prf-unavailable" -> VaultNotice.PasskeyUnsupported
                    "context-mismatch" -> if (operation.startsWith("passkey-")) {
                        VaultNotice.PasskeyAssociation
                    } else {
                        VaultNotice.Unavailable
                    }
                    else -> VaultNotice.Unavailable
                }
                throw VaultFailure(notice)
            }
            data
        }

    fun obj(operation: String, argument: JSONObject = JSONObject()): JSONObject =
        bytes(operation, argument).useBytes { JSONObject(it.toString(Charsets.UTF_8)) }

    fun identity(operation: String, material: ByteArray, argument: JSONObject? = null): JSONObject =
        obj(operation, json("material" to material.wire(), "argument" to argument))

    fun operationId(): String = bytes(
        "new-operation",
        json("unixMillis" to System.currentTimeMillis())
    ).useBytes { it.toString(Charsets.UTF_8).removeSurrounding("\"") }

    override fun close() = session.close()
}

internal fun json(vararg entries: Pair<String, Any?>): JSONObject =
    JSONObject().apply { entries.forEach { (name, value) -> put(name, value) } }

internal fun JSONArray.objects(): List<JSONObject> = List(length(), ::getJSONObject)

internal fun ByteArray.wire(): String = Base64.encodeToString(this, BASE64_FLAGS)

internal fun String.wireBytes(): ByteArray = Base64.decode(this, BASE64_FLAGS)
