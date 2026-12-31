package dev.visomi.stack

import java.nio.ByteBuffer
import org.json.JSONArray
import org.json.JSONObject

internal class VaultReplica(
    val crypto: VaultCrypto,
    val target: VaultTarget,
    private val owner: String,
    val device: VaultDevice
) : AutoCloseable {
    lateinit var membership: VaultMembership
        private set
    var state: JSONObject = device.replica ?: crypto.obj("replica", json("kind" to "initial"))
        private set
    private val keys = mutableMapOf<Int, ByteArray>()
    val unit: JSONObject?
        get() = state.optJSONObject("units")?.optJSONObject(target.objectId)

    fun refresh(http: VaultHttp, anchor: JSONObject = checkNotNull(device.pin)) {
        install(VaultMembership(crypto, target, http.call("${target.path}/devices"), owner, anchor))
    }

    fun install(verified: VaultMembership) {
        val public = crypto.identity("identity-public", device.material)
        val challenge = verified.challenge(device.id, "device", public)
        val next = mutableMapOf<Int, ByteArray>()
        try {
            for ((generation, grant) in verified.grants(device.id)) {
                next[generation] = openGrant(
                    crypto,
                    device.material,
                    challenge,
                    target.key(generation),
                    grant
                )
            }
            check(next.containsKey(verified.generation))
            device.remember(verified.pin)
            keys.values.forEach { it.fill(0) }
            keys.clear()
            keys.putAll(next)
            membership = verified
            next.clear()
        } finally {
            next.values.forEach { it.fill(0) }
        }
    }

    fun pull(http: VaultHttp) {
        var page = read(http, syncHead(state.getJSONObject("pin")))
        if (page.has("proof")) {
            val recovery = page
            val head = recovery.getJSONObject("proof").getJSONObject("head")
            page = read(http, head)
            apply(page, recovery)
        } else {
            apply(page)
        }
        while (page.getBoolean("more")) {
            page = read(http, syncHead(state.getJSONObject("pin")))
            apply(page)
        }
        // The outbox belongs to the in-memory edit. Persist the authenticated ciphertext only.
        device.remember(membership.pin, replicaWithoutPending(state))
    }

    fun dataKey(generation: Int): ByteArray = keys.getValue(generation)

    fun transition(kind: String, vararg extra: Pair<String, Any?>) {
        state = crypto.obj("replica", replicaArguments(kind, *extra))
    }

    fun discardPending() {
        state = replicaWithoutPending(state)
    }

    override fun close() {
        keys.values.forEach { it.fill(0) }
        keys.clear()
        device.close()
    }

    private fun apply(page: JSONObject, recovery: JSONObject? = null) {
        check(
            page.getInt("generation") == membership.generation &&
                page.getInt("epoch") == membership.pin.getInt("epoch") &&
                page.getString("phase") == "ready"
        )
        val kind = if (recovery == null) "apply" else "recover"
        val result = crypto.obj(
            "replica",
            replicaArguments(
                kind,
                "pages" to JSONArray(listOf(page)),
                "recovery" to recovery,
                "membership" to membership.input,
                "recoveryDeviceId" to device.id
            )
        )
        check(result.getString("error").isEmpty())
        state = result.getJSONObject("state")
    }

    private fun replicaArguments(kind: String, vararg extra: Pair<String, Any?>): JSONObject {
        val dataKeys = JSONObject()
        keys.forEach { (generation, key) -> dataKeys.put(generation.toString(), key.wire()) }
        val context = json(
            "key" to membership.key,
            "target" to target.scope,
            "minimumEpoch" to membership.pin.getInt("epoch"),
            "dataKeys" to dataKeys
        )
        return json(
            "kind" to kind,
            "context" to context,
            "state" to state,
            "requireWriter" to true,
            *extra
        )
    }
}

private const val SYNC_PAGE_LIMIT = 100

internal fun syncHead(pin: JSONObject): JSONObject =
    json("cursor" to pin.getInt("cursor"), "checkpoint" to pin.get("checkpoint"))

internal fun sameHead(left: JSONObject, right: JSONObject): Boolean =
    left.getInt("cursor") == right.getInt("cursor") &&
        left.get("checkpoint") == right.get("checkpoint")

private fun replicaWithoutPending(state: JSONObject): JSONObject = json(
    "pin" to state.getJSONObject("pin"),
    "units" to state.get("units"),
    "pending" to JSONObject.NULL,
    "writerPin" to state.get("writerPin"),
    "writerAccepted" to state.getInt("writerAccepted")
)

internal fun VaultReplica.note(): String {
    val envelope = unit?.optJSONObject("envelope") ?: return ""
    val context = envelope.getJSONObject("context")
    check(context.getInt("schemaVersion") == 1)
    val kind = context.getString("kind")
    check(kind == "record" || kind == "tombstone")
    return if (kind == "tombstone") {
        ""
    } else {
        val key = dataKey(context.getJSONObject("key").getInt("generation"))
        crypto.bytes(
            "open",
            json("key" to key.wire(), "context" to context, "envelope" to envelope)
        ).useBytes { Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(it)).toString() }
    }
}

internal fun VaultReplica.action(id: String): JSONObject = json(
    "key" to membership.key,
    "target" to target.scope,
    "deviceId" to device.id,
    "operationId" to id,
    "epoch" to membership.pin.getInt("epoch"),
    "action" to "sync"
)

private fun VaultReplica.read(http: VaultHttp, head: JSONObject): JSONObject {
    val request = json(
        "protocols" to JSONArray(listOf(1)),
        "head" to head,
        "limit" to SYNC_PAGE_LIMIT,
        "writerState" to true,
        "signedState" to true
    )
    val argument = json(
        "read" to request,
        "action" to action(crypto.operationId()),
        "csrf" to http.csrf
    )
    val signed = crypto.identity("sign-read", device.material, argument)
    return http.call("${target.path}/sync/pull", signed)
}
