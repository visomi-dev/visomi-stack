package conformance

import (
	"bytes"
	"sort"

	"github.com/visomi-dev/visomi-stack/libs/go/vault"
)

type negativeCase struct {
	ID        string         `json:"id"`
	Base      string         `json:"base"`
	Expected  string         `json:"expected"`
	Overrides map[string]raw `json:"overrides"`
	Parse     string         `json:"parse"`
	Open      string         `json:"open"`
}

func (s *suite) negative() {
	f := read[struct {
		Data       []negativeCase `json:"data"`
		Wraps      []negativeCase `json:"wraps"`
		Deliveries []negativeCase `json:"deliveries"`
	}](s, s.file("negative-v1.json"))
	matrix := make(map[string]matrixRow)
	for _, row := range read[[]matrixRow](s, s.file("data-matrix-v1.json")) {
		matrix[row.ID] = row
	}
	for _, row := range f.Data {
		s.test(row.ID, func() {
			base, ok := matrix[row.Base]
			s.check(ok, "unknown base data row")
			expected := base
			if row.Expected != "" {
				expected, ok = matrix[row.Expected]
				s.check(ok, "unknown expected data row")
			}
			e, err := vault.DeserializeDataEnvelope([]byte(expected.Serialized))
			s.require(err)
			modified := patch(s, []byte(base.Serialized), row.Overrides,
				[]string{"format", "version", "algorithm", "context", "nonce", "ciphertext"})
			_, err = vault.DeserializeDataEnvelope(modified)
			s.code(err, row.Parse)
			_, err = s.invoke("open", map[string]any{"key": b64(s.hex(base.DataKeyHex)),
				"context": e.Context, "envelope": raw(modified)})
			s.code(err, row.Open)
		})
	}

	crypto := read[cryptoFixture](s, s.file("crypto-v1.json"))
	base, err := vault.ParseWrappedKey(crypto.Wrapped)
	s.require(err)
	for _, row := range f.Wraps {
		s.test(row.ID, func() {
			modified := patch(s, crypto.Wrapped, row.Overrides,
				[]string{"format", "version", "algorithm", "kdf", "context", "salt", "nonce", "ciphertext"})
			_, err := vault.ParseWrappedKey(modified)
			s.code(err, row.Parse)
			_, err = s.invoke("unwrap", map[string]any{"wrapped": raw(modified),
				"context": base.Context, "secret": b64(s.hex(crypto.SecretHex))})
			s.code(err, row.Open)
		})
	}

	devices := read[deviceFixture](s, s.file("devices-v1.json"))
	history := read[historyFixture](s, s.file("devices-history-v1.json"))
	s.check(len(history.History) > 0, "history is empty")
	deliveries := map[string]raw{"enrollment": devices.Delivery, "current": history.Delivery, "historical": history.History[0]}
	for _, row := range f.Deliveries {
		s.test(row.ID, func() {
			base, ok := deliveries[row.Base]
			s.check(ok, "unknown base delivery")
			expected := base
			if row.Expected != "" {
				expected, ok = deliveries[row.Expected]
				s.check(ok, "unknown expected delivery")
			}
			d, err := vault.ParseDelivery(expected)
			s.require(err)
			modified := patch(s, base, row.Overrides, []string{"format", "version", "algorithm", "binding", "ciphertext"})
			_, err = vault.ParseDelivery(modified)
			s.code(err, row.Parse)
			_, err = s.invoke("open-delivery", map[string]any{"delivery": raw(modified),
				"binding": d.Binding, "privateKey": devices.EncryptionPrivate})
			s.code(err, row.Open)
		})
	}
}

// Compact JSON with the base schema's member order. The raw replacement's
// nested member order is kept as recorded in the fixture.
func patch(s *suite, base []byte, overrides map[string]raw, order []string) []byte {
	fields := read[map[string]raw](s, base)
	for name, value := range overrides {
		fields[name] = value
	}
	var out bytes.Buffer
	out.WriteByte('{')
	add := func(name string) {
		value, ok := fields[name]
		if !ok {
			return
		}
		if out.Len() > 1 {
			out.WriteByte(',')
		}
		s.require(value.Compact())
		out.Write(wire(s, name))
		out.WriteByte(':')
		out.Write(value)
		delete(fields, name)
	}
	for _, name := range order {
		add(name)
	}
	extra := make([]string, 0, len(fields))
	for name := range fields {
		extra = append(extra, name)
	}
	sort.Strings(extra)
	for _, name := range extra {
		add(name)
	}
	out.WriteByte('}')
	return out.Bytes()
}
