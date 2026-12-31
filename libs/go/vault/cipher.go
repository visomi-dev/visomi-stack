package vault

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/sha256"
	"encoding/json/jsontext"
)

const (
	dataFormat   = "visomi.data"
	wrapFormat   = "visomi.wrap"
	gcmAlgorithm = "A256GCM"
	wrapKDF      = "HKDF-SHA-256"
	MaxPlaintext = 1048576
)

type DataContext struct {
	Key                KeyDomain `json:"key"`
	Target             Scope     `json:"target"`
	ObjectID           string    `json:"objectId"`
	SchemaVersion      int       `json:"schemaVersion"`
	Revision           int       `json:"revision"`
	Kind               string    `json:"kind"`
	PreviousCheckpoint *string   `json:"previousCheckpoint"`
}

func (c *DataContext) UnmarshalJSON(data []byte) error {
	var fields map[string]jsontext.Value
	if Decode(data, &fields) != nil || fields["previousCheckpoint"] == nil {
		return Malformed
	}
	type context DataContext
	var value context
	if err := Decode(data, &value); err != nil {
		return err
	}
	*c = DataContext(value)
	return nil
}

func (c DataContext) valid() bool {
	if !c.Key.valid() || !c.Target.valid() || !c.Key.Scope.contains(c.Target) ||
		!uuid.MatchString(c.ObjectID) || !counter(c.SchemaVersion) || !counter(c.Revision) ||
		(c.PreviousCheckpoint != nil && !encoded(*c.PreviousCheckpoint, 32)) {
		return false
	}
	switch c.Kind {
	case "record", "event", "snapshot", "tombstone":
		return true
	default:
		return false
	}
}

func DataAAD(c DataContext) ([]byte, error) {
	if !c.valid() {
		return nil, Malformed
	}
	return encode([]any{dataFormat, 1, gcmAlgorithm, c.Key.Product, c.Key.Domain, c.Key.Scope.tuple(),
		c.Target.tuple(), c.Key.Generation, c.ObjectID, c.SchemaVersion, c.Revision, c.Kind, c.PreviousCheckpoint})
}

type DataEnvelope struct {
	Format     string      `json:"format"`
	Version    int         `json:"version"`
	Algorithm  string      `json:"algorithm"`
	Context    DataContext `json:"context"`
	Nonce      string      `json:"nonce"`
	Ciphertext string      `json:"ciphertext"`
}

func (e DataEnvelope) valid() bool {
	n := len(e.Ciphertext) * 6 / 8
	return e.Format == dataFormat && e.Version == 1 && e.Algorithm == gcmAlgorithm && e.Context.valid() &&
		encoded(e.Nonce, 12) && n >= 16 && n <= MaxPlaintext+16 && isBase64(e.Ciphertext)
}

// ParseDataEnvelope accepts the object form used within other protocol messages.
func ParseDataEnvelope(data []byte) (DataEnvelope, error) {
	var header map[string]jsontext.Value
	if err := Decode(data, &header); err != nil {
		return DataEnvelope{}, err
	}
	if version, ok := header["version"]; ok {
		var n float64
		if Decode(version, &n) != nil || n != 1 {
			return DataEnvelope{}, UnsupportedVersion
		}
	}
	var e DataEnvelope
	if Decode(data, &e) != nil || !e.valid() {
		return DataEnvelope{}, Malformed
	}
	return e, nil
}

func SerializeDataEnvelope(e DataEnvelope) ([]byte, error) {
	if e.Version != 1 {
		return nil, UnsupportedVersion
	}
	if !e.valid() {
		return nil, Malformed
	}
	return encode(e)
}

func DeserializeDataEnvelope(data []byte) (DataEnvelope, error) {
	if utf16Length(string(data)) > 1410000 {
		return DataEnvelope{}, QuotaExceeded
	}
	e, err := ParseDataEnvelope(data)
	if err != nil {
		return DataEnvelope{}, err
	}
	canonical, err := SerializeDataEnvelope(e)
	if err != nil || !bytes.Equal(canonical, data) {
		return DataEnvelope{}, Malformed
	}
	return e, nil
}

func gcm(key []byte) (cipher.AEAD, error) {
	if len(key) != 32 {
		return nil, KeyInvalid
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, CryptoUnavailable
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, CryptoUnavailable
	}
	return aead, nil
}

func Seal(key []byte, context DataContext, plaintext []byte) (DataEnvelope, error) {
	aead, err := gcm(key)
	if err != nil {
		return DataEnvelope{}, err
	}
	aad, err := DataAAD(context)
	if err != nil {
		return DataEnvelope{}, err
	}
	if len(plaintext) > MaxPlaintext {
		return DataEnvelope{}, QuotaExceeded
	}
	nonce := make([]byte, 12)
	randomBytes(nonce)
	ciphertext := aead.Seal(nil, nonce, plaintext, aad)
	return DataEnvelope{dataFormat, 1, gcmAlgorithm, context, b64(nonce), b64(ciphertext)}, nil
}

func openGCM(aead cipher.AEAD, nonce, ciphertext string, aad []byte) ([]byte, error) {
	iv, err := Bytes(nonce, 12)
	if err != nil {
		return nil, err
	}
	ct, err := Bytes(ciphertext, len(ciphertext)*6/8)
	if err != nil {
		return nil, err
	}
	plaintext, err := aead.Open(nil, iv, ct, aad)
	if err != nil {
		return nil, IntegrityFailure
	}
	return plaintext, nil
}

