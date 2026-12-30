package vault

import (
	"encoding/hex"
	"regexp"
)

const (
	RevisionConflict        Code = "revision-conflict"
	WriterSyncRequired      Code = "writer-sync-required"
	NonceBudgetExhausted    Code = "nonce-budget-exhausted"
	SyncProtocolUnsupported Code = "sync_protocol_unsupported"
	SyncProtocolMismatch    Code = "sync_protocol_mismatch"
	DeviceProofInvalid      Code = "device_proof_invalid"
)

const maxSyncStateBytes = 67108864

type DeviceAction struct {
	Key         KeyDomain `json:"key"`
	Target      Scope     `json:"target"`
	DeviceID    string    `json:"deviceId"`
	OperationID string    `json:"operationId"`
	Epoch       int       `json:"epoch"`
	Action      string    `json:"action"`
	BodyHash    string    `json:"bodyHash"`
	Signature   string    `json:"signature"`
}

func (a DeviceAction) valid() bool {
	return a.keyFieldsValid() && encoded(a.BodyHash, 32) && encoded(a.Signature, 64)
}

func (a DeviceAction) keyFieldsValid() bool {
	return a.Key.valid() && a.Target.valid() && uuid.MatchString(a.DeviceID) &&
		uuid.MatchString(a.OperationID) && counter(a.Epoch) && a.Action == "sync"
}

func DeviceActionMessage(a DeviceAction) ([]byte, error) {
	if !a.keyFieldsValid() || !encoded(a.BodyHash, 32) {
		return nil, Malformed
	}
	return encode([]any{"visomi.device-action", 2, a.Key.Product, a.Key.Domain, a.Key.Scope.tuple(), a.Key.Generation,
		a.Target.tuple(), a.DeviceID, a.OperationID, a.Epoch, a.Action, a.BodyHash})
}

func (i *Identity) SignAction(action DeviceAction, body []byte) (DeviceAction, error) {
	if !action.Key.Scope.contains(action.Target) {
		return DeviceAction{}, ContextMismatch
	}
	action.BodyHash = digest(body)
	message, err := DeviceActionMessage(action)
	if err != nil {
		return DeviceAction{}, err
	}
	action.Signature, err = i.sign(message)
	return action, err
}

// VerifyAction checks the signature and body binding. The caller separately
// authorizes the expected device, key domain, target, epoch and operation time.
func VerifyAction(signing string, a DeviceAction, body []byte) bool {
	msg, err := DeviceActionMessage(a)
	return err == nil && a.BodyHash == digest(body) && VerifySignature(signing, a.Signature, msg)
}

var operationID = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)

func NewOperationID(unixMillis int64) (string, error) {
	if unixMillis < 0 || unixMillis > 0xffffffffffff {
		return "", Malformed
	}
	var raw [16]byte
	randomBytes(raw[:])
	for j := 5; j >= 0; j-- {
		raw[j] = byte(unixMillis)
		unixMillis >>= 8
	}
	raw[6] = raw[6]&15 | 0x70
	raw[8] = raw[8]&63 | 0x80
	id := hex.EncodeToString(raw[:])
	return id[:8] + "-" + id[8:12] + "-" + id[12:16] + "-" + id[16:20] + "-" + id[20:], nil
}

type SyncHead struct {
	Cursor     int
	Checkpoint string
}

type syncHeadWire struct {
	Cursor     int     `json:"cursor"`
	Checkpoint *string `json:"checkpoint"`
}

func (h SyncHead) valid() bool {
	return h.Cursor == 0 && h.Checkpoint == "" || counter(h.Cursor) && encoded(h.Checkpoint, 32)
}

func (h SyncHead) MarshalJSON() ([]byte, error) {
	if !h.valid() {
		return nil, Malformed
	}
	wire := syncHeadWire{Cursor: h.Cursor}
	if h.Cursor != 0 {
		wire.Checkpoint = &h.Checkpoint
	}
	return encode(wire)
}

func (h *SyncHead) UnmarshalJSON(data []byte) error {
	var wire syncHeadWire
	if !shape(data, "cursor checkpoint", "") || Decode(data, &wire) != nil || (wire.Cursor == 0) != (wire.Checkpoint == nil) {
		return Malformed
	}
	out := SyncHead{wire.Cursor, pointerValue(wire.Checkpoint)}
	if !out.valid() {
		return Malformed
	}
	*h = out
	return nil
}

