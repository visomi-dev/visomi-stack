package vault

import "sort"

type StateUnit struct {
	ObjectID   string        `json:"objectId"`
	Revision   int           `json:"revision"`
	Generation int           `json:"generation"`
	Envelope   *DataEnvelope `json:"envelope"`
}

func (u *StateUnit) UnmarshalJSON(data []byte) error {
	type unit StateUnit
	var raw unit
	if !shape(data, "objectId revision generation envelope", "") || Decode(data, &raw) != nil {
		return Malformed
	}
	*u = StateUnit(raw)
	return nil
}

func (u StateUnit) valid() bool {
	return uuid.MatchString(u.ObjectID) && counter(u.Revision) && counter(u.Generation) &&
		(u.Envelope == nil || u.Envelope.valid())
}

type StateProof struct {
	Head                 SyncHead     `json:"head"`
	MembershipCheckpoint string       `json:"membershipCheckpoint"`
	StateDigest          string       `json:"stateDigest"`
	Authorization        DeviceAction `json:"authorization"`
}

func (p StateProof) valid() bool {
	return p.Head.valid() && p.Head.Cursor > 0 && encoded(p.MembershipCheckpoint, 32) &&
		encoded(p.StateDigest, 32) && p.Authorization.valid()
}

type SyncRecovery struct {
	Protocol int         `json:"protocol"`
	Floor    SyncHead    `json:"floor"`
	Proof    StateProof  `json:"proof"`
	Units    []StateUnit `json:"units"`
}

func ParseSyncRecovery(data []byte) (SyncRecovery, error) {
	var recovery SyncRecovery
	if !shape(data, "protocol floor proof units", "") || Decode(data, &recovery) != nil || !recovery.valid() {
		return SyncRecovery{}, Malformed
	}
	return recovery, nil
}

func (r SyncRecovery) valid() bool {
	if r.Protocol != 1 || !r.Floor.valid() || !r.Proof.valid() || r.Units == nil || len(r.Units) > 10000 {
		return false
	}
	for _, u := range r.Units {
		if !u.valid() {
			return false
		}
	}
	return true
}

func SyncStateBody(head SyncHead, membershipCheckpoint, stateDigest string) ([]byte, error) {
	if !head.valid() || head.Cursor == 0 || !encoded(membershipCheckpoint, 32) || !encoded(stateDigest, 32) {
		return nil, Malformed
	}
	return encode([]any{"visomi.sync-state", 1, head.Cursor, head.Checkpoint, membershipCheckpoint, stateDigest})
}

func SyncStateMessage(units []StateUnit, head SyncHead, key KeyDomain, target Scope) ([]byte, error) {
	if !key.valid() || !target.valid() || !key.Scope.contains(target) || !head.valid() {
		return nil, Malformed
	}
	if len(units) > 10000 {
		return nil, QuotaExceeded
	}
	entries := make([][4]any, 0, len(units))
	var revisions int64
	size := 0
	previous := ""
	for _, u := range units {
		if !u.valid() {
			return nil, Malformed
		}
		if u.ObjectID <= previous || u.Generation > key.Generation {
			return nil, ContextMismatch
		}
		entry := [4]any{u.ObjectID, u.Revision, u.Generation, nil}
		if e := u.Envelope; e != nil {
			c := e.Context
			if c.Kind == "tombstone" || c.ObjectID != u.ObjectID || c.Revision != u.Revision ||
				c.Key.Generation != u.Generation || !key.sameDomain(c.Key) || c.Target != target {
				return nil, ContextMismatch
			}
			wire, err := SerializeDataEnvelope(*e)
			if err != nil {
				return nil, err
			}
			// The envelope alphabet and identifiers are ASCII.
			size += len(wire)
			if size > maxSyncStateBytes {
				return nil, QuotaExceeded
			}
			entry[3] = string(wire)
		}
		revisions += int64(u.Revision)
		previous = u.ObjectID
		entries = append(entries, entry)
	}
	if head.Cursor == 0 || revisions != int64(head.Cursor) {
		return nil, ContextMismatch
	}
	return encode(entries)
}

