package vaultbridge

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	json "encoding/json/v2"
	"os"
	"testing"

	"github.com/visomi-dev/visomi-stack/libs/go/vault"
)

type passkeyFixture struct {
	Wrapped    vault.WrappedKey `json:"wrapped"`
	SecretHex  string           `json:"secretHex"`
	DataKeyHex string           `json:"dataKeyHex"`
}

func loadPasskeyFixture(t *testing.T) passkeyFixture {
	t.Helper()
	raw, err := os.ReadFile("../../../shared/db/fixtures/crypto-v1.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture passkeyFixture
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	return fixture
}

func TestPasskeyPRFInput(t *testing.T) {
	resource := loadPasskeyFixture(t).Wrapped.Context
	custody := resource
	custody.Key.Domain = "device-custody"
	custody.Key.Scope.ResourceID = custody.DeviceID
	custody.Key.Generation = 1
	pin := resource
	pin.Method = "pin-argon2id"

	// The expected bytes come from hashing the web PRF tuple with the shared wrapping fixture.
	const resourceInput = "bc355751b722de71f78038ba745a9a2981139c11db49e333a16cbcef6d3f74a2"
	const custodyInput = "248babdbd36190fa98aebcc2f96c57c249a7240e05ec0ef41b9df46d89ee31d8"
	for _, row := range []struct {
		name    string
		context vault.WrappingContext
		hex     string
		code    string
	}{
		{"resource", resource, resourceInput, ""},
		{"custody", custody, custodyInput, ""},
		{"pin", pin, "", vault.ErrorCode(vault.Malformed)},
	} {
		t.Run(row.name, func(t *testing.T) {
			input := bridgeJSON(t, map[string]any{"context": row.context})
			session := NewSession()
			defer session.Close()
			got := session.Invoke("passkey-prf-input", input)
			if got.Code != row.code || hex.EncodeToString(got.Data) != row.hex {
				t.Fatal("unexpected passkey PRF input")
			}
		})
	}
}

func TestPasskeyUnwrapSharedFixture(t *testing.T) {
	fixture := loadPasskeyFixture(t)
	secret, err := hex.DecodeString(fixture.SecretHex)
	if err != nil {
		t.Fatal(err)
	}
	arguments := map[string]any{
		"secret":  base64.RawURLEncoding.EncodeToString(secret),
		"context": fixture.Wrapped.Context,
		"wrapped": fixture.Wrapped,
	}
	session := NewSession()
	defer session.Close()
	got := session.Invoke("unwrap", bridgeJSON(t, arguments))
	if got.Code != "" || hex.EncodeToString(got.Data) != fixture.DataKeyHex {
		t.Fatal("could not unwrap the shared passkey fixture")
	}
	arguments["secret"] = encodeToken(make([]byte, passkeyKeyBytes))
	rejected := session.Invoke("unwrap", bridgeJSON(t, arguments))
	if rejected.Code == "" || len(rejected.Data) != 0 {
		t.Fatal("unwrapped the fixture without its PRF output")
	}
}

func bridgeJSON(t *testing.T, value any) []byte {
	t.Helper()
	input, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return input
}

const testRP = "vault.example.test"

func TestPasskeyRequestOptions(t *testing.T) {
	session := NewSession()
	defer session.Close()
	salt := encodeToken(make([]byte, passkeyKeyBytes))
	for _, operation := range []string{
		"passkey-create-options", "passkey-local-options", "passkey-assertion-options",
	} {
		t.Run(operation, func(t *testing.T) {
			input := passkeyRequest{
				RPID: testRP, ID: "AQ", Salt: salt,
				Options: map[string]any{
					"rp": map[string]string{"id": testRP}, "rpId": testRP, "challenge": "Ag",
					"allowCredentials": []map[string]string{
						{"id": "Ag", "type": "public-key"}, {"id": "AQ", "type": "public-key"},
					},
				},
			}
			got := session.Invoke(operation, bridgeJSON(t, input))
			var result struct {
				Challenge        string `json:"challenge"`
				UserVerification string `json:"userVerification"`
				Selection        struct {
					ResidentKey      string `json:"residentKey"`
					UserVerification string `json:"userVerification"`
				} `json:"authenticatorSelection"`
				AllowCredentials []map[string]string `json:"allowCredentials"`
				Extensions       struct {
					PRF struct {
						Eval map[string]string `json:"eval"`
					} `json:"prf"`
				} `json:"extensions"`
			}
			if got.Code != "" || json.Unmarshal(got.Data, &result) != nil {
				t.Fatal("could not construct passkey options")
			}
			if operation == "passkey-create-options" {
				if result.Selection.ResidentKey != "required" ||
					result.Selection.UserVerification != "required" || result.Challenge != "Ag" {
					t.Fatal("registration options lost the challenge or required verification")
				}
			} else if result.UserVerification != "required" || len(result.AllowCredentials) != 1 ||
				result.AllowCredentials[0]["id"] != "AQ" ||
				result.Extensions.PRF.Eval["first"] != salt {
				t.Fatal("assertion was not restricted to the configured verified PRF credential")
			}
			if operation == "passkey-local-options" && !validPasskeyKey(result.Challenge) {
				t.Fatal("local assertion needs a random challenge")
			}
			if operation == "passkey-assertion-options" && result.Challenge != "Ag" {
				t.Fatal("assertion options lost the server challenge")
			}
		})
	}
}

func TestPasskeyRejectsWrongRPOrMissingCredential(t *testing.T) {
	session := NewSession()
	defer session.Close()
	input := passkeyRequest{
		RPID: testRP, ID: "AQ", Salt: encodeToken(make([]byte, passkeyKeyBytes)),
		Options: map[string]any{
			"rp": map[string]string{"id": "other.example.test"}, "rpId": testRP, "challenge": "Ag",
			"allowCredentials": []map[string]string{{"id": "Ag", "type": "public-key"}},
		},
	}
	for _, operation := range []string{"passkey-create-options", "passkey-assertion-options"} {
		got := session.Invoke(operation, bridgeJSON(t, input))
		if got.Code != vault.ErrorCode(vault.ContextMismatch) {
			t.Fatalf("%s accepted an unrelated RP or credential", operation)
		}
	}
}

func TestPasskeyAssertionChecksAndStripsExtensions(t *testing.T) {
	hash := sha256.Sum256([]byte(testRP))
	auth := append(hash[:], 5, 0, 0, 0, 0)
	salt := bytes.Repeat([]byte{7}, passkeyKeyBytes)
	origin := "android:apk-key-hash:" + encodeToken(bytes.Repeat([]byte{1}, passkeyKeyBytes))
	for _, row := range []struct {
		name     string
		corrupt  func(map[string]any, map[string]any, []byte)
		expected string
	}{
		{"verified", nil, ""},
		{"challenge",
			func(c, _ map[string]any, _ []byte) { c["challenge"] = "Aw" },
			"context-mismatch"},
		{"type",
			func(c, _ map[string]any, _ []byte) { c["type"] = "webauthn.create" },
			"context-mismatch"},
		{"cross-origin",
			func(c, _ map[string]any, _ []byte) { c["crossOrigin"] = true },
			"context-mismatch"},
		{"origin",
			func(c, _ map[string]any, _ []byte) { c["origin"] = "https://" + testRP },
			"context-mismatch"},
		{"credential",
			func(_, r map[string]any, _ []byte) { r["id"], r["rawId"] = "Ag", "Ag" },
			"context-mismatch"},
		{"raw credential",
			func(_, r map[string]any, _ []byte) { r["rawId"] = "Ag" },
			"context-mismatch"},
		{"RP hash", func(_, _ map[string]any, a []byte) { a[0] ^= 1 }, "context-mismatch"},
		{"UV required", func(_, _ map[string]any, a []byte) { a[32] = 1 }, "context-mismatch"},
		{"UP required", func(_, _ map[string]any, a []byte) { a[32] = 4 }, "context-mismatch"},
		{"no PRF",
			func(_, r map[string]any, _ []byte) { delete(r, "clientExtensionResults") },
			"passkey-prf-unavailable"},
	} {
		t.Run(row.name, func(t *testing.T) {
			client := map[string]any{"type": "webauthn.get", "challenge": "Ag", "origin": origin}
			response := map[string]any{
				"type": "public-key", "id": "AQ", "rawId": "AQ",
				"authenticatorAttachment": "platform",
				"clientExtensionResults": map[string]any{"prf": map[string]any{
					"results": map[string]string{"first": encodeToken(salt)},
				}},
			}
			data := bytes.Clone(auth)
			if row.corrupt != nil {
				row.corrupt(client, response, data)
			}
			response["response"] = map[string]string{
				"clientDataJSON":    encodeToken(bridgeJSON(t, client)),
				"authenticatorData": encodeToken(data),
				"signature":         "AA",
			}
			input := passkeyReply{
				RPID: testRP, Challenge: "Ag", ID: "AQ", Response: bridgeJSON(t, response),
			}
			session := NewSession()
			defer session.Close()
			got := session.Invoke("passkey-assertion", bridgeJSON(t, input))
			if got.Code != row.expected {
				t.Fatalf("unexpected assertion code %q", got.Code)
			}
			if row.expected == "" {
				assertSignedPasskey(t, got.Data, origin, salt)
			}
		})
	}
}

func assertSignedPasskey(t *testing.T, data []byte, origin string, salt []byte) {
	t.Helper()
	var result verifiedCredential
	if len(data) <= len(salt) || !bytes.Equal(data[:len(salt)], salt) ||
		json.Unmarshal(data[len(salt):], &result) != nil || result.Origin != origin {
		t.Fatal("verified assertion did not preserve the local PRF and origin")
	}
	if result.Response["id"] != "AQ" ||
		bytes.Contains(data[len(salt):], []byte(encodeToken(salt))) {
		t.Fatal("server assertion contained extension output or the wrong credential")
	}
}

func TestPasskeyRegistrationForwardsOnlyAllowedFields(t *testing.T) {
	secret := encodeToken(bytes.Repeat([]byte{9}, passkeyKeyBytes))
	origin := "android:apk-key-hash:" + encodeToken(make([]byte, passkeyKeyBytes))
	client := map[string]any{"type": "webauthn.create", "challenge": "Ag", "origin": origin}
	response := bridgeJSON(t, map[string]any{
		"type": "public-key", "id": "AQ", "rawId": "AQ", "authenticatorAttachment": "platform",
		"response": map[string]string{
			"clientDataJSON":    encodeToken(bridgeJSON(t, client)),
			"attestationObject": "AA",
		},
		"clientExtensionResults": map[string]any{"prf": map[string]any{
			"enabled": true, "results": map[string]string{"first": secret},
		}},
	})
	session := NewSession()
	defer session.Close()
	input := bridgeJSON(t, passkeyReply{RPID: testRP, Challenge: "Ag", Response: response})
	got := session.Invoke("passkey-registration", input)
	var attestation verifiedCredential
	if got.Code != "" || json.Unmarshal(got.Data, &attestation) != nil ||
		attestation.Response["id"] != "AQ" || attestation.Origin != origin {
		t.Fatal("registration did not preserve the credential")
	}
	if bytes.Contains(got.Data, []byte(secret)) {
		t.Fatal("registration forwarded the PRF result")
	}
}
