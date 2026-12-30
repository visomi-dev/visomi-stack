// Package main exports the Windows-compatible C ABI for vaultbridge.
package main

/*
#include "abi.h"
*/
import "C"

import (
	"runtime/cgo"
	"unsafe"

	"github.com/visomi-dev/visomi-stack/libs/go/vault"
	"github.com/visomi-dev/visomi-stack/libs/go/vault/vaultbridge"
)

const maxFrame = 150 * 1024 * 1024

//export VaultNew
func VaultNew() (handle C.uintptr_t) {
	defer func() {
		if recover() != nil {
			handle = 0
		}
	}()
	return C.uintptr_t(cgo.NewHandle(vaultbridge.NewSession()))
}

//export VaultClose
func VaultClose(handle C.uintptr_t) (ok C.int) {
	defer func() {
		if recover() != nil {
			ok = 0
		}
	}()
	h := cgo.Handle(handle)
	h.Value().(*vaultbridge.Session).Close()
	h.Delete()
	return 1
}

//export VaultInvoke
func VaultInvoke(handle C.uintptr_t, operation *C.char, operationLen C.size_t, input unsafe.Pointer, inputLen C.size_t, output *C.VaultResult) {
	run(output, func() ([]byte, error) {
		if operation == nil || operationLen == 0 || operationLen > 64 {
			return nil, vault.Malformed
		}
		data, err := copyInput(input, inputLen)
		if err != nil {
			return nil, err
		}
		defer clear(data)
		session := cgo.Handle(handle).Value().(*vaultbridge.Session)
		result := session.Invoke(C.GoStringN(operation, C.int(operationLen)), data)
		if result.Code != "" {
			return nil, vault.Code(result.Code)
		}
		return result.Data, nil
	})
}

func copyInput(input unsafe.Pointer, n C.size_t) ([]byte, error) {
	if n > maxFrame {
		return nil, vault.QuotaExceeded
	}
	if input == nil && n != 0 {
		return nil, vault.Malformed
	}
	return C.GoBytes(input, C.int(n)), nil
}

func run(output *C.VaultResult, call func() ([]byte, error)) {
	if output == nil {
		return
	}
	*output = C.VaultResult{}
	defer func() {
		if recover() != nil {
			output.error = C.CString(string(vault.CryptoUnavailable))
		}
	}()
	data, err := call()
	if err != nil {
		output.error = C.CString(vault.ErrorCode(err))
		return
	}
	defer clear(data)
	if len(data) != 0 {
		output.data = C.CBytes(data)
		output.len = C.size_t(len(data))
	}
}

// VaultFree clears and releases the allocations associated with the result.
// Only pass an intact result initialized by VaultInvoke, with exclusive access.
//
//export VaultFree
func VaultFree(output *C.VaultResult) {
	if output == nil {
		return
	}
	if output.data != nil {
		clear(unsafe.Slice((*byte)(output.data), int(output.len)))
		C.free(output.data)
	}
	if output.error != nil {
		C.free(unsafe.Pointer(output.error))
	}
	*output = C.VaultResult{}
}

func main() {}
