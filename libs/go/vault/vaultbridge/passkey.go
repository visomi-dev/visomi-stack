package vaultbridge

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	json "encoding/json/v2"
	"errors"
	"strings"

	"github.com/visomi-dev/visomi-stack/libs/go/vault"
)

const passkeyKeyBytes = 32

type passkeyRequest struct {
	RPID    string         `json:"rpId"`
	Options map[string]any `json:"options"`
	ID      string         `json:"id"`
	Salt    string         `json:"salt"`
}

func passkeyOptions(operation string, input []byte) ([]byte, error) {
	return with(input, func(p passkeyRequest) ([]byte, error) {
		switch operation {
		case "passkey-create-options":
			rp, ok := p.Options["rp"].(map[string]any)
			if !ok || rp["id"] != p.RPID || p.RPID == "" {
				return nil, vault.ContextMismatch
			}
			selection, _ := p.Options["authenticatorSelection"].(map[string]any)
			if selection == nil {
				selection = make(map[string]any)
			}
			selection["residentKey"] = "required"
			selection["userVerification"] = "required"
			p.Options["authenticatorSelection"] = selection
			p.Options["extensions"] = map[string]any{"prf": struct{}{}}
		case "passkey-local-options", "passkey-assertion-options":
			if !base64Token(p.ID) || !validPasskeyKey(p.Salt) || p.RPID == "" {
				return nil, vault.Malformed
			}
			if operation == "passkey-local-options" {
				challenge := randomKey()
				p.Options = map[string]any{
					"rpId": p.RPID, "challenge": encodeToken(challenge), "timeout": 60_000,
				}
			} else if p.Options["rpId"] != p.RPID || !allowedCredential(p.Options, p.ID) {
				return nil, vault.ContextMismatch
			}
			p.Options["allowCredentials"] = []map[string]string{{"type": "public-key", "id": p.ID}}
			p.Options["userVerification"] = "required"
			p.Options["extensions"] = map[string]any{
				"prf": map[string]any{"eval": map[string]string{"first": p.Salt}},
			}
		}
		if challenge, ok := p.Options["challenge"].(string); !ok || !base64Token(challenge) {
			return nil, vault.Malformed
		}
		return json.Marshal(p.Options)
	})
}

func allowedCredential(options map[string]any, id string) bool {
	allowed, _ := options["allowCredentials"].([]any)
	for _, value := range allowed {
		row, _ := value.(map[string]any)
		if row["type"] == "public-key" && row["id"] == id {
			return true
		}
	}
	return false
}

type passkeyReply struct {
	RPID       string `json:"rpId"`
	Challenge  string `json:"challenge"`
	ID         string `json:"id"`
	Response   raw    `json:"response"`
	credential credential
}

type credential struct {
	ID         string         `json:"id"`
	RawID      string         `json:"rawId"`
	Type       string         `json:"type"`
	Response   map[string]any `json:"response"`
	Extensions map[string]raw `json:"clientExtensionResults"`
}

type clientData struct {
	Type        string `json:"type"`
	Challenge   string `json:"challenge"`
	Origin      string `json:"origin"`
	CrossOrigin raw    `json:"crossOrigin"`
}

type verifiedCredential struct {
	Origin   string         `json:"origin"`
	Response map[string]any `json:"response"`
}

func checkPasskeyReply(operation string, input []byte) ([]byte, error) {
	return with(input, func(p passkeyReply) ([]byte, error) {
		defer clear(p.Response)
		if json.Unmarshal(p.Response, &p.credential) != nil {
			return nil, vault.Malformed
		}
		for _, extension := range p.credential.Extensions {
			defer clear(extension)
		}
		kind := "webauthn.get"
		if operation == "passkey-registration" {
			kind = "webauthn.create"
		}
		client, err := p.verifyClient(kind)
		if err != nil {
			return nil, err
		}
		response, err := p.signedFields(kind)
		if err != nil {
			return nil, err
		}
		signed, err := json.Marshal(verifiedCredential{client.Origin, response})
		if err != nil || kind == "webauthn.create" {
			return signed, err
		}
		secret, err := p.credential.prf()
		if err != nil {
			return nil, err
		}
		// The Android adapter clears this 32-byte prefix after local custody use.
		defer clear(secret)
		out := make([]byte, len(secret)+len(signed))
		copy(out, secret)
		copy(out[len(secret):], signed)
		return out, nil
	})
}

