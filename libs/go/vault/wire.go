// Package vault implements the persistence wire protocol and client cryptographic operations.
package vault

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/json/jsontext"
	json "encoding/json/v2"
	"errors"
	"math"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

// Code is a stable protocol error. It contains no wire data.
type Code string

func (c Code) Error() string { return string(c) }

const (
	Malformed          Code = "malformed"
	UnsupportedVersion Code = "unsupported-version"
	ContextMismatch    Code = "context-mismatch"
	IntegrityFailure   Code = "integrity-failure"
	KeyInvalid         Code = "key-invalid"
	QuotaExceeded      Code = "quota-exceeded"
	CryptoUnavailable  Code = "crypto-unavailable"
)

func ErrorCode(err error) string {
	if err == nil {
		return ""
	}
	var code Code
	if errors.As(err, &code) {
		return string(code)
	}
	return string(CryptoUnavailable)
}

// Decode rejects duplicate names, unknown members, invalid UTF-8, case aliases
// and trailing values. Protocol parsers additionally enforce semantic constraints.
func Decode(data []byte, dst any) error {
	if err := json.Unmarshal(data, dst, json.RejectUnknownMembers(true), wireIntegers); err != nil {
		return Malformed
	}
	return nil
}

// Object schemas accept any JSON number spelling that evaluates to the same
// safe integer in JavaScript. The canonical text decoder separately checks spelling.
var wireIntegers = json.WithUnmarshalers(json.UnmarshalFunc(func(data []byte, out *int) error {
	n, err := strconv.ParseFloat(string(data), 64)
	const maxSafe = 1<<53 - 1
	if err != nil || math.Trunc(n) != n || n < -maxSafe || n > maxSafe ||
		(strconv.IntSize == 32 && (n < math.MinInt32 || n > math.MaxInt32)) {
		return Malformed
	}
	*out = int(n)
	return nil
}))

func randomBytes(dst []byte) {
	// crypto/rand.Read fills dst completely or terminates the process.
	_, _ = rand.Read(dst)
}

// encode uses compact JSON without HTML or JavaScript escaping. Protocol
// messages use ordered tuples and struct fields.
func encode(value any) ([]byte, error) {
	data, err := json.Marshal(value)
	if err != nil {
		return nil, Malformed
	}
	return data, nil
}

// Bytes decodes nonempty canonical unpadded base64url of the specified size.
func Bytes(value string, size int) ([]byte, error) {
	if !encoded(value, size) {
		return nil, Malformed
	}
	data, err := base64.RawURLEncoding.Strict().DecodeString(value)
	if err != nil {
		return nil, Malformed
	}
	return data, nil
}

func b64(value []byte) string { return base64.RawURLEncoding.EncodeToString(value) }

const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"

func encoded(value string, size int) bool {
	return len(value) == base64.RawURLEncoding.EncodedLen(size) && isBase64(value)
}

func isBase64(value string) bool {
	if value == "" {
		return false
	}
	for i := 0; i < len(value); i++ {
		c := value[i]
		if !(c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '-' || c == '_') {
			return false
		}
	}
	last := strings.IndexByte(alphabet, value[len(value)-1])
	switch len(value) % 4 {
	case 0:
		return true
	case 2:
		return last&15 == 0
	case 3:
		return last&3 == 0
	default:
		return false
	}
}

func utf16Length(s string) int {
	n := 0
	for _, r := range s {
		n++
		if r > 0xffff {
			n++
		}
	}
	return n
}

func textLength(s string, min, max int) bool {
	n := utf16Length(s)
	return utf8.ValidString(s) && n >= min && n <= max
}

var (
	uuid  = regexp.MustCompile(`^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$`)
	name  = regexp.MustCompile(`^[a-z][a-z0-9-]{0,63}$`)
	token = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)
)

func counter(n int) bool { return n >= 1 && n <= 2147483647 }

type Scope struct {
	Kind       string
	TenantID   string
	GroupID    string
	ResourceID string
}

