// Package conformancebridge is compiled only into the conformance test bindings.
package conformancebridge

import (
	"encoding/base64"
	"strconv"

	"github.com/visomi-dev/visomi-stack/libs/go/vault"
	"github.com/visomi-dev/visomi-stack/libs/go/vault/internal/conformance"
)

type FixtureResult struct {
	Count   string
	Failure string
}

// CheckFixture takes a JSON object of fixture filenames and base64 file bytes.
func CheckFixture(name string, bundle []byte) *FixtureResult {
	count, err := checkFixture(name, bundle)
	if err != nil {
		return &FixtureResult{Failure: err.Error()}
	}
	return &FixtureResult{Count: count}
}

func checkFixture(name string, bundle []byte) (count string, err error) {
	defer func() {
		if recover() != nil {
			count, err = "", vault.CryptoUnavailable
		}
	}()
	var encoded map[string]string
	if len(bundle) > 1024*1024 || vault.Decode(bundle, &encoded) != nil {
		return "", vault.Malformed
	}
	files := make(map[string][]byte, len(encoded))
	for name, content := range encoded {
		data, err := base64.StdEncoding.Strict().DecodeString(content)
		if err != nil || base64.StdEncoding.EncodeToString(data) != content {
			return "", vault.Malformed
		}
		files[name] = data
	}
	n, err := conformance.Check(name, files)
	if err != nil {
		return "", err
	}
	return strconv.Itoa(n), nil
}
