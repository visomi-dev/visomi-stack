package vault

import (
	_ "embed"
	"encoding/binary"
	"net/url"
	"strings"
	"sync"
	"unicode/utf8"

	"golang.org/x/crypto/argon2"
	"golang.org/x/text/cases"
	"golang.org/x/text/language"
)

const (
	PinInvalid       Code = "pin-invalid"
	RecoveryRequired Code = "recovery-required"
	Corrupt          Code = "corrupt"
)

// EFF Large Wordlist by the Electronic Frontier Foundation, CC BY 3.0 US.
// https://www.eff.org/files/2016/07/18/eff_large_wordlist.txt
// https://creativecommons.org/licenses/by/3.0/us/
//
//go:embed eff-large-wordlist.txt
var recoveryWordlist string

var recoveryWords = strings.Fields(recoveryWordlist)
var argonSlot sync.Mutex

func argonSecret(password, salt []byte) []byte {
	argonSlot.Lock()
	defer argonSlot.Unlock()
	return argon2.IDKey(password, salt, 3, 65536, 1, 32)
}

func DerivePIN(pin []byte, methodID string) ([]byte, error) {
	if len(pin) != 6 || len(methodID) != 43 || !token.MatchString(methodID) {
		return nil, PinInvalid
	}
	for _, char := range pin {
		if char < '0' || char > '9' {
			return nil, PinInvalid
		}
	}
	salt, err := Bytes(methodID, 32)
	if err != nil {
		return nil, Unavailable
	}
	return argonSecret(pin, salt), nil
}

const Unavailable Code = "unavailable"

func GenerateRecoveryPhrase() string {
	var words [12]string
	var sample [2]byte
	limit := 65536 - 65536%len(recoveryWords)
	for i := range words {
		for {
			randomBytes(sample[:])
			index := int(binary.BigEndian.Uint16(sample[:]))
			if index < limit {
				words[i] = recoveryWords[index%len(recoveryWords)]
				break
			}
		}
	}
	clear(sample[:])
	return strings.Join(words[:], " ")
}

func jsSpace(r rune) bool {
	return r >= '\u2000' && r <= '\u200a' ||
		strings.ContainsRune("\t\n\v\f\r \u00a0\u1680\u2028\u2029\u202f\u205f\u3000\ufeff", r)
}

func NormalizeRecoveryPhrase(phrase string) string {
	return strings.Join(strings.FieldsFunc(cases.Lower(language.Und).String(phrase), jsSpace), " ")
}

type MembershipPin struct {
	Epoch      int    `json:"epoch"`
	Checkpoint string `json:"checkpoint"`
}

func (p MembershipPin) valid() bool { return counter(p.Epoch) && encoded(p.Checkpoint, 32) }

type RecoverySigner struct {
	DeviceID string `json:"deviceId"`
	Signing  string `json:"signing"`
}

func (s RecoverySigner) valid() bool { return uuid.MatchString(s.DeviceID) && encoded(s.Signing, 91) }

type SigningPin struct {
	RecoverySigner
	Membership MembershipPin `json:"membership"`
}

func (s SigningPin) valid() bool { return s.RecoverySigner.valid() && s.Membership.valid() }

const recoveryFormat = "visomi.vault-recovery-copy"

type RecoveryCopy struct {
	Format        string          `json:"format"`
	Version       int             `json:"version"`
	Origin        string          `json:"origin"`
	Recipient     DeliveryBinding `json:"recipient"`
	Signer        RecoverySigner  `json:"signer"`
	Membership    MembershipPin   `json:"membership"`
	IdentityBytes int             `json:"identityBytes"`
	Salt          string          `json:"salt"`
	Nonce         string          `json:"nonce"`
	Ciphertext    string          `json:"ciphertext"`
}

func (c RecoveryCopy) headerValid() bool {
	origin, err := url.Parse(strings.TrimFunc(c.Origin, jsSpace))
	return err == nil && origin.IsAbs() && validOriginURL(origin) && textLength(c.Origin, 1, 256) &&
		c.Format == recoveryFormat && c.Version == 1 && c.Recipient.valid() && c.Signer.valid() && c.Membership.valid() &&
		c.IdentityBytes >= 1 && c.IdentityBytes <= 8192 && encoded(c.Salt, 16) && encoded(c.Nonce, 12)
}

func validOriginURL(origin *url.URL) bool {
	switch strings.ToLower(origin.Scheme) {
	case "http", "https", "ftp", "ws", "wss":
		return origin.Hostname() != ""
	default:
		return true
	}
}

func RecoveryCopyAAD(c RecoveryCopy) ([]byte, error) {
	if !c.headerValid() {
		return nil, Malformed
	}
	label, err := DeliveryLabel(c.Recipient)
	if err != nil {
		return nil, err
	}
	return encode([]any{c.Format, c.Version, c.Origin, string(label), c.Signer.DeviceID, c.Signer.Signing,
		c.Membership.Epoch, c.Membership.Checkpoint, c.IdentityBytes, c.Salt, c.Nonce})
}

func SealRecoveryCopy(origin string, recipient DeliveryBinding, signer SigningPin, material []byte) (RecoveryCopy, string, error) {
	var salt [16]byte
	var nonce [12]byte
	randomBytes(salt[:])
	randomBytes(nonce[:])
	c := RecoveryCopy{recoveryFormat, 1, origin, recipient, signer.RecoverySigner, signer.Membership,
		len(material), b64(salt[:]), b64(nonce[:]), ""}
	aad, err := RecoveryCopyAAD(c)
	if err != nil {
		return RecoveryCopy{}, "", Corrupt
	}
	phrase := GenerateRecoveryPhrase()
	password := []byte(phrase)
	defer clear(password)
	key := argonSecret(password, salt[:])
	defer clear(key)
	aead, err := gcm(key)
	if err != nil {
		return RecoveryCopy{}, "", err
	}
	c.Ciphertext = b64(aead.Seal(nil, nonce[:], material, aad))
	return c, phrase, nil
}

func OpenRecoveryCopy(data []byte, key KeyDomain, origin, owner, phrase string) ([]byte, RecoveryCopy, error) {
	if !utf8.ValidString(phrase) || utf16Length(phrase) > 256 {
		return nil, RecoveryCopy{}, RecoveryRequired
	}
	normalized := NormalizeRecoveryPhrase(phrase)
	if len(strings.Split(normalized, " ")) != 12 {
		return nil, RecoveryCopy{}, RecoveryRequired
	}
	var c RecoveryCopy
	if Decode(data, &c) != nil || !c.headerValid() || !encoded(c.Ciphertext, c.IdentityBytes+16) ||
		c.Origin != origin || c.Recipient.OwnerID != owner || !c.Recipient.Key.sameDomain(key) {
		return nil, RecoveryCopy{}, RecoveryRequired
	}
	aad, err := RecoveryCopyAAD(c)
	if err != nil {
		return nil, RecoveryCopy{}, RecoveryRequired
	}
	salt, err := Bytes(c.Salt, 16)
	if err != nil {
		return nil, RecoveryCopy{}, RecoveryRequired
	}
	password := []byte(normalized)
	defer clear(password)
	derived := argonSecret(password, salt)
	defer clear(derived)
	aead, err := gcm(derived)
	if err != nil {
		return nil, RecoveryCopy{}, RecoveryRequired
	}
	material, err := openGCM(aead, c.Nonce, c.Ciphertext, aad)
	if err != nil {
		return nil, RecoveryCopy{}, RecoveryRequired
	}
	return material, c, nil
}
