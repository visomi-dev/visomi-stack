package vault

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/asn1"
	"encoding/binary"
	"math/big"
	"regexp"
	"time"
)

const (
	deviceEnrollment  = "visomi.device-enrollment"
	deviceDelivery    = "visomi.device-key"
	deliveryAlgorithm = "RSA-OAEP-3072-SHA-256"
)

type DeviceKeys struct {
	Signing    string `json:"signing"`
	Encryption string `json:"encryption"`
}

func (k DeviceKeys) valid() bool { return encoded(k.Signing, 91) && encoded(k.Encryption, 422) }

type Identity struct {
	signing    *ecdsa.PrivateKey
	encryption *rsa.PrivateKey
}

func NewIdentity() (*Identity, error) {
	signing, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, CryptoUnavailable
	}
	encryption, err := rsa.GenerateKey(rand.Reader, 3072)
	if err != nil {
		return nil, CryptoUnavailable
	}
	return &Identity{signing, encryption}, nil
}

func (i *Identity) valid() bool {
	return i != nil && i.signing != nil && i.encryption != nil
}

func (i *Identity) publicDER() (signing, encryption []byte, err error) {
	if !i.valid() {
		return nil, nil, KeyInvalid
	}
	signing, err = x509.MarshalPKIXPublicKey(&i.signing.PublicKey)
	if err != nil || len(signing) != 91 {
		return nil, nil, KeyInvalid
	}
	encryption, err = x509.MarshalPKIXPublicKey(&i.encryption.PublicKey)
	if err != nil || len(encryption) != 422 {
		return nil, nil, KeyInvalid
	}
	return signing, encryption, nil
}

func (i *Identity) PublicKeys() (DeviceKeys, error) {
	signing, encryption, err := i.publicDER()
	if err != nil {
		return DeviceKeys{}, err
	}
	return DeviceKeys{b64(signing), b64(encryption)}, nil
}

// ExportMaterial returns the browser custody frame. The caller must protect
// the plaintext and clear the returned bytes after use.
func (i *Identity) ExportMaterial() ([]byte, error) {
	signing, encryption, err := i.publicDER()
	if err != nil {
		return nil, err
	}
	sk, err := x509.MarshalPKCS8PrivateKey(i.signing)
	if err != nil {
		return nil, KeyInvalid
	}
	defer clear(sk)
	ek, err := x509.MarshalPKCS8PrivateKey(i.encryption)
	if err != nil {
		return nil, KeyInvalid
	}
	defer clear(ek)
	out := make([]byte, 20, 20+len(sk)+len(ek)+len(signing)+len(encryption))
	binary.BigEndian.PutUint32(out[:4], 1)
	for idx, part := range [][]byte{sk, ek, signing, encryption} {
		binary.BigEndian.PutUint32(out[4+idx*4:], uint32(len(part)))
		out = append(out, part...)
	}
	return out, nil
}

func RestoreIdentity(material []byte) (*Identity, error) {
	if len(material) < 20 || len(material) > 8192 || binary.BigEndian.Uint32(material[:4]) != 1 {
		return nil, KeyInvalid
	}
	offset := 20
	var parts [4][]byte
	for idx := range parts {
		length := binary.BigEndian.Uint32(material[4+idx*4:])
		if length == 0 || length > uint32(len(material)-offset) {
			return nil, KeyInvalid
		}
		end := offset + int(length)
		parts[idx] = material[offset:end]
		offset = end
	}
	if offset != len(material) {
		return nil, KeyInvalid
	}
	i, err := ImportIdentity(parts[0], parts[1])
	if err != nil {
		return nil, err
	}
	signing, encryption, err := i.publicDER()
	if err != nil || !bytes.Equal(signing, parts[2]) || !bytes.Equal(encryption, parts[3]) {
		return nil, KeyInvalid
	}
	return i, nil
}

func ImportIdentity(signingPKCS8, encryptionPKCS8 []byte) (*Identity, error) {
	raw, err := parsePKCS8(signingPKCS8)
	signing, ok := raw.(*ecdsa.PrivateKey)
	if err != nil || !ok || signing.Curve != elliptic.P256() {
		return nil, KeyInvalid
	}
	encryption, err := importRSA(encryptionPKCS8)
	if err != nil {
		return nil, err
	}
	return &Identity{signing, encryption}, nil
}

func parsePKCS8(data []byte) (any, error) {
	var value asn1.RawValue
	rest, err := asn1.Unmarshal(data, &value)
	if err != nil || len(rest) != 0 {
		return nil, KeyInvalid
	}
	return x509.ParsePKCS8PrivateKey(data)
}

