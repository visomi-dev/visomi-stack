// Package conformance runs the shared synthetic fixtures in native test binaries.
package conformance

import (
	"bytes"
	"encoding/base64"
	"encoding/hex"
	"encoding/json/jsontext"
	json "encoding/json/v2"
	"fmt"

	"github.com/visomi-dev/visomi-stack/libs/go/vault"
	"github.com/visomi-dev/visomi-stack/libs/go/vault/vaultbridge"
)

type raw = jsontext.Value

type suite struct {
	files  map[string][]byte
	caseID string
	count  int
	bridge *vaultbridge.Session
}

type failure string

func (s *suite) check(ok bool, detail string) {
	if !ok {
		panic(failure(s.caseID + " " + detail))
	}
}

func (s *suite) require(err error) {
	s.check(err == nil, "unexpected error: "+vault.ErrorCode(err))
}

func (s *suite) equal(actual []byte, expected []byte) {
	s.check(bytes.Equal(actual, expected), "bytes differ")
}

func (s *suite) code(err error, expected string) {
	got := vault.ErrorCode(err)
	if got == "" {
		got = "ok"
	}
	s.check(got == expected, fmt.Sprintf("got %q, expected %q", got, expected))
}

func (s *suite) test(id string, fn func()) {
	s.caseID = id
	fn()
	s.count++
}

func read[T any](s *suite, data []byte) T {
	var value T
	s.require(vault.Decode(data, &value))
	return value
}

func (s *suite) file(name string) []byte {
	data, ok := s.files[name]
	s.check(ok && len(data) > 0, "missing fixture "+name)
	return data
}

func wire(s *suite, value any) []byte {
	data, err := json.Marshal(value, json.Deterministic(true))
	s.require(err)
	return data
}

func (s *suite) invoke(operation string, args any) ([]byte, error) {
	result := s.bridge.Invoke(operation, wire(s, args))
	if result.Code != "" {
		return nil, vault.Code(result.Code)
	}
	return result.Data, nil
}

func (s *suite) call(operation string, args any) []byte {
	data, err := s.invoke(operation, args)
	s.require(err)
	return data
}

func (s *suite) hex(value string) []byte {
	raw, err := hex.DecodeString(value)
	s.require(err)
	return raw
}

func (s *suite) bytes(value string) []byte {
	raw, err := vault.Bytes(value, len(value)*6/8)
	s.require(err)
	return raw
}

func b64(value []byte) string { return base64.RawURLEncoding.EncodeToString(value) }

// Check executes one fixture file's cases. For cases based on earlier vectors,
// files provides the exact bytes of the referenced fixture files as well.
func Check(name string, files map[string][]byte) (count int, err error) {
	s := &suite{files: files, caseID: name, bridge: vaultbridge.NewSession()}
	defer s.bridge.Close()
	defer func() {
		if cause := recover(); cause != nil {
			if detail, ok := cause.(failure); ok {
				err = fmt.Errorf("%s: %s", name, detail)
				return
			}
			err = fmt.Errorf("%s: unexpected conformance panic", name)
		}
	}()
	switch name {
	case "crypto-v1.json":
		s.crypto()
	case "data-matrix-v1.json":
		s.matrix()
	case "devices-v1.json":
		s.devices()
	case "devices-history-v1.json":
		s.history()
	case "pin-v1.json":
		s.pin()
	case "negative-v1.json":
		s.negative()
	case "checkpoint-v1.json":
		s.checkpoint()
	case "sync-v1.json":
		s.sync()
	default:
		return 0, fmt.Errorf("unknown conformance fixture")
	}
	return s.count, nil
}

type cryptoFixture struct {
	Status                string `json:"status"`
	Reference             string `json:"reference"`
	DataKeyHex            string `json:"dataKeyHex"`
	SecretHex             string `json:"secretHex"`
	PlaintextHex          string `json:"plaintextHex"`
	DataAAD               string `json:"dataAad"`
	WrappingAAD           string `json:"wrappingAad"`
	DerivedWrappingKeyHex string `json:"derivedWrappingKeyHex"`
	Data                  raw    `json:"data"`
	Wrapped               raw    `json:"wrapped"`
}

func (s *suite) crypto() {
	f := read[cryptoFixture](s, s.file("crypto-v1.json"))
	key, secret := s.hex(f.DataKeyHex), s.hex(f.SecretHex)
	s.test("data", func() {
		e, err := vault.ParseDataEnvelope(f.Data)
		s.require(err)
		aad, err := vault.DataAAD(e.Context)
		s.require(err)
		s.equal(aad, []byte(f.DataAAD))
		plaintext := s.call("open", map[string]any{"key": b64(key), "context": e.Context, "envelope": f.Data})
		s.equal(plaintext, s.hex(f.PlaintextHex))
	})
	s.test("wrap", func() {
		w, err := vault.ParseWrappedKey(f.Wrapped)
		s.require(err)
		aad, err := vault.WrappingAAD(w.Context)
		s.require(err)
		s.equal(aad, []byte(f.WrappingAAD))
		derived, err := vault.DeriveWrappingKey(secret, w.Context, w.Salt)
		s.require(err)
		s.equal(derived, s.hex(f.DerivedWrappingKeyHex))
		dek := s.call("unwrap", map[string]any{"secret": b64(secret), "context": w.Context, "wrapped": f.Wrapped})
		s.equal(dek, key)
	})
}

type matrixRow struct {
	ID           string `json:"id"`
	DataKeyHex   string `json:"dataKeyHex"`
	PlaintextHex string `json:"plaintextHex"`
	AAD          string `json:"aad"`
	Serialized   string `json:"serialized"`
}

