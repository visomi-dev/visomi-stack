package vault

import (
	"maps"
	"sort"
)

type MembershipChange struct {
	Kind       string       `json:"kind"`
	Proof      *DeviceProof `json:"proof,omitzero"`
	MemberKind string       `json:"memberKind,omitzero"`
	Delivery   *Delivery    `json:"delivery,omitzero"`
	History    []Delivery   `json:"history,omitzero"`
	DeviceIDs  []string     `json:"deviceIds,omitzero"`
	Deliveries []Delivery   `json:"deliveries,omitzero"`
}

func (c MembershipChange) valid() bool {
	switch c.Kind {
	case "bootstrap", "approve":
		if c.Proof == nil || !c.Proof.valid() || c.DeviceIDs != nil || c.Deliveries != nil {
			return false
		}
		if c.Kind == "bootstrap" {
			return c.MemberKind == "device" && c.Delivery == nil && c.History == nil
		}
		return (c.MemberKind == "device" || c.MemberKind == "recovery") && c.Delivery != nil &&
			c.Delivery.valid() && (c.History == nil || validDeliveries(c.History))
	case "revoke", "rotate":
		if c.Proof != nil || c.MemberKind != "" || c.Delivery != nil || c.History != nil {
			return false
		}
		if c.Kind == "rotate" {
			return c.DeviceIDs == nil && validDeliveries(c.Deliveries)
		}
		if c.Deliveries != nil || len(c.DeviceIDs) < 1 || len(c.DeviceIDs) > 64 {
			return false
		}
		for _, id := range c.DeviceIDs {
			if !uuid.MatchString(id) {
				return false
			}
		}
		return true
	default:
		return false
	}
}

func validDeliveries(deliveries []Delivery) bool {
	if len(deliveries) < 1 || len(deliveries) > 64 {
		return false
	}
	for _, delivery := range deliveries {
		if !delivery.valid() {
			return false
		}
	}
	return true
}

func (c *MembershipChange) UnmarshalJSON(data []byte) error {
	type change MembershipChange
	var value change
	if Decode(data, &value) != nil {
		return Malformed
	}
	required, optional := "kind", ""
	switch value.Kind {
	case "bootstrap":
		required += " proof memberKind"
	case "approve":
		required += " proof memberKind delivery"
		optional = "history"
	case "revoke":
		required += " deviceIds"
	case "rotate":
		required += " deliveries"
	default:
		return Malformed
	}
	if !shape(data, required, optional) || !MembershipChange(value).valid() {
		return Malformed
	}
	*c = MembershipChange(value)
	return nil
}

type MembershipPayload struct {
	OwnerID  string           `json:"ownerId"`
	Key      KeyDomain        `json:"key"`
	Epoch    int              `json:"epoch"`
	Signer   string           `json:"signer"`
	Previous *string          `json:"previous"`
	Change   MembershipChange `json:"change"`
}

func (p *MembershipPayload) UnmarshalJSON(data []byte) error {
	type payload MembershipPayload
	var value payload
	if !shape(data, "ownerId key epoch signer previous change", "") || Decode(data, &value) != nil ||
		!MembershipPayload(value).valid() {
		return Malformed
	}
	*p = MembershipPayload(value)
	return nil
}

func (p MembershipPayload) valid() bool {
	return uuid.MatchString(p.OwnerID) && p.Key.valid() && counter(p.Epoch) && uuid.MatchString(p.Signer) &&
		(p.Previous == nil || encoded(*p.Previous, 32)) && p.Change.valid()
}

type MembershipRecord struct {
	Version   int               `json:"version"`
	Payload   MembershipPayload `json:"payload"`
	Signature string            `json:"signature"`
	Next      string            `json:"next"`
}

type MembershipLog struct {
	OwnerID string             `json:"ownerId"`
	Records []MembershipRecord `json:"records"`
}

type MembershipMember struct {
	Challenge DeviceChallenge `json:"challenge"`
	Kind      string          `json:"memberKind"`
}