func Open(key []byte, expected DataContext, e DataEnvelope) ([]byte, error) {
	aead, err := gcm(key)
	if err != nil {
		return nil, err
	}
	if e.Version != 1 {
		return nil, UnsupportedVersion
	}
	if !e.valid() {
		return nil, Malformed
	}
	aad, err := DataAAD(expected)
	if err != nil {
		return nil, err
	}
	actual, err := DataAAD(e.Context)
	if err != nil {
		return nil, err
	}
	if !bytes.Equal(aad, actual) {
		return nil, ContextMismatch
	}
	return openGCM(aead, e.Nonce, e.Ciphertext, aad)
}

type WrappingContext struct {
	Key      KeyDomain `json:"key"`
	OwnerID  string    `json:"ownerId"`
	DeviceID string    `json:"deviceId"`
	Method   string    `json:"method"`
	MethodID string    `json:"methodId"`
	Origin   string    `json:"origin"`
}

func (c WrappingContext) valid() bool {
	return c.Key.valid() && uuid.MatchString(c.OwnerID) && uuid.MatchString(c.DeviceID) &&
		(c.Method == "passkey-prf" || c.Method == "pin-argon2id" || c.Method == "recovery-key") &&
		len(c.MethodID) <= 1400 && token.MatchString(c.MethodID) && textLength(c.Origin, 1, 512)
}

func WrappingAAD(c WrappingContext) ([]byte, error) {
	if !c.valid() {
		return nil, Malformed
	}
	return encode([]any{wrapFormat, 1, gcmAlgorithm, wrapKDF, c.Key.Product, c.Key.Domain, c.Key.Scope.tuple(),
		c.Key.Generation, c.OwnerID, c.DeviceID, c.Method, c.MethodID, c.Origin})
}

// PasskeyPRFInput computes the WebAuthn PRF input for a passkey wrapping context.
func PasskeyPRFInput(context WrappingContext) ([]byte, error) {
	if context.Method != "passkey-prf" {
		return nil, Malformed
	}
	aad, err := WrappingAAD(context)
	if err != nil {
		return nil, err
	}
	input, err := encode([]any{"visomi.prf", 1, string(aad)})
	if err != nil {
		return nil, err
	}
	digest := sha256.Sum256(input)
	return digest[:], nil
}

type WrappedKey struct {
	Format     string          `json:"format"`
	Version    int             `json:"version"`
	Algorithm  string          `json:"algorithm"`
	KDF        string          `json:"kdf"`
	Context    WrappingContext `json:"context"`
	Salt       string          `json:"salt"`
	Nonce      string          `json:"nonce"`
	Ciphertext string          `json:"ciphertext"`
}

func (w WrappedKey) valid() bool {
	return w.Format == wrapFormat && w.Version == 1 && w.Algorithm == gcmAlgorithm && w.KDF == wrapKDF &&
		w.Context.valid() && encoded(w.Salt, 32) && encoded(w.Nonce, 12) && encoded(w.Ciphertext, 48)
}

func ParseWrappedKey(data []byte) (WrappedKey, error) {
	var w WrappedKey
	if Decode(data, &w) != nil || !w.valid() {
		return WrappedKey{}, Malformed
	}
	return w, nil
}

func DeriveWrappingKey(secret []byte, context WrappingContext, salt string) ([]byte, error) {
	if !context.valid() || len(secret) != 32 {
		return nil, KeyInvalid
	}
	s, err := Bytes(salt, 32)
	if err != nil {
		return nil, err
	}
	aad, err := WrappingAAD(context)
	if err != nil {
		return nil, err
	}
	key, err := hkdf.Key(sha256.New, secret, s, string(aad), 32)
	if err != nil {
		return nil, CryptoUnavailable
	}
	return key, nil
}

func Wrap(secret, dek []byte, context WrappingContext) (WrappedKey, error) {
	if len(dek) != 32 {
		return WrappedKey{}, KeyInvalid
	}
	aad, err := WrappingAAD(context)
	if err != nil {
		return WrappedKey{}, err
	}
	salt, nonce := make([]byte, 32), make([]byte, 12)
	randomBytes(salt)
	randomBytes(nonce)
	key, err := DeriveWrappingKey(secret, context, b64(salt))
	if err != nil {
		return WrappedKey{}, err
	}
	defer clear(key)
	aead, err := gcm(key)
	if err != nil {
		return WrappedKey{}, err
	}
	ct := aead.Seal(nil, nonce, dek, aad)
	return WrappedKey{wrapFormat, 1, gcmAlgorithm, wrapKDF, context, b64(salt), b64(nonce), b64(ct)}, nil
}

func Unwrap(secret []byte, expected WrappingContext, w WrappedKey) ([]byte, error) {
	if !w.valid() || !expected.valid() {
		return nil, Malformed
	}
	if expected != w.Context {
		return nil, ContextMismatch
	}
	key, err := DeriveWrappingKey(secret, expected, w.Salt)
	if err != nil {
		return nil, err
	}
	defer clear(key)
	aad, err := WrappingAAD(expected)
	if err != nil {
		return nil, err
	}
	aead, err := gcm(key)
	if err != nil {
		return nil, err
	}
	return openGCM(aead, w.Nonce, w.Ciphertext, aad)
}