func (s Scope) valid() bool {
	if !uuid.MatchString(s.TenantID) {
		return false
	}
	switch s.Kind {
	case "tenant":
		return s.GroupID == "" && s.ResourceID == ""
	case "group":
		return uuid.MatchString(s.GroupID) && s.ResourceID == ""
	case "resource":
		return (s.GroupID == "" || uuid.MatchString(s.GroupID)) && uuid.MatchString(s.ResourceID)
	default:
		return false
	}
}

type scopeWire struct {
	Kind       string         `json:"kind"`
	TenantID   string         `json:"tenantId"`
	GroupID    jsontext.Value `json:"groupId,omitzero"`
	ResourceID jsontext.Value `json:"resourceId,omitzero"`
}

func (s Scope) MarshalJSON() ([]byte, error) {
	if !s.valid() {
		return nil, Malformed
	}
	w := scopeWire{Kind: s.Kind, TenantID: s.TenantID}
	switch s.Kind {
	case "group":
		w.GroupID = jsontext.Value(`"` + s.GroupID + `"`)
	case "resource":
		w.GroupID = jsontext.Value("null")
		if s.GroupID != "" {
			w.GroupID = jsontext.Value(`"` + s.GroupID + `"`)
		}
		w.ResourceID = jsontext.Value(`"` + s.ResourceID + `"`)
	}
	return encode(w)
}

func (s *Scope) UnmarshalJSON(data []byte) error {
	var w scopeWire
	if err := Decode(data, &w); err != nil {
		return err
	}
	out := Scope{Kind: w.Kind, TenantID: w.TenantID}
	switch w.Kind {
	case "tenant":
		if w.GroupID != nil || w.ResourceID != nil {
			return Malformed
		}
	case "group":
		if w.ResourceID != nil || Decode(w.GroupID, &out.GroupID) != nil {
			return Malformed
		}
	case "resource":
		if Decode(w.GroupID, &out.GroupID) != nil || Decode(w.ResourceID, &out.ResourceID) != nil {
			return Malformed
		}
		if out.GroupID == "" && string(w.GroupID) != "null" {
			return Malformed
		}
	}
	if !out.valid() {
		return Malformed
	}
	*s = out
	return nil
}

func (s Scope) tuple() [4]any {
	out := [4]any{s.Kind, s.TenantID, nil, nil}
	if s.GroupID != "" {
		out[2] = s.GroupID
	}
	if s.ResourceID != "" {
		out[3] = s.ResourceID
	}
	return out
}

func (s Scope) contains(target Scope) bool {
	if s.TenantID != target.TenantID {
		return false
	}
	switch s.Kind {
	case "tenant":
		return true
	case "group":
		return target.Kind != "tenant" && s.GroupID == target.GroupID
	default:
		return target == s
	}
}

type KeyDomain struct {
	Product    string `json:"product"`
	Domain     string `json:"domain"`
	Scope      Scope  `json:"scope"`
	Generation int    `json:"generation"`
}

func (k KeyDomain) valid() bool {
	return name.MatchString(k.Product) && name.MatchString(k.Domain) && k.Scope.valid() && counter(k.Generation)
}

func (k KeyDomain) sameDomain(other KeyDomain) bool {
	return k.Product == other.Product && k.Domain == other.Domain && k.Scope == other.Scope
}

// shape checks required and optional member presence before typed decoding.
func shape(data []byte, required, optional string) bool {
	var fields map[string]jsontext.Value
	if Decode(data, &fields) != nil || fields == nil {
		return false
	}
	for _, key := range strings.Fields(required) {
		if fields[key] == nil {
			return false
		}
		delete(fields, key)
	}
	for _, key := range strings.Fields(optional) {
		if string(fields[key]) == "null" {
			return false
		}
		delete(fields, key)
	}
	return len(fields) == 0
}

func textValue(s string) any {
	if s == "" {
		return nil
	}
	return s
}

func pointerValue(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}
