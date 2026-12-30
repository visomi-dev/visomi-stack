package dev.visomi.stack

import android.content.Context
import java.util.UUID
import org.json.JSONObject

private const val VAULT_FILE_BYTES = 72 * 1024 * 1024
private const val LOCAL_ENCRYPTION_LIMIT = 1 shl 20

/** Keystore custody and the last verified positions for one account and workspace. */
internal class VaultDevice private constructor(
    private val store: SessionStore,
    private val state: JSONObject,
    material: ByteArray
) : AutoCloseable {
    var material: ByteArray = material
        private set
    val id: String
        get() = state.getString("deviceId")
    val pin: JSONObject?
        get() = state.optJSONObject("membershipPin")
    val replica: JSONObject?
        get() = state.optJSONObject("replica")

    fun replaceIdentity(crypto: VaultCrypto) {
        val id = UUID.randomUUID().toString()
        val replacement = crypto.bytes("identity-new")
        // Keep the verified replica, membership pin and key-use count.
        state.put("deviceId", id)
        material.fill(0)
        material = replacement
    }

    fun remember(pin: JSONObject, replica: JSONObject? = this.replica) {
        state.put("membershipPin", pin)
        state.put("replica", replica)
        persist()
    }

    fun reserve(generation: Int, accepted: Int) {
        val used = if (state.optInt("generation") == generation) state.getInt("used") else 0
        val next = maxOf(used, accepted) + 1L
        check(accepted >= 0)
        if (next > LOCAL_ENCRYPTION_LIMIT) throw VaultFailure(VaultNotice.RotationRequired)
        state.put("generation", generation)
        state.put("used", next)
        persist()
    }

    fun persist() {
        state.put("material", material.wire())
        try {
            state.toString().toByteArray(Charsets.UTF_8).useBytes(store::save)
        } finally {
            state.remove("material")
        }
    }

    override fun close() = material.fill(0)

    companion object {
        fun loadOrCreate(
            context: Context,
            http: VaultHttp,
            owner: String,
            target: VaultTarget,
            crypto: VaultCrypto
        ): VaultDevice {
            check(uuidPattern.matches(owner))
            val name = "native-vault-$owner-${target.tenant}-${target.scopeId}"
            val store = SessionStore(
                context,
                name,
                "visomi.android.$name",
                "visomi.android.vault.v1\n${http.origin}\n$name",
                VAULT_FILE_BYTES
            )
            if (store.exists()) return read(store)

            val state = json("deviceId" to UUID.randomUUID().toString())
            return VaultDevice(store, state, crypto.bytes("identity-new"))
        }

        private fun read(store: SessionStore): VaultDevice = store.read().useBytes {
            val state = JSONObject(it.toString(Charsets.UTF_8))
            check(uuidPattern.matches(state.getString("deviceId")))
            val material = (state.remove("material") as String).wireBytes()
            VaultDevice(store, state, material)
        }
    }
}
