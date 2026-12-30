package vault_test

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/visomi-dev/visomi-stack/libs/go/vault/internal/conformance"
)

func TestConformance(t *testing.T) {
	expected := map[string]int{
		"crypto-v1.json": 2, "data-matrix-v1.json": 7, "devices-v1.json": 2, "devices-history-v1.json": 3,
		"pin-v1.json": 1, "negative-v1.json": 19, "checkpoint-v1.json": 7, "sync-v1.json": 44,
	}
	const directory = "../../shared/db/fixtures"
	matches, err := filepath.Glob(filepath.Join(directory, "*.json"))
	if err != nil || len(matches) != len(expected) {
		t.Fatalf("fixture count: got %d with error %v, want %d", len(matches), err, len(expected))
	}
	files := make(map[string][]byte, len(matches))
	for _, path := range matches {
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		files[filepath.Base(path)] = data
	}
	for file, count := range expected {
		t.Run(file, func(t *testing.T) {
			got, err := conformance.Check(file, files)
			if err != nil {
				t.Fatal(err)
			}
			if got != count {
				t.Fatalf("executed %d cases, want %d", got, count)
			}
		})
	}
}