type SyncPin struct {
	Cursor     int     `json:"cursor"`
	Checkpoint *string `json:"checkpoint"`
	Generation int     `json:"generation"`
	Epoch      int     `json:"epoch"`
}

func (p SyncPin) Head() SyncHead { return SyncHead{p.Cursor, pointerValue(p.Checkpoint)} }

func (p SyncPin) valid() bool {
	return p.Head().valid() && (p.Cursor == 0) == (p.Checkpoint == nil) &&
		counter(p.Generation) && counter(p.Epoch)
}

func pinAt(head SyncHead, gen, epoch int) SyncPin {
	p := SyncPin{Cursor: head.Cursor, Generation: gen, Epoch: epoch}
	if head.Cursor != 0 {
		p.Checkpoint = &head.Checkpoint
	}
	return p
}

func (p SyncPin) same(q SyncPin) bool {
	return p.Head() == q.Head() && p.Generation == q.Generation && p.Epoch == q.Epoch
}

type SyncRead struct {
	Protocol      int           `json:"protocol,omitzero"`
	Protocols     []int         `json:"protocols,omitzero"`
	Head          SyncHead      `json:"head"`
	Limit         int           `json:"limit,omitzero"`
	Authorization *DeviceAction `json:"authorization,omitzero"`
	WriterState   *bool         `json:"writerState,omitzero"`
	SignedState   *bool         `json:"signedState,omitzero"`
}

func validOffer(offer []int) bool {
	if len(offer) < 1 || len(offer) > 16 {
		return false
	}
	for _, version := range offer {
		if version < 1 || uint64(version) > (1<<53)-1 {
			return false
		}
	}
	return true
}

func (r SyncRead) valid() bool {
	offer := r.Protocol > 0 && uint64(r.Protocol) <= (1<<53)-1 && r.Protocols == nil ||
		r.Protocol == 0 && validOffer(r.Protocols)
	return offer && r.Head.valid() && r.Limit >= 0 && r.Limit <= 100 &&
		(r.WriterState == nil || *r.WriterState) && (r.SignedState == nil || *r.SignedState) &&
		(r.Authorization == nil || r.Authorization.valid())
}

func ParseSyncRead(data []byte) (SyncRead, error) {
	var r SyncRead
	if !shape(data, "head", "protocol protocols limit authorization writerState signedState") || Decode(data, &r) != nil || !r.valid() {
		return SyncRead{}, Malformed
	}
	// Zero is the Go representation of an omitted limit or legacy protocol.
	var fields map[string]any
	if Decode(data, &fields) != nil || (r.Limit == 0 && fields["limit"] != nil) ||
		(r.Protocol == 0 && fields["protocol"] != nil) {
		return SyncRead{}, Malformed
	}
	return r, nil
}

func SyncReadBody(r SyncRead, csrf string) ([]byte, error) {
	if !r.valid() {
		return nil, Malformed
	}
	var offer any = r.Protocol
	if r.Protocols != nil {
		offer = r.Protocols
	}
	limit := r.Limit
	if limit == 0 {
		limit = 25
	}
	body := []any{"pull", offer, r.Head.Cursor, textValue(r.Head.Checkpoint), limit, csrf}
	if r.WriterState != nil {
		body = append(body, "writer-state")
	}
	if r.SignedState != nil {
		body = append(body, "signed-state")
	}
	return encode(body)
}

func (i *Identity) SignSyncRead(r SyncRead, csrf string, action DeviceAction) (SyncRead, error) {
	body, err := SyncReadBody(r, csrf)
	if err != nil {
		return SyncRead{}, err
	}
	signed, err := i.SignAction(action, body)
	if err != nil {
		return SyncRead{}, err
	}
	r.Authorization = &signed
	return r, nil
}

func SyncWatchBody(csrf string) ([]byte, error) {
	return encode([]any{"watch", 1, csrf})
}

func offersV1(offer []int, legacy int) bool {
	if offer == nil {
		return legacy == 1
	}
	for _, version := range offer {
		if version == 1 {
			return true
		}
	}
	return false
}

func VerifySyncRead(r SyncRead, csrf, signing string) error {
	body, err := SyncReadBody(r, csrf)
	if err != nil {
		return err
	}
	if !offersV1(r.Protocols, r.Protocol) {
		return SyncProtocolUnsupported
	}
	if r.Authorization == nil || !VerifyAction(signing, *r.Authorization, body) {
		return DeviceProofInvalid
	}
	return nil
}

