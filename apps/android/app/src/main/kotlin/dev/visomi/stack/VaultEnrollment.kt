package dev.visomi.stack

import android.content.Context
import java.util.UUID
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
        val (copy, secret) = recover(http.origin, words, copies.objects())
        return secret.useBytes { material ->
            val recoveryPin = copy.getJSONObject("membership")
            val registry = roster(http)
            val membership = VaultMembership(crypto, target, registry, owner, recoveryPin)
            val recovery = VaultRecovery(membership.requireRecovery(copy, material), material)
            val device = recoveryDevice(http, membership, recovery)
            openReplica(http, membership, device, recovery)
        }
    }

    fun openPasskey(http: VaultHttp, prompt: VaultPrompt): VaultReplica {
        val device = VaultDevice.load(app, http.origin, owner, target)
            ?: throw VaultFailure(VaultNotice.PasskeyMissing)
        return prepareReplica(crypto, target, owner, device) { replica ->
            val pin = checkNotNull(device.pin)
            val membership = VaultMembership(crypto, target, roster(http), owner, pin)
            if (membership.enrollment(device.id) != DeviceEnrollment.Active) {
                throw VaultFailure(VaultNotice.PasskeyMissing)
            }
            val custody = VaultCustody(target, owner, device.id, http.origin, crypto)
            VaultPasskey(app, http, crypto, custody, prompt).open(device)
            replica.install(membership)
            replica.pull(http)
        }
    }

    private fun recoveryDevice(
        http: VaultHttp,
        membership: VaultMembership,
        recovery: VaultRecovery
    ): VaultDevice {
        val stored = VaultDevice.load(app, http.origin, owner, target)
        var keep = false
        return try {
            stored?.pin?.let(membership::requirePin)
            when {
                stored == null -> VaultDevice.create(app, http.origin, owner, target, crypto)
                stored.passkey != null -> {
                    // Detect a requested removal even when the words would replace this identity.
                    membership.enrollment(stored.id)
                    stageReplacement(http, membership, stored, recovery)
                }
                else -> stored.also { keep = true }
            }
        } finally {
            if (!keep) stored?.close()
        }
    }

    private fun stageReplacement(
        http: VaultHttp,
        membership: VaultMembership,
        stored: VaultDevice,
        recovery: VaultRecovery
    ): VaultDevice {
        val previous = stored.replacement
        val pendingId = previous?.getString("deviceId")
        val resume = previous != null && pendingId != null &&
            previous.getString("recoveryId") == recovery.id &&
            membership.enrollment(pendingId) != DeviceEnrollment.Revoked
        val id = if (resume) checkNotNull(pendingId) else UUID.randomUUID().toString()
        check(uuidPattern.matches(id))
        val custody = VaultCustody(target, owner, id, http.origin, crypto)
        val material = if (resume) {
            custody.resume(recovery, checkNotNull(previous))
        } else {
            val fresh = crypto.bytes("identity-new")
            fresh.useBytes {
                http.current()
                stored.stageReplacement(custody.stage(recovery, it))
                it.copyOf()
            }
        }
        return stored.replacementDevice(id, material)
    }

    private fun openReplica(
        http: VaultHttp,
        membership: VaultMembership,
        device: VaultDevice,
        recovery: VaultRecovery
    ): VaultReplica {
        return prepareReplica(crypto, target, owner, device) { replica ->
            val enrollment = membership.enrollment(device.id)
            if (enrollment == DeviceEnrollment.Revoked) device.replaceIdentity(crypto)
            if (enrollment == DeviceEnrollment.Active) {
                replica.install(membership)
            } else {
                val approval = approve(http, membership, device, recovery)
                replica.refresh(http, approval)
            }
            replica.pull(http)
            http.current()
            device.commit()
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
        recovery: VaultRecovery
    ): JSONObject {
        val keys = crypto.identity("identity-public", device.material)
        val request = json("deviceId" to device.id, "keys" to keys)
        val challenge = http.call("${target.path}/devices/request", request)
        check(
            challenge.getString("ownerId") == owner &&
                challenge.getString("deviceId") == device.id
        )
        val proof = crypto.identity("prove", device.material, challenge)
        val grants = membership.grants(recovery.id)
        val history = membership.history.map { generation ->
            transfer(
                recovery.material,
                recovery.challenge,
                challenge,
                target.key(generation),
                grants.getValue(generation)
            )
        }
        val delivery = transfer(
            recovery.material,
            recovery.challenge,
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
        val record = signApproval(membership, recovery.material, recovery.id, change)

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

private inline fun prepareReplica(
    crypto: VaultCrypto,
    target: VaultTarget,
    owner: String,
    device: VaultDevice,
    setup: (VaultReplica) -> Unit
): VaultReplica {
    var replica: VaultReplica? = null
    var keep = false
    try {
        val prepared = VaultReplica(crypto, target, owner, device)
        replica = prepared
        setup(prepared)
        keep = true
        return prepared
    } finally {
        if (!keep) {
            if (replica == null) device.close() else replica.close()
        }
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
