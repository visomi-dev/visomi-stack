// Package vaultbridge exposes the vault over gomobile-compatible types.
package vaultbridge

import (
	"encoding/json/jsontext"
	json "encoding/json/v2"
	"sync"

	"github.com/visomi-dev/visomi-stack/libs/go/vault"
)

const maxFrame = 150 * 1024 * 1024

// Session holds at most one pairing exchange. All other operations are stateless.
type Session struct {
	mu        sync.Mutex
	recipient *vault.PairingRecipient
	approver  *vault.PairingApprover
	closed    bool
}

func NewSession() *Session { return &Session{} }

func (s *Session) Close() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.closed = true
	if s.recipient != nil {
		s.recipient.Clear()
		s.recipient = nil
	}
	if s.approver != nil {
		s.approver.Clear()
		s.approver = nil
	}
}

type raw = jsontext.Value

// Result separates an empty successful byte result from a protocol error.
// gomobile can represent a zero-length Go slice as nil on Apple platforms.
type Result struct {
	Data []byte
	Code string
}

// Clear erases result bytes after the native caller has taken its copy.
func (r *Result) Clear() {
	clear(r.Data)
	r.Data = nil
}

// Invoke accepts an operation and its JSON argument. The result's data is
// compact JSON for structured results and raw bytes for plaintext and keys.
func (s *Session) Invoke(operation string, input []byte) *Result {
	data, err := s.call(operation, input)
	if err == errNoPRF {
		return &Result{Code: "passkey-prf-unavailable"}
	}
	return &Result{Data: data, Code: vault.ErrorCode(err)}
}

func (s *Session) call(operation string, input []byte) (out []byte, err error) {
	defer func() {
		if recover() != nil {
			out, err = nil, vault.CryptoUnavailable
		}
	}()
	if len(input) > maxFrame {
		return nil, vault.QuotaExceeded
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil, vault.Corrupt
	}
	if operation == "pairing-start" || operation == "pairing-answer" || operation == "pairing-finish" ||
		operation == "pairing-confirm" || operation == "pairing-clear" {
		return s.pairing(operation, input)
	}
	return invoke(operation, input)
}

func with[T any](input []byte, fn func(T) ([]byte, error)) ([]byte, error) {
	var args *T
	if err := vault.Decode(input, &args); err != nil || args == nil {
		return nil, vault.Malformed
	}
	return fn(*args)
}

func result[T any](value T, err error) ([]byte, error) {
	if err != nil {
		return nil, err
	}
	data, err := json.Marshal(value)
	if err != nil {
		return nil, vault.Malformed
	}
	return data, nil
}

func binary(encoded string) ([]byte, error) {
	if encoded == "" {
		return []byte{}, nil
	}
	return vault.Bytes(encoded, len(encoded)*6/8)
}

