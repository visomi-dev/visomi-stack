package vault

import (
	"bytes"
	"maps"
)

type Outbox struct {
	Write       SyncWrite `json:"write"`
	Seen        bool      `json:"seen"`
	NeedsRebase bool      `json:"needsRebase"`
}

// ReplicaState belongs to a single authorized stream. Persist it atomically
// against the previous state to avoid losing concurrent changes. Treat state,
// keys and transition inputs as immutable while using a returned value.
type ReplicaState struct {
	Pin            SyncPin              `json:"pin"`
	Units          map[string]StateUnit `json:"units"`
	Pending        *Outbox              `json:"pending"`
	WriterPin      *SyncPin             `json:"writerPin"`
	WriterAccepted int                  `json:"writerAccepted"`
}

func NewReplicaState() ReplicaState {
	return ReplicaState{Pin: SyncPin{Generation: 1, Epoch: 1}}
}

func (c ReplicaContext) pendingValid(write SyncWrite) error {
	if !write.valid() || write.Protocol != 1 || write.Protocols != nil || write.Authorization == nil {
		return Malformed
	}
	if !c.matches(write.Envelope) {
		return ContextMismatch
	}
	return nil
}

func replacementHead(w SyncWrite, pin SyncPin) bool {
	return w.Head == pin.Head() && pointerValue(w.Envelope.Context.PreviousCheckpoint) == pin.Head().Checkpoint &&
		w.Envelope.Context.Key.Generation == pin.Generation && w.Authorization.Epoch == pin.Epoch &&
		w.Envelope.Context.Revision == w.ExpectedRevision+1
}

func (c ReplicaContext) Enqueue(state ReplicaState, write SyncWrite, requireWriter bool) (ReplicaState, error) {
	if err := c.pendingValid(write); err != nil {
		return state, err
	}
	if requireWriter {
		if state.WriterPin == nil || !state.Pin.same(*state.WriterPin) {
			return state, WriterSyncRequired
		}
		if !replacementHead(write, state.Pin) {
			return state, RevisionConflict
		}
	}
	if state.Pending != nil {
		before, err := encode(state.Pending.Write)
		if err != nil {
			return state, err
		}
		after, err := encode(write)
		if err != nil || !bytes.Equal(before, after) {
			return state, RevisionConflict
		}
		return state, nil
	}
	state.Pending = &Outbox{Write: write}
	return state, nil
}

func (c ReplicaContext) Resolve(state ReplicaState, operation string, write *SyncWrite, automatic, requireWriter bool) (ReplicaState, error) {
	pending := state.Pending
	if pending == nil || pending.Write.OperationID != operation || (automatic && pending.NeedsRebase) {
		return state, RevisionConflict
	}
	if write == nil {
		state.Pending = nil
		return state, nil
	}
	if err := c.pendingValid(*write); err != nil {
		return state, err
	}
	if requireWriter && (state.WriterPin == nil || !state.Pin.same(*state.WriterPin)) {
		return state, WriterSyncRequired
	}
	before, after := pending.Write.Envelope.Context, write.Envelope.Context
	if write.OperationID == operation || before.ObjectID != after.ObjectID || before.Target != after.Target ||
		!before.Key.sameDomain(after.Key) || !replacementHead(*write, state.Pin) ||
		write.ExpectedRevision != state.Units[after.ObjectID].Revision {
		return state, RevisionConflict
	}
	state.Pending = &Outbox{Write: *write}
	return state, nil
}

func (s ReplicaState) AdvanceControl(generation, epoch int) (ReplicaState, error) {
	if !counter(generation) || !counter(epoch) {
		return s, Corrupt
	}
	s.Pin.Generation = max(s.Pin.Generation, generation)
	s.Pin.Epoch = max(s.Pin.Epoch, epoch)
	return s, nil
}

func (s ReplicaState) RetryWrite() (*SyncWrite, error) {
	if s.Pending == nil {
		return nil, nil
	}
	if s.Pending.NeedsRebase {
		return nil, RevisionConflict
	}
	write := s.Pending.Write
	return &write, nil
}

// Acknowledge removes only a pending write already observed in authenticated history.
func (s ReplicaState) Acknowledge(operation string) (ReplicaState, error) {
	if p := s.Pending; p == nil || p.Write.OperationID != operation || !p.Seen || p.NeedsRebase {
		return s, Corrupt
	}
	s.Pending = nil
	return s, nil
}

