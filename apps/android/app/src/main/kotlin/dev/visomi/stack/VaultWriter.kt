package dev.visomi.stack

import org.json.JSONArray
import org.json.JSONObject

internal class VaultWriter(private val crypto: VaultCrypto, private val replica: VaultReplica) {
    private var revision = currentRevision
    private var attempted: String? = null

    private val currentRevision: Int
        get() = replica.unit?.getInt("revision") ?: 0

    fun save(http: VaultHttp, note: String, keepMine: Boolean) {
        refresh(http)
        val prior = acknowledgeSeen()
        val expected = expectedRevision(revision, currentRevision, keepMine, needsRebase())
        if (prior != null && prior == note && currentRevision == revision) return

        val write = retry(note) ?: prepare(note, expected)
        val request = JSONObject(write.toString()).put("protocols", JSONArray(listOf(1)))
        val receipt = http.call("${replica.target.path}/sync/push", request)
        check(receipt.getInt("protocol") == 1)
        replica.pull(http)
        if (needsRebase()) throw VaultFailure(VaultNotice.Conflict)
        val pending = replica.state.optJSONObject("pending")
        check(pending?.getBoolean("seen") == true)
        acknowledgeSeen()
        expectedRevision(revision, currentRevision, false)
    }

    fun latest(http: VaultHttp): String {
        refresh(http)
        val note = replica.note()
        replica.discardPending()
        attempted = null
        revision = currentRevision
        return note
    }

    private fun refresh(http: VaultHttp) {
        replica.refresh(http)
        replica.pull(http)
    }

    private fun needsRebase(): Boolean =
        replica.state.optJSONObject("pending")?.getBoolean("needsRebase") == true

    private fun acknowledgeSeen(): String? {
        val pending = replica.state.optJSONObject("pending")
            ?.takeIf { it.getBoolean("seen") && !it.getBoolean("needsRebase") }
            ?: return null
        val write = pending.getJSONObject("write")
        replica.transition("acknowledge", "operationId" to write.getString("operationId"))
        revision = write.getInt("expectedRevision") + 1
        return attempted.also { attempted = null }
    }

    private fun retry(note: String): JSONObject? {
        val pending = replica.state.optJSONObject("pending") ?: return null
        val write = pending.getJSONObject("write")
        val authorization = write.getJSONObject("authorization")
        val pin = replica.state.getJSONObject("writerPin")
        val samePosition = sameHead(write.getJSONObject("head"), pin) &&
            authorization.getInt("epoch") == pin.getInt("epoch") &&
            authorization.getJSONObject("key").getInt("generation") == pin.getInt("generation")
        return if (attempted == note && samePosition && !pending.getBoolean("needsRebase")) {
            write
        } else {
            replica.discardPending()
            null
        }
    }

    private fun prepare(note: String, expected: Int): JSONObject {
        val target = replica.target
        val state = replica.state
        val pin = state.getJSONObject("writerPin")
        val head = syncHead(pin)
        val generation = pin.getInt("generation")
        val context = json(
            "key" to target.key(generation),
            "target" to target.scope,
            "objectId" to target.objectId,
            "schemaVersion" to 1,
            "revision" to expected + 1,
            "kind" to "record",
            "previousCheckpoint" to head.get("checkpoint")
        )
        val envelope = note.toByteArray(Charsets.UTF_8).useBytes {
            replica.device.reserve(generation, state.getInt("writerAccepted"))
            crypto.obj(
                "seal",
                json(
                    "key" to replica.dataKey(generation).wire(),
                    "context" to context,
                    "plaintext" to it.wire()
                )
            )
        }
        val id = crypto.operationId()
        val write = json(
            "protocol" to 1,
            "operationId" to id,
            "expectedRevision" to expected,
            "head" to head,
            "envelope" to envelope
        )
        val argument = json("write" to write, "action" to replica.action(id))
        val signed = crypto.identity("sign-write", replica.device.material, argument)
        replica.transition("enqueue", "write" to signed)
        attempted = note
        return signed
    }
}

internal fun expectedRevision(
    displayed: Int,
    current: Int,
    keepMine: Boolean,
    requiresRebase: Boolean = false
): Int {
    if (!keepMine && (requiresRebase || displayed != current)) {
        throw VaultFailure(VaultNotice.Conflict)
    }
    return current
}
