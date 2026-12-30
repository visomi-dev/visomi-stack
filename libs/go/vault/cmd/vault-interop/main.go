// vault-interop exchanges synthetic interoperability test messages over stdio.
package main

import (
	"bufio"
	"encoding/json/jsontext"
	json "encoding/json/v2"
	"os"

	"github.com/visomi-dev/visomi-stack/libs/go/vault"
	"github.com/visomi-dev/visomi-stack/libs/go/vault/vaultbridge"
)

type request struct {
	Operation string         `json:"operation"`
	Input     jsontext.Value `json:"input"`
}

type response struct {
	Error  string `json:"error"`
	Output []byte `json:"output"`
}

func main() {
	input := bufio.NewScanner(os.Stdin)
	input.Buffer(make([]byte, 4096), 2*1024*1024)
	session := vaultbridge.NewSession()
	defer session.Close()
	for input.Scan() {
		var req request
		err := vault.Decode(input.Bytes(), &req)
		reply := response{Error: vault.ErrorCode(err)}
		if err == nil {
			result := session.Invoke(req.Operation, req.Input)
			reply = response{result.Code, result.Data}
		}
		if err := json.MarshalWrite(os.Stdout, reply); err != nil {
			os.Exit(1)
		}
		if _, err := os.Stdout.WriteString("\n"); err != nil {
			os.Exit(1)
		}
	}
	if input.Err() != nil {
		os.Exit(1)
	}
}
