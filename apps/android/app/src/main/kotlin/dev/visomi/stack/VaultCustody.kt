package dev.visomi.stack

import org.json.JSONObject

internal class VaultCustody(
    target: VaultTarget,
    private val owner: String,
    private val deviceId: String,
    private val origin: String,
    private val crypto: VaultCrypto
) {
    private val scope = json(
        "kind" to "resource",
        "tenantId" to target.tenant,
        "groupId" to JSONObject.NULL,
        "resourceId" to deviceId
    )
    private val key = target.key(1).put("domain", "device-custody").put("scope", scope)
    private val dataContext = json(
        "key" to key,
        "target" to scope,
        "objectId" to deviceId,
        "schemaVersion" to 1,
        "revision" to 1,
        "kind" to "record",
        "previousCheckpoint" to JSONObject.NULL
    )

    fun binding(credentialId: String): JSONObject = json(
        "key" to key,
        "ownerId" to owner,
        "deviceId" to deviceId,
        "method" to "passkey-prf",
        "methodId" to credentialId,
        "origin" to origin
    )

    fun wrap(credential: String, prf: ByteArray, material: ByteArray): JSONObject =
        crypto.bytes("random-key").useBytes { dek ->
            val wrapped = crypto.obj(
                "wrap",
                json("secret" to prf.wire(), "dek" to dek.wire(), "context" to binding(credential))
            )
            json(
                "credentialId" to credential,
                "wrapped" to wrapped,
                "envelope" to seal(dek, material)
            )
        }

    fun unwrap(credential: String, prf: ByteArray, stored: JSONObject): ByteArray {
        val args = json(
            "secret" to prf.wire(),
            "context" to binding(credential),
            "wrapped" to stored.getJSONObject("wrapped")
        )
        return crypto.bytes("unwrap", args).useBytes { open(it, stored) }
    }

    // An interrupted words recovery can resume without exposing the proposed identity.
    fun stage(recovery: VaultRecovery, material: ByteArray): JSONObject =
        crypto.bytes("random-key").useBytes { dek ->
            val recipient = crypto.obj(
                "recipient",
                json("challenge" to recovery.challenge, "key" to key)
            )
            val delivery = crypto.obj(
                "seal-delivery",
                json("binding" to recipient, "dek" to dek.wire())
            )
            json(
                "deviceId" to deviceId,
                "recoveryId" to recovery.id,
                "delivery" to delivery,
                "envelope" to seal(dek, material)
            )
        }

    fun resume(recovery: VaultRecovery, stored: JSONObject): ByteArray {
        val grant = stored.getJSONObject("delivery")
        return openGrant(crypto, recovery.material, recovery.challenge, key, grant).useBytes {
            open(it, stored)
        }
    }

    private fun seal(dek: ByteArray, material: ByteArray): JSONObject =
        crypto.obj(
            "seal",
            json("key" to dek.wire(), "context" to dataContext, "plaintext" to material.wire())
        )

    private fun open(dek: ByteArray, stored: JSONObject): ByteArray =
        crypto.bytes(
            "open",
            json(
                "key" to dek.wire(),
                "context" to dataContext,
                "envelope" to stored.getJSONObject("envelope")
            )
        )
}

internal class VaultRecovery(val challenge: JSONObject, val material: ByteArray) {
    val id: String
        get() = challenge.getString("deviceId")
}