func (m *VerifiedMembership) stateSignerAt(id string, epoch int) *MembershipChange {
	for j := min(epoch, len(m.records)) - 1; j >= 0; j-- {
		c := &m.records[j].Payload.Change
		for _, revoked := range c.DeviceIDs {
			if revoked == id {
				return nil
			}
		}
		if c.Proof != nil && c.Proof.DeviceID == id {
			return c
		}
	}
	return nil
}

func (m *VerifiedMembership) recoveryEnrolled(id string) bool {
	if m.head.Members[id].Kind != "device" {
		return false
	}
	for _, record := range m.records {
		p := record.Payload
		if p.Change.Kind == "approve" && p.Change.Proof.DeviceID == id {
			signer := m.stateSignerAt(p.Signer, p.Epoch-1)
			return signer != nil && signer.MemberKind == "recovery"
		}
	}
	return false
}

func VerifyStateProof(proof StateProof, membership *VerifiedMembership, key KeyDomain, target Scope, recoveryDeviceID string) error {
	if !proof.valid() {
		return Malformed
	}
	a := proof.Authorization
	if membership == nil || membership.head.Key != key || a.Epoch > membership.head.Pin.Epoch ||
		a.Epoch > len(membership.records) || !a.Key.sameDomain(key) || a.Target != target {
		return ContextMismatch
	}
	anchor := membership.records[a.Epoch-1]
	signer := membership.stateSignerAt(a.DeviceID, a.Epoch)
	eligible := a.Key.Generation == key.Generation && membership.head.Members[a.DeviceID].Kind == "device" ||
		a.Key.Generation < key.Generation && membership.recoveryEnrolled(recoveryDeviceID)
	if anchor.Next != proof.MembershipCheckpoint || anchor.Payload.Key.Generation != a.Key.Generation ||
		signer == nil || signer.MemberKind != "device" || !eligible {
		return ContextMismatch
	}
	body, err := SyncStateBody(proof.Head, proof.MembershipCheckpoint, proof.StateDigest)
	if err != nil {
		return err
	}
	if !VerifyAction(signer.Proof.Keys.Signing, a, body) {
		return IntegrityFailure
	}
	return nil
}

func VerifySyncRecovery(r SyncRecovery, pin SyncPin, context ReplicaContext, membership *VerifiedMembership, recoveryDeviceID string) error {
	if !r.valid() || !pin.valid() || !context.valid() {
		return Malformed
	}
	h := r.Proof.Head
	if membership == nil || r.Floor.Cursor <= pin.Cursor || h.Cursor < r.Floor.Cursor ||
		(h.Cursor == r.Floor.Cursor && h != r.Floor) || context.Key.Generation < pin.Generation ||
		membership.head.Pin.Epoch < max(pin.Epoch, context.MinimumEpoch) {
		return ContextMismatch
	}
	if err := VerifyStateProof(r.Proof, membership, context.Key, context.Target, recoveryDeviceID); err != nil {
		return err
	}
	message, err := SyncStateMessage(r.Units, h, r.Proof.Authorization.Key, context.Target)
	if err != nil {
		return err
	}
	if digest(message) != r.Proof.StateDigest {
		return IntegrityFailure
	}
	for _, u := range r.Units {
		if u.Envelope != nil {
			if err := context.authenticate(*u.Envelope); err != nil {
				return err
			}
		}
	}
	return nil
}

// CheckpointUnits returns a sorted state projection with tombstone fences.
func (s ReplicaState) CheckpointUnits() []StateUnit {
	units := make([]StateUnit, 0, len(s.Units))
	for _, u := range s.Units {
		if u.Envelope != nil && u.Envelope.Context.Kind == "tombstone" {
			u.Envelope = nil
		}
		units = append(units, u)
	}
	sort.Slice(units, func(i, j int) bool { return units[i].ObjectID < units[j].ObjectID })
	return units
}