func importRSA(pkcs8 []byte) (*rsa.PrivateKey, error) {
	raw, err := parsePKCS8(pkcs8)
	key, ok := raw.(*rsa.PrivateKey)
	if err != nil || !ok || !validRSA(&key.PublicKey) || len(key.Primes) != 2 {
		return nil, KeyInvalid
	}
	if err := key.Validate(); err != nil {
		return nil, KeyInvalid
	}
	return key, nil
}

func validRSA(key *rsa.PublicKey) bool { return key.N.BitLen() == 3072 && key.E == 65537 }

func encryptionKey(value string) (*rsa.PublicKey, error) {
	der, err := Bytes(value, 422)
	if err != nil {
		return nil, KeyInvalid
	}
	raw, err := x509.ParsePKIXPublicKey(der)
	key, ok := raw.(*rsa.PublicKey)
	if err != nil || !ok || !validRSA(key) {
		return nil, KeyInvalid
	}
	return key, nil
}

func signingKey(value string) (*ecdsa.PublicKey, error) {
	der, err := Bytes(value, 91)
	if err != nil {
		return nil, KeyInvalid
	}
	raw, err := x509.ParsePKIXPublicKey(der)
	key, ok := raw.(*ecdsa.PublicKey)
	if err != nil || !ok || key.Curve != elliptic.P256() {
		return nil, KeyInvalid
	}
	return key, nil
}

func digest(message []byte) string {
	sum := sha256.Sum256(message)
	return b64(sum[:])
}

func (i *Identity) sign(message []byte) (string, error) {
	if !i.valid() {
		return "", KeyInvalid
	}
	sum := sha256.Sum256(message)
	r, s, err := ecdsa.Sign(rand.Reader, i.signing, sum[:])
	if err != nil {
		return "", CryptoUnavailable
	}
	var signature [64]byte
	r.FillBytes(signature[:32])
	s.FillBytes(signature[32:])
	return b64(signature[:]), nil
}

func VerifySignature(signing, signature string, message []byte) bool {
	key, err := signingKey(signing)
	if err != nil {
		return false
	}
	raw, err := Bytes(signature, 64)
	if err != nil {
		return false
	}
	sum := sha256.Sum256(message)
	return ecdsa.Verify(key, sum[:], new(big.Int).SetBytes(raw[:32]), new(big.Int).SetBytes(raw[32:]))
}

type DeviceChallenge struct {
	Format    string     `json:"format"`
	Version   int        `json:"version"`
	Key       KeyDomain  `json:"key"`
	OwnerID   string     `json:"ownerId"`
	DeviceID  string     `json:"deviceId"`
	RequestID string     `json:"requestId"`
	Challenge string     `json:"challenge"`
	ExpiresAt string     `json:"expiresAt"`
	Keys      DeviceKeys `json:"keys"`
}

type DeviceProof struct {
	DeviceChallenge
	Proof string `json:"proof"`
}

var millisecondsUTC = regexp.MustCompile(`^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$`)

func (c DeviceChallenge) valid() bool {
	if c.Format != deviceEnrollment || c.Version != 1 || !c.Key.valid() ||
		!uuid.MatchString(c.OwnerID) || !uuid.MatchString(c.DeviceID) || !uuid.MatchString(c.RequestID) ||
		!encoded(c.Challenge, 32) || !millisecondsUTC.MatchString(c.ExpiresAt) || !c.Keys.valid() {
		return false
	}
	_, err := time.Parse("2006-01-02T15:04:05.000Z", c.ExpiresAt)
	return err == nil
}

func (p DeviceProof) valid() bool { return p.DeviceChallenge.valid() && encoded(p.Proof, 64) }

func DeviceProofMessage(c DeviceChallenge) ([]byte, error) {
	if !c.valid() {
		return nil, Malformed
	}
	return encode([]any{deviceEnrollment, 1, c.Key.Product, c.Key.Domain, c.Key.Scope.tuple(), c.Key.Generation,
		c.OwnerID, c.DeviceID, c.RequestID, c.Challenge, c.ExpiresAt, c.Keys.Signing, c.Keys.Encryption})
}

// VerifyProof establishes possession. Expiry, intended identity, authorization
// and challenge consumption belong to the caller.
func VerifyProof(p DeviceProof) bool {
	message, err := DeviceProofMessage(p.DeviceChallenge)
	if err != nil {
		return false
	}
	if _, err := encryptionKey(p.Keys.Encryption); err != nil {
		return false
	}
	return VerifySignature(p.Keys.Signing, p.Proof, message)
}

func (i *Identity) Prove(c DeviceChallenge) (DeviceProof, error) {
	message, err := DeviceProofMessage(c)
	if err != nil {
		return DeviceProof{}, err
	}
	keys, err := i.PublicKeys()
	if err != nil {
		return DeviceProof{}, err
	}
	if keys != c.Keys {
		return DeviceProof{}, ContextMismatch
	}
	signature, err := i.sign(message)
	return DeviceProof{c, signature}, err
}

