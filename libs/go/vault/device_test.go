package vault

import (
	"bytes"
	"slices"
	json "encoding/json/v2"
	"os"
	"strings"
	"testing"
)

func TestIdentityRecoveryCopy(t *testing.T) {
	data, err := os.ReadFile("../../shared/db/fixtures/devices-v1.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Challenge  DeviceChallenge `json:"challenge"`
		Signing    string          `json:"signingPrivatePkcs8"`
		Encryption string          `json:"encryptionPrivatePkcs8"`
	}
	if err := json.Unmarshal(data, &fixture); err != nil {
		t.Fatal(err)
	}
	signing, err := Bytes(fixture.Signing, len(fixture.Signing)*6/8)
	if err != nil {
		t.Fatal(err)
	}
	encryption, err := Bytes(fixture.Encryption, len(fixture.Encryption)*6/8)
	if err != nil {
		t.Fatal(err)
	}
	identity, err := ImportIdentity(signing, encryption)
	if err != nil {
		t.Fatal(err)
	}
	challenge := fixture.Challenge
	proof, err := identity.Prove(challenge)
	if err != nil || !VerifyProof(proof) {
		t.Fatalf("could not sign and verify possession: %v", err)
	}
	genesis, err := identity.SignMembership(
		MembershipPayload{OwnerID: challenge.OwnerID, Key: challenge.Key, Epoch: 1, Signer: challenge.DeviceID,
			Change: MembershipChange{Kind: "bootstrap", Proof: &proof, MemberKind: "device"}},
		nil,
	)
	if err != nil {
		t.Fatal(err)
	}
	log, err := encode(MembershipLog{challenge.OwnerID, []MembershipRecord{genesis}})
	if err != nil {
		t.Fatal(err)
	}
	pin := MembershipPin{1, genesis.Next}
	membership, err := VerifyMembershipLog(log, pin, challenge.OwnerID, challenge.Key)
	if err != nil || membership.Head().Pin != pin {
		t.Fatalf("genesis verification failed: %v", err)
	}

	material, err := identity.ExportMaterial()
	if err != nil {
		t.Fatal(err)
	}
	defer clear(material)
	recipient, err := Recipient(challenge, challenge.Key)
	if err != nil {
		t.Fatal(err)
	}
	const origin = "https://vault.example"
	signer := SigningPin{RecoverySigner{challenge.DeviceID, challenge.Keys.Signing}, pin}
	copy, phrase, err := SealRecoveryCopy(origin, recipient, signer, material)
	if err != nil {
		t.Fatal(err)
	}
	words := strings.Split(phrase, " ")
	if len(words) != 12 || len(recoveryWords) != 7776 {
		t.Fatal("recovery word count differs")
	}
	for _, word := range words {
		if !slices.Contains(recoveryWords, word) {
			t.Fatal("recovery word outside EFF list")
		}
	}
	wire, err := encode(copy)
	if err != nil {
		t.Fatal(err)
	}
	variant := "\ufeff" + strings.Join(strings.Fields(strings.ToUpper(phrase)), "\u2028\t") + "\u3000"
	opened, _, err := OpenRecoveryCopy(wire, challenge.Key, origin, challenge.OwnerID, variant)
	if err != nil || !bytes.Equal(opened, material) {
		t.Fatalf("recovery open failed: %v", err)
	}
	defer clear(opened)
	restored, err := RestoreIdentity(opened)
	if err != nil {
		t.Fatal(err)
	}
	keys, err := restored.PublicKeys()
	if err != nil || keys != challenge.Keys {
		t.Fatalf("recovery keys differ: %v", err)
	}
	if _, _, err := OpenRecoveryCopy(wire, challenge.Key, "https://other.example", challenge.OwnerID, phrase); err != RecoveryRequired {
		t.Fatalf("cross-origin recovery returned %v", err)
	}
}