type MembershipHead struct {
	OwnerID            string                      `json:"ownerId"`
	Key                KeyDomain                   `json:"key"`
	Pin                MembershipPin               `json:"pin"`
	Members            map[string]MembershipMember `json:"members"`
	PreviouslyEnrolled map[string]bool             `json:"previouslyEnrolled"`
	Rotating           bool                        `json:"rotating"`
}

func MembershipMessage(p MembershipPayload) ([]byte, error) {
	if !p.valid() {
		return nil, Malformed
	}
	return encode([]any{"visomi.vault-membership-transition", 2, p.OwnerID, p.Key.Product, p.Key.Domain,
		p.Key.Scope.tuple(), p.Epoch, p.Key.Generation, p.Signer, p.Previous, p.Change})
}

func membershipCheckpoint(p MembershipPayload, members map[string]MembershipMember, message []byte) (string, error) {
	ids := make([]string, 0, len(members))
	for id := range members {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	summary := make([][4]string, 0, len(ids))
	for _, id := range ids {
		m := members[id]
		summary = append(summary, [4]string{id, m.Challenge.Keys.Signing, m.Challenge.Keys.Encryption, m.Kind})
	}
	data, err := encode([]any{"visomi.vault-membership", 2, p.OwnerID, p.Key.Product, p.Key.Domain,
		p.Key.Scope.tuple(), p.Epoch, p.Key.Generation, summary, p.Previous, digest(message)})
	if err != nil {
		return "", err
	}
	return digest(data), nil
}

func applyMembership(p MembershipPayload, prior *MembershipHead, message []byte) (MembershipHead, error) {
	c := p.Change
	next := MembershipHead{OwnerID: p.OwnerID, Key: p.Key, Members: make(map[string]MembershipMember),
		PreviouslyEnrolled: make(map[string]bool)}
	if c.Kind == "bootstrap" {
		if prior != nil || p.Previous != nil || p.Key.Generation != 1 || p.Epoch != 1 ||
			p.Signer != c.Proof.DeviceID || p.OwnerID != c.Proof.OwnerID {
			return MembershipHead{}, Corrupt
		}
	} else {
		if prior == nil || pointerValue(p.Previous) != prior.Pin.Checkpoint || p.Previous == nil ||
			p.OwnerID != prior.OwnerID || !p.Key.sameDomain(prior.Key) || p.Epoch != prior.Pin.Epoch+1 {
			return MembershipHead{}, Corrupt
		}
		gen := prior.Key.Generation
		if c.Kind == "rotate" {
			gen++
		}
		if _, ok := prior.Members[p.Signer]; !ok || p.Key.Generation != gen {
			return MembershipHead{}, Corrupt
		}
		maps.Copy(next.Members, prior.Members)
		maps.Copy(next.PreviouslyEnrolled, prior.PreviouslyEnrolled)
		next.Rotating = prior.Rotating
	}

	switch c.Kind {
	case "bootstrap", "approve":
		proof := *c.Proof
		if next.Rotating || len(next.Members) >= 64 || next.PreviouslyEnrolled[proof.DeviceID] ||
			proof.Key != p.Key || !VerifyProof(proof) {
			return MembershipHead{}, Corrupt
		}
		next.Members[proof.DeviceID] = MembershipMember{proof.DeviceChallenge, c.MemberKind}
		next.PreviouslyEnrolled[proof.DeviceID] = true
		if c.Kind == "approve" && !checkGrants(p.Key, proof.DeviceChallenge, *c.Delivery, c.History) {
			return MembershipHead{}, Corrupt
		}
	case "revoke":
		for _, id := range c.DeviceIDs {
			if _, ok := next.Members[id]; !ok || id == p.Signer {
				return MembershipHead{}, Corrupt
			}
			delete(next.Members, id)
		}
		next.Rotating = true
	case "rotate":
		if len(c.Deliveries) != len(next.Members) {
			return MembershipHead{}, Corrupt
		}
		seen := make(map[string]bool, len(c.Deliveries))
		for _, delivery := range c.Deliveries {
			id := delivery.Binding.DeviceID
			member, ok := next.Members[id]
			if !ok || seen[id] || !checkGrants(p.Key, member.Challenge, delivery, nil) {
				return MembershipHead{}, Corrupt
			}
			seen[id] = true
		}
		next.Rotating = false
	}
	checkpoint, err := membershipCheckpoint(p, next.Members, message)
	if err != nil {
		return MembershipHead{}, err
	}
	next.Pin = MembershipPin{p.Epoch, checkpoint}
	return next, nil
}

func checkGrants(key KeyDomain, challenge DeviceChallenge, current Delivery, history []Delivery) bool {
	expected, err := Recipient(challenge, key)
	if err != nil || expected != current.Binding {
		return false
	}
	last := 0
	for _, d := range history {
		gen := d.Binding.Key.Generation
		if gen <= last || gen >= key.Generation {
			return false
		}
		expected.Key.Generation = gen
		if expected != d.Binding {
			return false
		}
		last = gen
	}
	return true
}

func (i *Identity) SignMembership(p MembershipPayload, prior *MembershipHead) (MembershipRecord, error) {
	message, err := MembershipMessage(p)
	if err != nil {
		return MembershipRecord{}, err
	}
	next, err := applyMembership(p, prior, message)
	if err != nil {
		return MembershipRecord{}, err
	}
	signature, err := i.sign(message)
	if err != nil {
		return MembershipRecord{}, err
	}
	if !VerifySignature(membershipSigner(p, prior, next), signature, message) {
		return MembershipRecord{}, KeyInvalid
	}
	return MembershipRecord{2, p, signature, next.Pin.Checkpoint}, nil
}

func membershipSigner(p MembershipPayload, prior *MembershipHead, next MembershipHead) string {
	if prior != nil {
		return prior.Members[p.Signer].Challenge.Keys.Signing
	}
	return next.Members[p.Signer].Challenge.Keys.Signing
}

func VerifyMembershipRecord(record MembershipRecord, prior *MembershipHead) (MembershipHead, error) {
	if record.Version != 2 || !encoded(record.Next, 32) || !encoded(record.Signature, 64) {
		return MembershipHead{}, Malformed
	}
	message, err := MembershipMessage(record.Payload)
	if err != nil {
		return MembershipHead{}, err
	}
	next, err := applyMembership(record.Payload, prior, message)
	if err != nil {
		return MembershipHead{}, err
	}
	if next.Pin.Checkpoint != record.Next || !VerifySignature(membershipSigner(record.Payload, prior, next), record.Signature, message) {
		return MembershipHead{}, Corrupt
	}
	return next, nil
}

// VerifiedMembership is derived from a full log and an independently trusted pin.
type VerifiedMembership struct {
	head    MembershipHead
	records []MembershipRecord
}

func VerifyMembershipLog(data []byte, pin MembershipPin, owner string, key KeyDomain) (*VerifiedMembership, error) {
	var log MembershipLog
	if Decode(data, &log) != nil || len(log.Records) == 0 || !uuid.MatchString(log.OwnerID) || !pin.valid() {
		return nil, Malformed
	}
	var head *MembershipHead
	anchored := false
	for _, record := range log.Records {
		next, err := VerifyMembershipRecord(record, head)
		if err != nil {
			return nil, err
		}
		anchored = anchored || next.Pin == pin
		head = &next
	}
	if !anchored || head.OwnerID != owner || log.OwnerID != owner || head.Key != key {
		return nil, Corrupt
	}
	return &VerifiedMembership{*head, log.Records}, nil
}

func (m *VerifiedMembership) Head() MembershipHead {
	head := m.head
	head.Members = maps.Clone(head.Members)
	head.PreviouslyEnrolled = maps.Clone(head.PreviouslyEnrolled)
	return head
}

type RosterEntry struct {
	DeviceKeys
	ID      string `json:"id"`
	OwnerID string `json:"ownerId"`
}

func (m *VerifiedMembership) RequireRoster(entries []RosterEntry) error {
	if len(entries) != len(m.head.Members) {
		return Corrupt
	}
	seen := make(map[string]bool, len(entries))
	for _, entry := range entries {
		member, ok := m.head.Members[entry.ID]
		if !ok || seen[entry.ID] || entry.OwnerID != member.Challenge.OwnerID || entry.DeviceKeys != member.Challenge.Keys {
			return Corrupt
		}
		seen[entry.ID] = true
	}
	return nil
}
