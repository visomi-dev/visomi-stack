//go:build conformance

package main

/*
#include "abi.h"
*/
import "C"

import (
	"unsafe"

	"github.com/visomi-dev/visomi-stack/libs/go/vault"
	"github.com/visomi-dev/visomi-stack/libs/go/vault/conformancebridge"
)

//export VaultCheckFixture
func VaultCheckFixture(name *C.char, nameLen C.size_t, input unsafe.Pointer, inputLen C.size_t, output *C.VaultResult) {
	run(output, func() ([]byte, error) {
		if name == nil || nameLen == 0 || nameLen > 64 || inputLen > 1024*1024 {
			return nil, vault.Malformed
		}
		data, err := copyInput(input, inputLen)
		if err != nil {
			return nil, err
		}
		result := conformancebridge.CheckFixture(C.GoStringN(name, C.int(nameLen)), data)
		if result.Failure != "" {
			return nil, vault.Code(result.Failure)
		}
		return []byte(result.Count), nil
	})
}
