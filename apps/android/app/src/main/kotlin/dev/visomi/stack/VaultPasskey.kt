package dev.visomi.stack

import android.content.Context
import androidx.core.content.pm.PackageInfoCompat
import java.net.URI
import org.json.JSONObject

private const val PRF_BYTES = 32
private const val CERT_SHA256 = 1
private const val APK_ORIGIN = "android:apk-key-hash:"

internal class VaultPasskey(
    private val app: Context,
    private val http: VaultHttp,
    private val crypto: VaultCrypto,
    private val custody: VaultCustody,
    private val prompt: VaultPrompt
) {
    private val rpId = URI(http.origin).let {
        if (it.scheme != "https" || it.host.isNullOrEmpty()) {
            throw VaultFailure(VaultNotice.PasskeyAssociation)
        }
        requireNotNull(it.host)
    }

    fun add(device: VaultDevice) {
        val start = http.passkey("/registration/options", JSONObject())
        val options = request("passkey-create-options", start.getJSONObject("options"))
        val created = prompt.create(options.toString())
        http.current()
        val registration = crypto.obj("passkey-registration", reply(options, created))
        requireAppOrigin(registration)
        val response = registration.getJSONObject("response")
        val credential = response.getString("id")

        // Probe with the issued credential ID before registering it with the server.
        val local = request("passkey-local-options", credential = credential)
        assertion(local, credential) { prf, _ ->
            val wrapped = custody.wrap(credential, prf, device.material)
            http.passkey("/registration/verify", verifyBody(start, response))
            http.current()
            device.setPasskey(wrapped)
        }
    }

    fun open(device: VaultDevice) {
        val stored = device.passkey ?: throw VaultFailure(VaultNotice.PasskeyMissing)
        val credential = stored.getString("credentialId")
        val start = http.passkey("/authentication/options", JSONObject())
        val source = start.getJSONObject("options")
        val allowed = source.optJSONArray("allowCredentials")?.objects().orEmpty()
        if (allowed.none { it.optString("id") == credential }) {
            throw VaultFailure(VaultNotice.PasskeyMissing)
        }
        val options = request("passkey-assertion-options", source, credential)
        assertion(options, credential) { prf, response ->
            http.passkey("/authentication/verify", verifyBody(start, response))
            http.current()
            device.unlockMaterial(custody.unwrap(credential, prf, stored))
        }
    }

    private fun request(
        operation: String,
        options: JSONObject = JSONObject(),
        credential: String = ""
    ): JSONObject {
        val input = if (credential.isEmpty()) {
            ""
        } else {
            val arguments = json("context" to custody.binding(credential))
            crypto.bytes("passkey-prf-input", arguments).useBytes { it.wire() }
        }
        return crypto.obj(
            operation,
            json("rpId" to rpId, "options" to options, "id" to credential, "salt" to input)
        )
    }

    private fun assertion(
        options: JSONObject,
        credential: String,
        use: (ByteArray, JSONObject) -> Unit
    ) {
        val received = prompt.get(options.toString())
        http.current()
        val arguments = reply(options, received).put("id", credential)
        crypto.bytes("passkey-assertion", arguments).useBytes { result ->
            check(result.size > PRF_BYTES)
            result.copyOfRange(0, PRF_BYTES).useBytes { secret ->
                val signed = String(result, PRF_BYTES, result.size - PRF_BYTES, Charsets.UTF_8)
                val verified = JSONObject(signed)
                requireAppOrigin(verified)
                http.current()
                use(secret, verified.getJSONObject("response"))
            }
        }
    }

    private fun reply(options: JSONObject, received: String): JSONObject = json(
        "rpId" to rpId,
        "challenge" to options.getString("challenge"),
        "response" to JSONObject(received)
    )

    private fun requireAppOrigin(verified: JSONObject) {
        val valid = matchesApkOrigin(verified.getString("origin")) { fingerprint ->
            val hash = fingerprint.wireBytes()
            hash.size == PRF_BYTES &&
                hash.wire() == fingerprint &&
                PackageInfoCompat.hasSignatures(
                    app.packageManager,
                    app.packageName,
                    mapOf(hash to CERT_SHA256),
                    false
                )
        }
        if (!valid) throw VaultFailure(VaultNotice.PasskeyAssociation)
    }
}

private val apkHash = Regex("[A-Za-z0-9_-]{43}")

internal fun matchesApkOrigin(origin: String, signedBy: (String) -> Boolean): Boolean {
    val fingerprint = origin.removePrefix(APK_ORIGIN)
    return origin.startsWith(APK_ORIGIN) && fingerprint.matches(apkHash) && signedBy(fingerprint)
}

private fun verifyBody(start: JSONObject, response: JSONObject): JSONObject =
    json("challengeId" to start.getString("challengeId"), "response" to response)