type SyncWriteBodyFields struct {
	Protocol         int          `json:"protocol"`
	OperationID      string       `json:"operationId"`
	ExpectedRevision int          `json:"expectedRevision"`
	Head             SyncHead     `json:"head"`
	Envelope         DataEnvelope `json:"envelope"`
}

func (w SyncWriteBodyFields) valid() bool {
	return w.Protocol > 0 && uint64(w.Protocol) <= (1<<53)-1 && operationID.MatchString(w.OperationID) &&
		w.ExpectedRevision >= 0 && w.ExpectedRevision <= 2147483646 && w.Head.valid() && w.Envelope.valid()
}

type SyncWrite struct {
	SyncWriteBodyFields
	Authorization *DeviceAction `json:"authorization,omitzero"`
	Protocols     []int         `json:"protocols,omitzero"`
}

func (w SyncWrite) valid() bool {
	return w.SyncWriteBodyFields.valid() && (w.Authorization == nil || w.Authorization.valid()) &&
		(w.Protocols == nil || validOffer(w.Protocols))
}

func ParseSyncWrite(data []byte) (SyncWrite, error) {
	var w SyncWrite
	if !shape(data, "protocol operationId expectedRevision head envelope", "authorization protocols") ||
		Decode(data, &w) != nil || !w.valid() {
		return SyncWrite{}, Malformed
	}
	var fields map[string]any
	if Decode(data, &fields) != nil || fields["expectedRevision"] == nil {
		return SyncWrite{}, Malformed
	}
	return w, nil
}

func SyncWriteBody(w SyncWriteBodyFields) ([]byte, error) {
	if !w.valid() {
		return nil, Malformed
	}
	return encode(w)
}

func (i *Identity) SignSyncWrite(w SyncWrite, action DeviceAction) (SyncWrite, error) {
	if !w.valid() {
		return SyncWrite{}, Malformed
	}
	c := w.Envelope.Context
	if action.Key != c.Key || action.Target != c.Target || action.OperationID != w.OperationID {
		return SyncWrite{}, ContextMismatch
	}
	body, err := SyncWriteBody(w.SyncWriteBodyFields)
	if err != nil {
		return SyncWrite{}, err
	}
	signed, err := i.SignAction(action, body)
	if err != nil {
		return SyncWrite{}, err
	}
	w.Authorization = &signed
	return w, nil
}

func VerifySyncWrite(w SyncWrite, signing string) error {
	if !w.valid() {
		return Malformed
	}
	if !offersV1(w.Protocols, w.Protocol) {
		return SyncProtocolUnsupported
	}
	if w.Protocol != 1 {
		return SyncProtocolMismatch
	}
	body, err := SyncWriteBody(w.SyncWriteBodyFields)
	if err != nil {
		return err
	}
	a := w.Authorization
	c := w.Envelope.Context
	if a == nil || a.Key != c.Key || a.Target != c.Target || a.OperationID != w.OperationID || !VerifyAction(signing, *a, body) {
		return DeviceProofInvalid
	}
	return nil
}

type PushReceipt struct {
	Head SyncHead
}

func ParsePushReceipt(data []byte) (PushReceipt, error) {
	var wire struct {
		Cursor     int     `json:"cursor"`
		Checkpoint *string `json:"checkpoint"`
		Protocol   int     `json:"protocol"`
	}
	if !shape(data, "cursor checkpoint protocol", "") || Decode(data, &wire) != nil || wire.Protocol != 1 ||
		(wire.Cursor == 0) != (wire.Checkpoint == nil) {
		return PushReceipt{}, Malformed
	}
	head := SyncHead{wire.Cursor, pointerValue(wire.Checkpoint)}
	if !head.valid() {
		return PushReceipt{}, Malformed
	}
	return PushReceipt{Head: head}, nil
}

type SyncEvent struct {
	Cursor             int          `json:"cursor"`
	Checkpoint         string       `json:"checkpoint"`
	PreviousCheckpoint *string      `json:"previousCheckpoint"`
	Envelope           DataEnvelope `json:"envelope"`
}

func (e *SyncEvent) UnmarshalJSON(data []byte) error {
	type event SyncEvent
	var decoded event
	if !shape(data, "cursor checkpoint previousCheckpoint envelope", "") || Decode(data, &decoded) != nil {
		return Malformed
	}
	*e = SyncEvent(decoded)
	return nil
}

func (e SyncEvent) valid() bool {
	return counter(e.Cursor) && encoded(e.Checkpoint, 32) &&
		(e.PreviousCheckpoint == nil || encoded(*e.PreviousCheckpoint, 32)) && e.Envelope.valid()
}

