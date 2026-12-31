package dev.visomi.stack

import org.json.JSONArray
import org.json.JSONObject

internal class VaultMembership(
    private val crypto: VaultCrypto,
    val target: VaultTarget,
    registry: JSONObject,
    val owner: String,
    anchor: JSONObject
) {
    val key: JSONObject = registry.getJSONObject("key").also(target::requireKey)
    val generation: Int = key.getInt("generation")
    private val log = registry.getJSONObject("membership")
    private val records = log.getJSONArray("records").objects()
    val input = json("log" to log, "pin" to anchor, "ownerId" to owner)
    val history: List<Int> = registry.getJSONArray("history").let { List(it.length(), it::getInt) }
    val head: JSONObject
    val pin: JSONObject
    private val members: JSONObject
    private val removalRequested: Set<String>

    init {
        check(registry.optBoolean("objectBackup"))
        val phase = registry.getString("phase")
        if (phase == "rotating") throw VaultFailure(VaultNotice.RotationRequired)
        check(phase == "ready")
        val active = registry.getJSONArray("devices").objects().filter { it.isNull("revokedAt") }
        removalRequested = active.filter { it.getBoolean("removalRequested") }
            .map { it.getString("id") }.toSet()
        val roster = active.map {
            json(
                "id" to it.getString("id"),
                "ownerId" to it.getString("ownerId"),
                "signing" to it.getString("signing"),
                "encryption" to it.getString("encryption")
            )
        }
        val proof = json(
            "key" to key,
            "membership" to input,
            "roster" to JSONArray(roster)
        )
        head = crypto.obj("membership", proof)
        members = head.getJSONObject("members")
        pin = head.getJSONObject("pin")
        check(!head.getBoolean("rotating") && pin.getInt("epoch") == registry.getInt("epoch"))
    }

    fun requirePin(pin: JSONObject) {
        approvalAt(pin)
    }

    fun challenge(id: String, kind: String, keys: JSONObject): JSONObject {
        val member = members.getJSONObject(id)
        val challenge = member.getJSONObject("challenge")
        check(
            member.getString("memberKind") == kind &&
                sameKeys(challenge.getJSONObject("keys"), keys)
        )
        return challenge
    }

    fun grants(id: String): Map<Int, JSONObject> = buildMap {
        for (record in records) {
            for (grant in deliveries(record.getJSONObject("payload").getJSONObject("change"), id)) {
                put(grant.getJSONObject("binding").getJSONObject("key").getInt("generation"), grant)
            }
        }
    }

    fun requireRecovery(copy: JSONObject, material: ByteArray): JSONObject {
        val recipient = copy.getJSONObject("recipient")
        val signer = copy.getJSONObject("signer")
        val signerId = signer.getString("deviceId")
        val payload = approvalAt(copy.getJSONObject("membership"))
        val change = payload.getJSONObject("change")
        val bound = change.getJSONObject("delivery").getJSONObject("binding")
        val keys = crypto.identity("identity-public", material)
        check(
            change.getString("kind") == "approve" &&
                change.getString("memberKind") == "recovery" &&
                payload.getString("signer") == signerId &&
                signingKey(signerId) == signer.getString("signing") &&
                sameBinding(bound, recipient)
        )
        return challenge(recipient.getString("deviceId"), "recovery", keys)
    }

    fun enrollment(id: String): DeviceEnrollment = deviceEnrollment(
        member = members.has(id),
        previouslyEnrolled = head.getJSONObject("previouslyEnrolled").optBoolean(id),
        removalRequested = id in removalRequested
    )

    private fun approvalAt(pin: JSONObject): JSONObject = records.single {
        it.getString("next") == pin.getString("checkpoint") &&
            it.getJSONObject("payload").getInt("epoch") == pin.getInt("epoch")
    }.getJSONObject("payload")

    private fun signingKey(id: String): String? = records.asSequence()
        .map { it.getJSONObject("payload").getJSONObject("change").optJSONObject("proof") }
        .firstOrNull { it?.optString("deviceId") == id }
        ?.getJSONObject("keys")
        ?.getString("signing")
}

internal enum class DeviceEnrollment {
    New,
    Active,
    Revoked
}

internal fun deviceEnrollment(
    member: Boolean,
    previouslyEnrolled: Boolean,
    removalRequested: Boolean
): DeviceEnrollment = when {
    removalRequested -> throw VaultFailure(VaultNotice.RotationRequired)
    member -> DeviceEnrollment.Active
    previouslyEnrolled -> DeviceEnrollment.Revoked
    else -> DeviceEnrollment.New
}

private fun deliveries(change: JSONObject, id: String): List<JSONObject> = when {
    change.getString("kind") == "rotate" ->
        change.getJSONArray("deliveries").objects()
            .filter { it.getJSONObject("binding").getString("deviceId") == id }
    change.getString("kind") == "approve" &&
        change.getJSONObject("proof").getString("deviceId") == id ->
        listOf(change.getJSONObject("delivery")) +
            change.optJSONArray("history")?.objects().orEmpty()
    else -> emptyList()
}

private fun sameKeys(left: JSONObject, right: JSONObject): Boolean =
    left.getString("signing") == right.getString("signing") &&
        left.getString("encryption") == right.getString("encryption")

private fun sameBinding(left: JSONObject, right: JSONObject): Boolean {
    // The recovered key scope was authenticated by the copy and verified against this vault.
    val fields = listOf(
        "ownerId",
        "deviceId",
        "requestId",
        "challenge",
        "fingerprint",
        "encryption"
    )
    val generation = right.getJSONObject("key").getInt("generation")
    return fields.all { left.getString(it) == right.getString(it) } &&
        left.getJSONObject("key").getInt("generation") == generation
}
