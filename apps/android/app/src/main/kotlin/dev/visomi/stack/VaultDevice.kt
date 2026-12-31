package dev.visomi.stack

import android.content.Context
import java.util.UUID
import org.json.JSONObject

private const val VAULT_FILE_BYTES = 72 * 1024 * 1024
private const val LOCAL_ENCRYPTION_LIMIT = 1 shl 20

/** Keystore custody and the last verified positions for one account and workspace. */
internal class VaultDevice private constructor(
    private val store: SessionStore,
    private var state: JSONObject,
    material: ByteArray,
    private var staged: Boolean = false
) : AutoCloseable {
    var material: ByteArray = material
        private set
    val id: String
        get() = state.getString("deviceId")
    val pin: JSONObject?
        get() = state.optJSONObject("membershipPin")
    val replica: JSONObject?
        get() = state.optJSONObject("replica")
    val passkey: JSONObject?
        get() = state.optJSONObject("passkey")
    val replacement: JSONObject?
        get() = state.optJSONObject("replacement")

    fun unlockMaterial(opened: ByteArray) {
        material.fill(0)
        material = opened
    }

    fun replaceIdentity(crypto: VaultCrypto) {
        val id = UUID.randomUUID().toString()
        val replacement = crypto.bytes("identity-new")
        state.put("deviceId", id)
        unlockMaterial(replacement)
    }

    fun setPasskey(wrapped: JSONObject?) {
        check(material.isNotEmpty() && !staged)
        val next = copyState(state)
        next.put("passkey", wrapped)
        next.remove("replacement")
        persist(next)
        state = next
    }

    fun stageReplacement(pending: JSONObject) {
        check(passkey != null && !staged)
        val next = copyState(state).put("replacement", pending)
        persist(next)
        state = next
    }

    fun replacementDevice(id: String, identity: ByteArray): VaultDevice {
        check(passkey != null && uuidPattern.matches(id))
        val next = copyState(state).put("deviceId", id)
        next.remove("passkey")
        next.remove("replacement")
        return VaultDevice(store, next, identity, staged = true)
    }

    fun commit() {
        if (staged) {
            persist()
            staged = false
        }
    }

    fun remember(pin: JSONObject, replica: JSONObject? = this.replica) {
        state.put("membershipPin", pin)
        state.put("replica", replica)
        if (!staged) persist()
    }

    fun reserve(generation: Int, accepted: Int) {
        val used = if (state.optInt("generation") == generation) state.getInt("used") else 0
        val next = maxOf(used, accepted) + 1L
        check(accepted >= 0 && !staged)
        if (next > LOCAL_ENCRYPTION_LIMIT) throw VaultFailure(VaultNotice.RotationRequired)
        state.put("generation", generation)
        state.put("used", next)
        persist()
    }

    private fun persist(next: JSONObject = state) {
        if (!next.has("passkey")) {
            check(material.isNotEmpty())
            next.put("material", material.wire())
        }
        try {
            next.toString().toByteArray(Charsets.UTF_8).useBytes(store::save)
        } finally {
            next.remove("material")
        }
    }

    override fun close() = material.fill(0)

    companion object {
        fun load(
            context: Context,
            origin: String,
            owner: String,
            target: VaultTarget
        ): VaultDevice? {
            val store = vaultStore(context, origin, owner, target)
            return store.readIfPresent()?.useBytes {
                val state = JSONObject(it.toString(Charsets.UTF_8))
                check(uuidPattern.matches(state.getString("deviceId")))
                val material = if (state.has("passkey")) {
                    check(state.optJSONObject("passkey") != null && !state.has("material"))
                    byteArrayOf()
                } else {
                    (state.remove("material") as String).wireBytes()
                }
                VaultDevice(store, state, material)
            }
        }

        fun create(
            context: Context,
            origin: String,
            owner: String,
            target: VaultTarget,
            crypto: VaultCrypto
        ): VaultDevice {
            val store = vaultStore(context, origin, owner, target)
            val state = json("deviceId" to UUID.randomUUID().toString())
            return VaultDevice(store, state, crypto.bytes("identity-new"))
        }
    }
}

private fun copyState(state: JSONObject): JSONObject =
    JSONObject(state, state.keys().asSequence().toList().toTypedArray())

private fun vaultStore(
    context: Context,
    origin: String,
    owner: String,
    target: VaultTarget
): SessionStore {
    check(uuidPattern.matches(owner))
    val name = "native-vault-$owner-${target.tenant}-${target.scopeId}"
    return SessionStore(
        context,
        name,
        "visomi.android.$name",
        "visomi.android.vault.v1\n$origin\n$name",
        VAULT_FILE_BYTES
    )
}
