package vault

import (
	"bytes"
	json "encoding/json/v2"
	"os"
	"strings"
	"testing"
)

func TestWrappingUnicode(t *testing.T) {
	raw, err := os.ReadFile("../../shared/db/fixtures/crypto-v1.json")
	if err != nil {
		t.Fatal(err)
	}
	var f struct {
		Wrapped WrappedKey `json:"wrapped"`
	}
	if err := json.Unmarshal(raw, &f); err != nil {
		t.Fatal(err)
	}
	context := f.Wrapped.Context
	context.Origin = "<>&\u2028\u2029\n\"\\😀"
	aad, err := WrappingAAD(context)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.HasSuffix(aad, []byte("\"<>&\u2028\u2029\\n\\\"\\\\😀\"]")) {
		t.Fatalf("unexpected JSON string escaping: %q", aad)
	}
	context.Origin = strings.Repeat("😀", 256)
	if _, err := WrappingAAD(context); err != nil {
		t.Fatal(err)
	}
	context.Origin += "a"
	if _, err := WrappingAAD(context); err != Malformed {
		t.Fatalf("overlong UTF-16 origin: got %v", err)
	}
}

func FuzzDataEnvelope(f *testing.F) {
	raw, err := os.ReadFile("../../shared/db/fixtures/data-matrix-v1.json")
	if err != nil {
		f.Fatal(err)
	}
	var rows []struct {
		Serialized string `json:"serialized"`
	}
	if err := json.Unmarshal(raw, &rows); err != nil {
		f.Fatal(err)
	}
	for _, row := range rows {
		f.Add([]byte(row.Serialized))
	}
	first := rows[0].Serialized
	invalid := []string{
		strings.Replace(first, "\"version\":1", "\"version\":1,\"version\":1", 1),
		strings.Replace(first, "\"nonce\":", "\"Nonce\":", 1),
		strings.Replace(first, "\"nonce\":", "\"extra\":null,\"nonce\":", 1),
		strings.Replace(first, "\"previousCheckpoint\":null", "\"previousCheckpoint\":null,\"previousCheckpoint\":null", 1),
		first + "{}",
		first + " ",
		"{\"version\":\"1\"}",
		"{\"version\":null}",
	}
	for _, seed := range invalid {
		if _, err := DeserializeDataEnvelope([]byte(seed)); err == nil {
			f.Fatalf("accepted invalid seed %q", seed)
		}
		f.Add([]byte(seed))
	}
	f.Fuzz(func(t *testing.T, data []byte) {
		e, err := DeserializeDataEnvelope(data)
		if err != nil {
			return
		}
		canonical, err := SerializeDataEnvelope(e)
		if err != nil || !bytes.Equal(canonical, data) {
			t.Fatal("accepted a noncanonical data envelope")
		}
	})
}