func (p passkeyReply) verifyClient(kind string) (clientData, error) {
	res := p.credential
	if !base64Token(res.ID) || res.RawID != res.ID || res.Type != "public-key" ||
		(kind == "webauthn.get" && res.ID != p.ID) {
		return clientData{}, vault.ContextMismatch
	}
	encoded, _ := res.Response["clientDataJSON"].(string)
	data, err := base64.RawURLEncoding.Strict().DecodeString(encoded)
	if err != nil {
		return clientData{}, vault.Malformed
	}
	var client clientData
	if json.Unmarshal(data, &client) != nil || client.Type != kind ||
		!base64Token(p.Challenge) || client.Challenge != p.Challenge ||
		(len(client.CrossOrigin) != 0 && !bytes.Equal(client.CrossOrigin, []byte("false"))) {
		return clientData{}, vault.ContextMismatch
	}
	apk, ok := strings.CutPrefix(client.Origin, "android:apk-key-hash:")
	if !ok || !validPasskeyKey(apk) {
		return clientData{}, vault.ContextMismatch
	}
	return client, nil
}

func (p passkeyReply) signedFields(kind string) (map[string]any, error) {
	fields := []string{"clientDataJSON", "attestationObject"}
	if kind == "webauthn.get" {
		fields = []string{"clientDataJSON", "authenticatorData", "signature"}
		if !p.verifyAuthenticator() {
			return nil, vault.ContextMismatch
		}
	}
	response := make(map[string]any)
	for _, name := range fields {
		value, _ := p.credential.Response[name].(string)
		if !base64Token(value) {
			return nil, vault.Malformed
		}
		response[name] = value
	}
	if value := p.credential.Response["userHandle"]; kind == "webauthn.get" && value != nil {
		handle, ok := value.(string)
		if !ok || !base64Token(handle) {
			return nil, vault.Malformed
		}
		response["userHandle"] = handle
	}
	return map[string]any{
		"id": p.credential.ID, "rawId": p.credential.RawID, "type": "public-key",
		"clientExtensionResults": struct{}{}, "response": response,
	}, nil
}

func (p passkeyReply) verifyAuthenticator() bool {
	encoded, _ := p.credential.Response["authenticatorData"].(string)
	data, err := base64.RawURLEncoding.Strict().DecodeString(encoded)
	rpHash := sha256.Sum256([]byte(p.RPID))
	return err == nil && len(data) >= 37 && p.RPID != "" &&
		bytes.Equal(data[:32], rpHash[:]) && data[32]&5 == 5
}

var errNoPRF = errors.New("passkey PRF unavailable")

func (c credential) prf() ([]byte, error) {
	var extension struct {
		Results struct {
			First string `json:"first"`
		} `json:"results"`
	}
	value := c.Extensions["prf"]
	if len(value) == 0 {
		return nil, errNoPRF
	}
	if json.Unmarshal(value, &extension) != nil {
		return nil, vault.Malformed
	}
	if extension.Results.First == "" {
		return nil, errNoPRF
	}
	return vault.Bytes(extension.Results.First, passkeyKeyBytes)
}

func validPasskeyKey(value string) bool {
	key, err := vault.Bytes(value, passkeyKeyBytes)
	clear(key)
	return err == nil
}

func randomKey() []byte {
	key := make([]byte, passkeyKeyBytes)
	_, _ = rand.Read(key)
	return key
}

func base64Token(s string) bool {
	data, err := base64.RawURLEncoding.Strict().DecodeString(s)
	return err == nil && len(data) > 0 && encodeToken(data) == s
}

func encodeToken(data []byte) string { return base64.RawURLEncoding.EncodeToString(data) }