type SyncPage struct {
	Protocol            int         `json:"protocol"`
	Generation          int         `json:"generation"`
	Epoch               int         `json:"epoch"`
	Phase               string      `json:"phase"`
	Head                SyncHead    `json:"head"`
	Events              []SyncEvent `json:"events"`
	More                bool        `json:"more"`
	WriterAccepted      *int        `json:"writerAccepted,omitzero"`
	CheckpointRequested *bool       `json:"checkpointRequested,omitzero"`
}

func ParseSyncPage(data []byte) (SyncPage, error) {
	var page SyncPage
	if !shape(data, "protocol generation epoch phase head events more", "writerAccepted checkpointRequested") ||
		Decode(data, &page) != nil || !page.valid() {
		return SyncPage{}, Malformed
	}
	var fields map[string]any
	if Decode(data, &fields) != nil || fields["more"] == nil {
		return SyncPage{}, Malformed
	}
	return page, nil
}

func (p SyncPage) valid() bool {
	if p.Protocol != 1 || !counter(p.Generation) || !counter(p.Epoch) || (p.Phase != "ready" && p.Phase != "rotating") ||
		!p.Head.valid() || p.Events == nil || len(p.Events) > 100 ||
		(p.WriterAccepted != nil && (*p.WriterAccepted < 0 || *p.WriterAccepted > 2147483647)) ||
		(p.CheckpointRequested != nil && !*p.CheckpointRequested) {
		return false
	}
	for _, event := range p.Events {
		if !event.valid() {
			return false
		}
	}
	return true
}

func SyncCheckpointMessage(cursor int, previous string, e DataEnvelope) ([]byte, error) {
	wire, err := SerializeDataEnvelope(e)
	if err != nil {
		return nil, err
	}
	return encode([]any{"visomi.sync-checkpoint", 1, cursor, textValue(previous), string(wire)})
}

// ReplicaContext supplies the trusted stream and the caller's retained DEKs.
type ReplicaContext struct {
	Key          KeyDomain
	Target       Scope
	MinimumEpoch int
	DataKeys     map[int][]byte
}

func (c ReplicaContext) valid() bool {
	return c.Key.valid() && c.Target.valid() && c.Key.Scope.contains(c.Target) &&
		(c.MinimumEpoch == 0 || counter(c.MinimumEpoch))
}

func (c ReplicaContext) matches(envelope DataEnvelope) bool {
	return c.Key.sameDomain(envelope.Context.Key) && c.Target == envelope.Context.Target
}

func (c ReplicaContext) authenticate(envelope DataEnvelope) error {
	cleartext, err := Open(c.DataKeys[envelope.Context.Key.Generation], envelope.Context, envelope)
	clear(cleartext)
	return err
}

func VerifySyncPage(page SyncPage, pin SyncPin, context ReplicaContext) (SyncPin, error) {
	if !page.valid() || !pin.valid() || !context.valid() {
		return SyncPin{}, Malformed
	}
	if page.Generation < max(pin.Generation, context.Key.Generation) ||
		page.Epoch < max(pin.Epoch, context.MinimumEpoch, 1) || page.Head.Cursor < pin.Cursor {
		return SyncPin{}, ContextMismatch
	}
	head := pin.Head()
	for _, event := range page.Events {
		e := event.Envelope
		if event.Cursor != head.Cursor+1 || pointerValue(event.PreviousCheckpoint) != head.Checkpoint ||
			pointerValue(e.Context.PreviousCheckpoint) != head.Checkpoint || e.Context.Key.Generation > page.Generation ||
			!context.matches(e) {
			return SyncPin{}, ContextMismatch
		}
		message, err := SyncCheckpointMessage(event.Cursor, head.Checkpoint, e)
		if err != nil {
			return SyncPin{}, err
		}
		if digest(message) != event.Checkpoint {
			return SyncPin{}, IntegrityFailure
		}
		if err := context.authenticate(e); err != nil {
			return SyncPin{}, err
		}
		head = SyncHead{event.Cursor, event.Checkpoint}
	}
	if head.Cursor > page.Head.Cursor || page.More != (head.Cursor < page.Head.Cursor) ||
		(!page.More && head != page.Head) || (page.More && len(page.Events) == 0) {
		return SyncPin{}, ContextMismatch
	}
	return pinAt(head, page.Generation, page.Epoch), nil
}