func invoke(operation string, data []byte) ([]byte, error) {
	switch operation {
	case "seal":
		return with(data, func(p struct {
			Key       string            `json:"key"`
			Context   vault.DataContext `json:"context"`
			Plaintext *string           `json:"plaintext"`
		}) ([]byte, error) {
			key, err := binary(p.Key)
			if err != nil {
				return nil, err
			}
			defer clear(key)
			if p.Plaintext == nil {
				return nil, vault.Malformed
			}
			plaintext, err := binary(*p.Plaintext)
			if err != nil {
				return nil, err
			}
			defer clear(plaintext)
			e, err := vault.Seal(key, p.Context, plaintext)
			if err != nil {
				return nil, err
			}
			return vault.SerializeDataEnvelope(e)
		})
	case "open":
		return with(data, func(p struct {
			Key      string            `json:"key"`
			Context  vault.DataContext `json:"context"`
			Envelope raw               `json:"envelope"`
		}) ([]byte, error) {
			key, err := binary(p.Key)
			if err != nil {
				return nil, err
			}
			defer clear(key)
			if len(key) != 32 {
				return nil, vault.KeyInvalid
			}
			e, err := vault.ParseDataEnvelope(p.Envelope)
			if err != nil {
				return nil, err
			}
			return vault.Open(key, p.Context, e)
		})
	case "deserialize":
		return with(data, func(p struct {
			Envelope string `json:"envelope"`
		}) ([]byte, error) {
			return result(vault.DeserializeDataEnvelope([]byte(p.Envelope)))
		})
	case "random-key":
		return with(data, func(_ struct{}) ([]byte, error) { return randomKey(), nil })
	case "passkey-create-options", "passkey-local-options", "passkey-assertion-options":
		return passkeyOptions(operation, data)
	case "passkey-registration", "passkey-assertion":
		return checkPasskeyReply(operation, data)
	case "passkey-prf-input":
		return with(data, func(p struct {
			Context vault.WrappingContext `json:"context"`
		}) ([]byte, error) {
			return vault.PasskeyPRFInput(p.Context)
		})
	case "wrap":
		return with(data, func(p struct {
			Secret  string                `json:"secret"`
			DEK     string                `json:"dek"`
			Context vault.WrappingContext `json:"context"`
		}) ([]byte, error) {
			secret, err := binary(p.Secret)
			if err != nil {
				return nil, err
			}
			defer clear(secret)
			dek, err := binary(p.DEK)
			if err != nil {
				return nil, err
			}
			defer clear(dek)
			return result(vault.Wrap(secret, dek, p.Context))
		})
	case "unwrap":
		return with(data, func(p struct {
			Secret  string                `json:"secret"`
			Context vault.WrappingContext `json:"context"`
			Wrapped raw                   `json:"wrapped"`
		}) ([]byte, error) {
			w, err := vault.ParseWrappedKey(p.Wrapped)
			if err != nil {
				return nil, err
			}
			secret, err := binary(p.Secret)
			if err != nil {
				return nil, err
			}
			defer clear(secret)
			return vault.Unwrap(secret, p.Context, w)
		})
	case "derive-pin":
		return with(data, func(p struct {
			PIN      string `json:"pin"`
			MethodID string `json:"methodId"`
		}) ([]byte, error) {
			pin := []byte(p.PIN)
			defer clear(pin)
			return vault.DerivePIN(pin, p.MethodID)
		})
	case "new-operation":
		return with(data, func(p struct {
			UnixMillis *int64 `json:"unixMillis"`
		}) ([]byte, error) {
			if p.UnixMillis == nil {
				return nil, vault.Malformed
			}
			return result(vault.NewOperationID(*p.UnixMillis))
		})
	case "identity-new":
		return with(data, func(_ struct{}) ([]byte, error) {
			identity, err := vault.NewIdentity()
			if err != nil {
				return nil, err
			}
			return identity.ExportMaterial()
		})
	case "identity-public", "prove", "sign-action", "sign-membership", "sign-read", "sign-write", "identity-open-delivery":
		return identityOperation(operation, data)
	case "verify-proof":
		return with(data, func(proof vault.DeviceProof) ([]byte, error) {
			if !vault.VerifyProof(proof) {
				return nil, vault.Corrupt
			}
			return result(true, nil)
		})
	case "recipient":
		return with(data, func(p struct {
			Challenge vault.DeviceChallenge `json:"challenge"`
			Key       vault.KeyDomain       `json:"key"`
		}) ([]byte, error) {
			return result(vault.Recipient(p.Challenge, p.Key))
		})
	case "seal-delivery":
		return with(data, func(p struct {
			DEK     string                `json:"dek"`
			Binding vault.DeliveryBinding `json:"binding"`
		}) ([]byte, error) {
			dek, err := binary(p.DEK)
			if err != nil {
				return nil, err
			}
			defer clear(dek)
			return result(vault.SealDelivery(dek, p.Binding))
		})
	case "open-delivery":
		return with(data, func(p struct {
			PrivateKey string                `json:"privateKey"`
			Binding    vault.DeliveryBinding `json:"binding"`
			Delivery   raw                   `json:"delivery"`
		}) ([]byte, error) {
			delivery, err := vault.ParseDelivery(p.Delivery)
			if err != nil {
				return nil, err
			}
			key, err := binary(p.PrivateKey)
			if err != nil {
				return nil, err
			}
			defer clear(key)
			return vault.OpenDelivery(key, p.Binding, delivery)
		})
	case "seal-recovery":
		return with(data, func(p struct {
			Origin   string                `json:"origin"`
			Binding  vault.DeliveryBinding `json:"binding"`
			Signer   vault.SigningPin      `json:"signer"`
			Material string                `json:"material"`
		}) ([]byte, error) {
			data, err := binary(p.Material)
			if err != nil {
				return nil, err
			}
			defer clear(data)
			copy, phrase, err := vault.SealRecoveryCopy(p.Origin, p.Binding, p.Signer, data)
			return result(struct {
				Copy       vault.RecoveryCopy `json:"copy"`
				Passphrase string             `json:"passphrase"`
			}{copy, phrase}, err)
		})
	case "open-recovery":
		return with(data, func(p struct {
			Copy       raw             `json:"copy"`
			Key        vault.KeyDomain `json:"key"`
			Origin     string          `json:"origin"`
			OwnerID    string          `json:"ownerId"`
			Passphrase string          `json:"passphrase"`
		}) ([]byte, error) {
			data, _, err := vault.OpenRecoveryCopy(p.Copy, p.Key, p.Origin, p.OwnerID, p.Passphrase)
			return data, err
		})
	case "membership", "verify-read", "verify-write", "verify-checkpoint", "checkpoint", "replica":
		return syncOperation(operation, data)
	default:
		return nil, vault.Malformed
	}
}

