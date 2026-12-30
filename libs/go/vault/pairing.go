package vault

import (
	"crypto/rand"
	"fmt"
	"math/big"
	"sync"

	"github.com/bytemare/opaque"
)

type PairingIdentifiers struct {
	Client string `json:"client"`
	Server string `json:"server"`
}

func PairingCodeIdentifiers(proof DeviceProof, signer SigningPin) (PairingIdentifiers, error) {
	if !proof.valid() || !signer.valid() {
		return PairingIdentifiers{}, Malformed
	}
	message, err := DeviceProofMessage(proof.DeviceChallenge)
	if err != nil {
		return PairingIdentifiers{}, err
	}
	const format = "visomi.vault-pairing-code"
	k := proof.Key
	identifier := func(role string, device ...any) (string, error) {
		tuple := []any{format, 2, role, proof.OwnerID, k.Product, k.Domain, k.Scope.tuple(), k.Generation, proof.RequestID}
		wire, err := encode(append(tuple, device...))
		if err != nil {
			return "", err
		}
		return format + ".v2:" + role + ":" + digest(wire), nil
	}
	client, err := identifier("recipient", proof.DeviceID, digest(message), proof.Proof)
	if err != nil {
		return PairingIdentifiers{}, err
	}
	server, err := identifier("approver", signer.DeviceID, signer.Signing, signer.Membership.Epoch, signer.Membership.Checkpoint)
	return PairingIdentifiers{client, server}, err
}

func GeneratePairingCode() (string, error) {
	number, err := rand.Int(rand.Reader, big.NewInt(100000000))
	if err != nil {
		return "", CryptoUnavailable
	}
	return fmt.Sprintf("%08d", number.Int64()), nil
}

func validPairingCode(code string) bool {
	if len(code) != 8 {
		return false
	}
	for i := range len(code) {
		if code[i] < '0' || code[i] > '9' {
			return false
		}
	}
	return true
}

func pairingOptions() *opaque.ClientOptions {
	// Serenity's Ristretto suite stretches the 64-byte OPRF output to
	// 64 bytes with Argon2id v19, 16 zero salt bytes and four lanes.
	return &opaque.ClientOptions{KSFSalt: make([]byte, 16), KSFParameters: []uint64{3, 65536, 4}, KSFLength: 64}
}

type PairingRecipient struct {
	mu     sync.Mutex
	client *opaque.Client
}

// StartPairingRecipient starts a fresh, one-use exchange using eight ASCII digits.
func StartPairingRecipient(code string) (*PairingRecipient, string, error) {
	if !validPairingCode(code) {
		return nil, "", Corrupt
	}
	client, err := opaque.NewClient(nil)
	if err != nil {
		return nil, "", CryptoUnavailable
	}
	password := []byte(code)
	defer clear(password)
	ke1, err := client.GenerateKE1(password)
	if err != nil {
		client.ClearState()
		return nil, "", CryptoUnavailable
	}
	return &PairingRecipient{client: client}, b64(ke1.Serialize()), nil
}

func (r *PairingRecipient) take() *opaque.Client {
	r.mu.Lock()
	defer r.mu.Unlock()
	client := r.client
	r.client = nil
	return client
}

func (r *PairingRecipient) Clear() {
	if client := r.take(); client != nil {
		client.ClearState()
	}
}

// Finish consumes the recipient state even when authentication fails. The caller
// supplies its locally retained enrollment proof and the approver's signer pin.
func (r *PairingRecipient) Finish(proof DeviceProof, signer SigningPin, response string) (string, error) {
	client := r.take()
	if client == nil {
		return "", Corrupt
	}
	defer client.ClearState()
	ids, err := PairingCodeIdentifiers(proof, signer)
	if err != nil {
		return "", Corrupt
	}
	wire, err := Bytes(response, 320)
	if err != nil {
		return "", Corrupt
	}
	ke2, err := client.Deserialize.KE2(wire)
	if err != nil {
		return "", Corrupt
	}
	argonSlot.Lock()
	defer argonSlot.Unlock()
	ke3, session, export, err := client.GenerateKE3(ke2, []byte(ids.Client), []byte(ids.Server), pairingOptions())
	defer clear(session)
	defer clear(export)
	if err != nil {
		return "", Corrupt
	}
	return b64(ke3.Serialize()), nil
}

type PairingApprover struct {
	mu          sync.Mutex
	expectedMAC []byte
}

func StartPairingApprover(code string, proof DeviceProof, signer SigningPin, request string) (*PairingApprover, string, error) {
	if !validPairingCode(code) || !VerifyProof(proof) {
		return nil, "", Corrupt
	}
	ids, err := PairingCodeIdentifiers(proof, signer)
	if err != nil {
		return nil, "", Corrupt
	}
	wire, err := Bytes(request, 96)
	if err != nil {
		return nil, "", Corrupt
	}
	conf := opaque.DefaultConfiguration()
	server, err := conf.Server()
	if err != nil {
		return nil, "", CryptoUnavailable
	}
	ke1, err := server.Deserialize.KE1(wire)
	if err != nil {
		return nil, "", Corrupt
	}
	sk, pk := conf.KeyGen()
	clientID, serverID := []byte(ids.Client), []byte(ids.Server)
	material := &opaque.ServerKeyMaterial{PrivateKey: sk, PublicKeyBytes: pk.Encode(),
		OPRFGlobalSeed: conf.GenerateOPRFSeed(), Identity: serverID}
	defer material.Flush()
	if err := server.SetKeyMaterial(material); err != nil {
		return nil, "", CryptoUnavailable
	}
	client, err := conf.Client()
	if err != nil {
		return nil, "", CryptoUnavailable
	}
	defer client.ClearState()
	password := []byte(code)
	defer clear(password)
	registration, err := client.RegistrationInit(password)
	if err != nil {
		return nil, "", CryptoUnavailable
	}
	response, err := server.RegistrationResponse(registration, clientID, nil)
	if err != nil {
		return nil, "", CryptoUnavailable
	}
	argonSlot.Lock()
	defer argonSlot.Unlock()
	record, export, err := client.RegistrationFinalize(response, clientID, serverID, pairingOptions())
	defer clear(export)
	if err != nil {
		return nil, "", CryptoUnavailable
	}
	defer clear(record.MaskingKey)
	ke2, output, err := server.GenerateKE2(ke1, &opaque.ClientRecord{RegistrationRecord: record,
		CredentialIdentifier: clientID, ClientIdentity: clientID})
	if err != nil {
		return nil, "", Corrupt
	}
	defer clear(output.SessionSecret)
	return &PairingApprover{expectedMAC: output.ClientMAC}, b64(ke2.Serialize()), nil
}

func (a *PairingApprover) take() []byte {
	a.mu.Lock()
	defer a.mu.Unlock()
	mac := a.expectedMAC
	a.expectedMAC = nil
	return mac
}

func (a *PairingApprover) Clear() { clear(a.take()) }

func (a *PairingApprover) Finish(final string) error {
	mac := a.take()
	defer clear(mac)
	if len(mac) == 0 {
		return Corrupt
	}
	wire, err := Bytes(final, 64)
	if err != nil {
		return Corrupt
	}
	server, err := opaque.NewServer(nil)
	if err != nil {
		return CryptoUnavailable
	}
	ke3, err := server.Deserialize.KE3(wire)
	if err != nil || server.LoginFinish(ke3, mac) != nil {
		return Corrupt
	}
	return nil
}