func sameEnvelope(a, b *DataEnvelope) bool {
	if a == nil || b == nil {
		return a == b
	}
	left, err := SerializeDataEnvelope(*a)
	if err != nil {
		return false
	}
	right, err := SerializeDataEnvelope(*b)
	return err == nil && bytes.Equal(left, right)
}

func (c ReplicaContext) ApplyPages(state ReplicaState, pages []SyncPage, complete, requireWriter bool) (ReplicaState, error) {
	return c.applyPages(state, state, pages, complete, requireWriter, false)
}

func (c ReplicaContext) applyPages(original, state ReplicaState, pages []SyncPage, complete, requireWriter, replacing bool) (ReplicaState, error) {
	if len(pages) == 0 || (!complete && len(pages) != 1) {
		return original, Malformed
	}
	first := pages[0]
	if w := state.WriterPin; w != nil && (first.Head.Cursor < w.Cursor ||
		(first.Head.Cursor == w.Cursor && first.Head != w.Head()) || first.Epoch < w.Epoch || first.Generation < w.Generation) {
		return original, ContextMismatch
	}
	units := maps.Clone(state.Units)
	if units == nil {
		units = make(map[string]StateUnit)
	}
	pin := state.Pin
	seen := state.Pending != nil && state.Pending.Seen
	size := 0
	for index, page := range pages {
		if index > 0 && (!pages[index-1].More || page.Head != first.Head || page.Generation != first.Generation ||
			page.Epoch != first.Epoch || page.Phase != first.Phase) {
			return original, ContextMismatch
		}
		next, err := VerifySyncPage(page, pin, c)
		if err != nil {
			return original, err
		}
		for _, event := range page.Events {
			e := event.Envelope
			ctx := e.Context
			if complete {
				wire, err := SerializeDataEnvelope(e)
				if err != nil {
					return original, err
				}
				size += len(wire)
				if size > maxSyncStateBytes {
					return original, QuotaExceeded
				}
			}
			prior := units[ctx.ObjectID]
			if ctx.Revision != prior.Revision+1 || ctx.Key.Generation < prior.Generation {
				return original, RevisionConflict
			}
			units[ctx.ObjectID] = StateUnit{ctx.ObjectID, ctx.Revision, ctx.Key.Generation, &e}
			if !replacing && state.Pending != nil && !state.Pending.NeedsRebase && sameEnvelope(&e, &state.Pending.Write.Envelope) {
				seen = true
			}
		}
		pin = next
	}
	last := pages[len(pages)-1]
	if complete && last.More || replacing && (pin.Generation != state.Pin.Generation || pin.Epoch != state.Pin.Epoch) {
		return original, ContextMismatch
	}
	state.Units = units
	state.Pin = pin
	if state.Pending != nil {
		pending := *state.Pending
		pending.Seen = seen
		state.Pending = &pending
	}
	if requireWriter && !last.More {
		state.WriterPin = nil
		if last.Phase == "ready" && last.Generation == c.Key.Generation {
			if last.WriterAccepted == nil {
				// The browser commits authenticated history before reconciling the writer.
				return state, WriterSyncRequired
			}
			state.WriterPin = &pin
			state.WriterAccepted = *last.WriterAccepted
		}
	}
	return state, nil
}

// InstallRecovery verifies a replacement and its continuation as a single
// transition. Existing revisions and tombstone fences must survive.
func (c ReplicaContext) InstallRecovery(state ReplicaState, recovery SyncRecovery, membership *VerifiedMembership,
	recoveryDeviceID string, continuation []SyncPage, complete, requireWriter bool,
) (ReplicaState, error) {
	if err := VerifySyncRecovery(recovery, state.Pin, c, membership, recoveryDeviceID); err != nil {
		return state, err
	}
	next := state
	next.Units = make(map[string]StateUnit, len(recovery.Units))
	for _, u := range recovery.Units {
		next.Units[u.ObjectID] = u
	}
	for _, prior := range state.CheckpointUnits() {
		u, ok := next.Units[prior.ObjectID]
		if !ok || u.Revision < prior.Revision || u.Generation < prior.Generation ||
			(u.Revision == prior.Revision && (u.Generation != prior.Generation || !sameEnvelope(u.Envelope, prior.Envelope))) {
			return state, RevisionConflict
		}
	}
	next.Pin = pinAt(recovery.Proof.Head, c.Key.Generation, membership.head.Pin.Epoch)
	if next.Pending != nil {
		p := *next.Pending
		p.Seen = false
		p.NeedsRebase = true
		next.Pending = &p
	}
	return c.applyPages(state, next, continuation, complete, requireWriter, true)
}
