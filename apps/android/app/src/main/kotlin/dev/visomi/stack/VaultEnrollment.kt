package dev.visomi.stack

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

internal class VaultEnrollment(
    private val app: Context,
    private val crypto: VaultCrypto,
    private val target: VaultTarget,
    private val owner: String
) {
    fun open(http: VaultHttp, words: String): VaultReplica {
        http.call("/recovery-authentication")
        val copies = http.call("${target.path}/recovery-copies", JSONObject())
            .getJSONArray("copies")
        val (copy, recovery) = recover(http.origin, words, copies.objects())
        return recovery.useBytes { material ->
            val recoveryPin = copy.getJSONObject("membership")
            val registry = roster(http)
            val membership = VaultMembership(crypto, target, registry, owner, recoveryPin)
            val challenge = membership.requireRecovery(copy, material)
            val device = VaultDevice.loadOrCreate(app, http, owner, target, crypto)
            val replica = VaultReplica(crypto, target, owner, device)
            var opened = false
            try {
                device.pin?.let(membership::requirePin)
                val enrollment = membership.enrollment(device.id)
                if (enrollment == DeviceEnrollment.Revoked) device.replaceIdentity(crypto)
                if (enrollment == DeviceEnrollment.Active) {
                    replica.install(membership)
                } else {
                    val approval = approve(http, membership, device, challenge, material)
                    replica.refresh(http, approval)
                }
                replica.pull(http)
                opened = true
                replica
            } finally {
                if (!opened) replica.close()
            }
        }
    }

    private fun roster(http: VaultHttp): JSONObject = http.call("${target.path}/devices")

    // Only the bridge's controlled recovery rejection allows trying the next copy.
    @Suppress("SwallowedException")
    private fun recover(
        origin: String,
        words: String,
        copies: List<JSONObject>
    ): Pair<JSONObject, ByteArray> {
        val key = target.key(1)
        for (copy in copies.sortedByDescending { it.getJSONObject("membership").getInt("epoch") }) {
            try {
                return copy to crypto.bytes(
                    "open-recovery",
                    json(
                        "copy" to copy,
                        "key" to key,
                        "origin" to origin,
                        "ownerId" to owner,
                        "passphrase" to words
                    )
                )
            } catch (error: VaultFailure) {
                if (error.notice != VaultNotice.WordsRejected) throw error
            }
        }
        throw VaultFailure(VaultNotice.WordsRejected)
    }

    private fun approve(
        http: VaultHttp,
        membership: VaultMembership,
        device: VaultDevice,
        recoveryChallenge: JSONObject,
        recovery: ByteArray
    ): JSONObject {
        val keys = crypto.identity("identity-public", device.material)
        val request = json("deviceId" to device.id, "keys" to keys)
        val challenge = http.call("${target.path}/devices/request", request)
        check(
            challenge.getString("ownerId") == owner &&
                challenge.getString("deviceId") == device.id
        )
        val proof = crypto.identity("prove", device.material, challenge)
        val grants = membership.grants(recoveryChallenge.getString("deviceId"))
        val history = membership.history.map { generation ->
            transfer(
                recovery,
                recoveryChallenge,
                challenge,
                target.key(generation),
                grants.getValue(generation)
            )
        }
        val delivery = transfer(
            recovery,
            recoveryChallenge,
            challenge,
            membership.key,
            grants.getValue(membership.generation)
        )
        val change = json(
            "kind" to "approve",
            "memberKind" to "device",
            "proof" to proof,
            "delivery" to delivery,
            "history" to history.takeIf { it.isNotEmpty() }?.let { JSONArray(it) }
        )
        val record = signApproval(
            membership,
            recovery,
            recoveryChallenge.getString("deviceId"),
            change
        )

        // Keep the same identity if the server commits approval and the response is lost.
        device.remember(membership.pin)
        http.call("${target.path}/devices/approve", record)
        return json(
            "epoch" to record.getJSONObject("payload").getInt("epoch"),
            "checkpoint" to record.getString("next")
        )
    }

    private fun signApproval(
        membership: VaultMembership,
        recovery: ByteArray,
        signer: String,
        change: JSONObject
    ): JSONObject {
        val pin = membership.pin
        val payload = json(
            "ownerId" to owner,
            "signer" to signer,
            "key" to membership.key,
            "epoch" to pin.getInt("epoch") + 1,
            "previous" to pin.getString("checkpoint"),
            "change" to change
        )
        return crypto.identity(
            "sign-membership",
            recovery,
            json("payload" to payload, "prior" to membership.head)
        )
    }

    private fun transfer(
        material: ByteArray,
        from: JSONObject,
        to: JSONObject,
        key: JSONObject,
        grant: JSONObject
    ): JSONObject = openGrant(crypto, material, from, key, grant).useBytes {
        val binding = crypto.obj("recipient", json("challenge" to to, "key" to key))
        crypto.obj("seal-delivery", json("binding" to binding, "dek" to it.wire()))
    }
}

internal fun openGrant(
    crypto: VaultCrypto,
    material: ByteArray,
    challenge: JSONObject,
    key: JSONObject,
    grant: JSONObject
): ByteArray {
    val binding = crypto.obj("recipient", json("challenge" to challenge, "key" to key))
    return crypto.bytes(
        "identity-open-delivery",
        json(
            "material" to material.wire(),
            "argument" to json("binding" to binding, "delivery" to grant)
        )
    )
}