type DeliveryBinding struct {
	Key         KeyDomain `json:"key"`
	OwnerID     string    `json:"ownerId"`
	DeviceID    string    `json:"deviceId"`
	RequestID   string    `json:"requestId"`
	Challenge   string    `json:"challenge"`
	Fingerprint string    `json:"fingerprint"`
	Encryption  string    `json:"encryption"`
}

func (b DeliveryBinding) valid() bool {
	return b.Key.valid() && uuid.MatchString(b.OwnerID) && uuid.MatchString(b.DeviceID) &&
		uuid.MatchString(b.RequestID) && encoded(b.Challenge, 32) && encoded(b.Fingerprint, 32) && encoded(b.Encryption, 422)
}

func Recipient(challenge DeviceChallenge, key KeyDomain) (DeliveryBinding, error) {
	message, err := DeviceProofMessage(challenge)
	if err != nil || !key.valid() {
		return DeliveryBinding{}, Malformed
	}
	return DeliveryBinding{key, challenge.OwnerID, challenge.DeviceID, challenge.RequestID, challenge.Challenge,
		digest(message), challenge.Keys.Encryption}, nil
}

func DeliveryLabel(b DeliveryBinding) ([]byte, error) {
	if !b.valid() {
		return nil, Malformed
	}
	return encode([]any{deviceDelivery, 1, deliveryAlgorithm, b.Key.Product, b.Key.Domain, b.Key.Scope.tuple(),
		b.Key.Generation, b.OwnerID, b.DeviceID, b.RequestID, b.Challenge, b.Fingerprint, b.Encryption})
}

type Delivery struct {
	Format     string          `json:"format"`
	Version    int             `json:"version"`
	Algorithm  string          `json:"algorithm"`
	Binding    DeliveryBinding `json:"binding"`
	Ciphertext string          `json:"ciphertext"`
}

func (d Delivery) valid() bool {
	return d.Format == deviceDelivery && d.Version == 1 && d.Algorithm == deliveryAlgorithm && d.Binding.valid() &&
		encoded(d.Ciphertext, 384)
}

func ParseDelivery(data []byte) (Delivery, error) {
	var d Delivery
	if Decode(data, &d) != nil || !d.valid() {
		return Delivery{}, Malformed
	}
	return d, nil
}

func SealDelivery(dek []byte, b DeliveryBinding) (Delivery, error) {
	label, err := DeliveryLabel(b)
	if err != nil || len(dek) != 32 {
		return Delivery{}, Malformed
	}
	key, err := encryptionKey(b.Encryption)
	if err != nil {
		return Delivery{}, err
	}
	ct, err := rsa.EncryptOAEP(sha256.New(), rand.Reader, key, dek, label)
	if err != nil {
		return Delivery{}, CryptoUnavailable
	}
	return Delivery{deviceDelivery, 1, deliveryAlgorithm, b, b64(ct)}, nil
}

func OpenDelivery(pkcs8 []byte, expected DeliveryBinding, d Delivery) ([]byte, error) {
	if !d.valid() || !expected.valid() {
		return nil, Malformed
	}
	if d.Binding != expected {
		return nil, ContextMismatch
	}
	key, err := importRSA(pkcs8)
	if err != nil {
		return nil, err
	}
	return openDelivery(key, d)
}

// OpenDelivery opens a grant using the encryption key already held by the identity.
func (i *Identity) OpenDelivery(expected DeliveryBinding, d Delivery) ([]byte, error) {
	if !i.valid() {
		return nil, KeyInvalid
	}
	if !d.valid() || !expected.valid() {
		return nil, Malformed
	}
	if d.Binding != expected {
		return nil, ContextMismatch
	}
	return openDelivery(i.encryption, d)
}

func openDelivery(key *rsa.PrivateKey, d Delivery) ([]byte, error) {
	label, err := DeliveryLabel(d.Binding)
	if err != nil {
		return nil, err
	}
	ct, err := Bytes(d.Ciphertext, 384)
	if err != nil {
		return nil, err
	}
	raw, err := rsa.DecryptOAEP(sha256.New(), rand.Reader, key, ct, label)
	if err != nil {
		return nil, IntegrityFailure
	}
	if len(raw) == 32 {
		return raw, nil
	}
	defer clear(raw)
	if len(raw) == 0 || len(raw) > 32 {
		return nil, KeyInvalid
	}
	restored := make([]byte, 32)
	copy(restored[32-len(raw):], raw)
	return restored, nil
}