func identityOperation(operation string, data []byte) ([]byte, error) {
	return with(data, func(p struct {
		Material string `json:"material"`
		Argument raw    `json:"argument,omitzero"`
	}) ([]byte, error) {
		bytes, err := binary(p.Material)
		if err != nil {
			return nil, err
		}
		defer clear(bytes)
		i, err := vault.RestoreIdentity(bytes)
		if err != nil {
			return nil, err
		}
		switch operation {
		case "identity-open-delivery":
			return with(p.Argument, func(a struct {
				Binding  vault.DeliveryBinding `json:"binding"`
				Delivery raw                   `json:"delivery"`
			}) ([]byte, error) {
				delivery, err := vault.ParseDelivery(a.Delivery)
				if err != nil {
					return nil, err
				}
				return i.OpenDelivery(a.Binding, delivery)
			})
		case "identity-public":
			if p.Argument != nil {
				return nil, vault.Malformed
			}
			return result(i.PublicKeys())
		case "prove":
			return with(p.Argument, func(c vault.DeviceChallenge) ([]byte, error) {
				return result(i.Prove(c))
			})
		case "sign-action":
			return with(p.Argument, func(a struct {
				Action vault.DeviceAction `json:"action"`
				Body   raw                `json:"body"`
			}) ([]byte, error) {
				if a.Body == nil {
					return nil, vault.Malformed
				}
				return result(i.SignAction(a.Action, a.Body))
			})
		case "sign-read":
			return with(p.Argument, func(a struct {
				Action vault.DeviceAction `json:"action"`
				Read   raw                `json:"read"`
				CSRF   string             `json:"csrf"`
			}) ([]byte, error) {
				read, err := vault.ParseSyncRead(a.Read)
				if err != nil {
					return nil, err
				}
				return result(i.SignSyncRead(read, a.CSRF, a.Action))
			})
		case "sign-write":
			return with(p.Argument, func(a struct {
				Action vault.DeviceAction `json:"action"`
				Write  raw                `json:"write"`
			}) ([]byte, error) {
				write, err := vault.ParseSyncWrite(a.Write)
				if err != nil {
					return nil, err
				}
				return result(i.SignSyncWrite(write, a.Action))
			})
		case "sign-membership":
			return with(p.Argument, func(a struct {
				Payload vault.MembershipPayload `json:"payload"`
				Prior   *vault.MembershipHead   `json:"prior"`
			}) ([]byte, error) {
				return result(i.SignMembership(a.Payload, a.Prior))
			})
		default:
			return nil, vault.Malformed
		}
	})
}