func (s *suite) matrix() {
	for _, row := range read[[]matrixRow](s, s.file("data-matrix-v1.json")) {
		s.test(row.ID, func() {
			e, err := vault.DeserializeDataEnvelope([]byte(row.Serialized))
			s.require(err)
			aad, err := vault.DataAAD(e.Context)
			s.require(err)
			s.equal(aad, []byte(row.AAD))
			s.equal(s.call("deserialize", map[string]string{"envelope": row.Serialized}), []byte(row.Serialized))
			key := s.hex(row.DataKeyHex)
			plaintext := s.call("open", map[string]any{"key": b64(key), "context": e.Context, "envelope": raw(row.Serialized)})
			s.equal(plaintext, s.hex(row.PlaintextHex))
		})
	}
}

type deviceFixture struct {
	Status            string                `json:"status"`
	Message           string                `json:"message"`
	Label             string                `json:"label"`
	Challenge         vault.DeviceChallenge `json:"challenge"`
	Proof             string                `json:"proof"`
	Delivery          raw                   `json:"delivery"`
	SigningPrivate    string                `json:"signingPrivatePkcs8"`
	EncryptionPrivate string                `json:"encryptionPrivatePkcs8"`
}

type historyFixture struct {
	Status               string            `json:"status"`
	KeysFixture          string            `json:"keysFixture"`
	Message              string            `json:"message"`
	CurrentLabel         string            `json:"currentLabel"`
	HistoricalLabel      string            `json:"historicalLabel"`
	CurrentDataKeyHex    string            `json:"currentDataKeyHex"`
	HistoricalDataKeyHex string            `json:"historicalDataKeyHex"`
	Proof                vault.DeviceProof `json:"proof"`
	Delivery             raw               `json:"delivery"`
	History              []raw             `json:"history"`
}

func (s *suite) proof(p vault.DeviceProof, expectedMessage string) {
	msg, err := vault.DeviceProofMessage(p.DeviceChallenge)
	s.require(err)
	s.equal(msg, []byte(expectedMessage))
	s.equal(s.call("verify-proof", p), []byte("true"))
}

func (s *suite) delivery(data raw, challenge vault.DeviceChallenge, keys deviceFixture, label string, expected []byte) {
	d, err := vault.ParseDelivery(data)
	s.require(err)
	expectedBinding := read[vault.DeliveryBinding](s, s.call("recipient", map[string]any{
		"challenge": challenge, "key": d.Binding.Key,
	}))
	s.check(expectedBinding == d.Binding, "recipient binding differs")
	msg, err := vault.DeliveryLabel(d.Binding)
	s.require(err)
	s.equal(msg, []byte(label))
	opened := s.call("open-delivery", map[string]any{"privateKey": keys.EncryptionPrivate, "binding": expectedBinding, "delivery": data})
	s.equal(opened, expected)

	identity, err := vault.ImportIdentity(s.bytes(keys.SigningPrivate), s.bytes(keys.EncryptionPrivate))
	s.require(err)
	material, err := identity.ExportMaterial()
	s.require(err)
	defer clear(material)
	argument := map[string]any{"binding": expectedBinding, "delivery": data}
	args := map[string]any{"material": b64(material), "argument": argument}
	s.equal(s.call("identity-open-delivery", args), expected)
	expectedBinding.Key.Generation++
	argument["binding"] = expectedBinding
	_, err = s.invoke("identity-open-delivery", args)
	s.code(err, "context-mismatch")
}

func (s *suite) devices() {
	f := read[deviceFixture](s, s.file("devices-v1.json"))
	s.test("proof", func() {
		s.proof(vault.DeviceProof{DeviceChallenge: f.Challenge, Proof: f.Proof}, f.Message)
	})
	s.test("delivery", func() {
		s.delivery(f.Delivery, f.Challenge, f, f.Label, bytes.Repeat([]byte{7}, 32))
	})
}

func (s *suite) history() {
	f := read[historyFixture](s, s.file("devices-history-v1.json"))
	keys := read[deviceFixture](s, s.file(f.KeysFixture))
	s.test("proof", func() { s.proof(f.Proof, f.Message) })
	s.test("current", func() {
		s.delivery(f.Delivery, f.Proof.DeviceChallenge, keys, f.CurrentLabel, s.hex(f.CurrentDataKeyHex))
	})
	for index, delivery := range f.History {
		s.test(fmt.Sprintf("historical-%d", index), func() {
			s.delivery(delivery, f.Proof.DeviceChallenge, keys, f.HistoricalLabel, s.hex(f.HistoricalDataKeyHex))
		})
	}
}

func (s *suite) pin() {
	f := read[struct {
		Format     string `json:"format"`
		Version    int    `json:"version"`
		Method     string `json:"method"`
		PIN        string `json:"pin"`
		MethodID   string `json:"methodId"`
		Parameters struct {
			Parallelism int `json:"parallelism"`
			Memory      int `json:"memory"`
			Passes      int `json:"passes"`
			TagLength   int `json:"tagLength"`
		} `json:"parameters"`
		Secret string `json:"secret"`
	}](s, s.file("pin-v1.json"))
	s.test("argon2id", func() {
		p := f.Parameters
		s.check(f.Format == "visomi.pin-vector" && f.Version == 1 && f.Method == "pin-argon2id" &&
			p.Parallelism == 1 && p.Memory == 65536 && p.Passes == 3 && p.TagLength == 32, "PIN profile changed")
		s.equal(s.call("derive-pin", map[string]string{"pin": f.PIN, "methodId": f.MethodID}), s.bytes(f.Secret))
	})
}
