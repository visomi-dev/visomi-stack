package conformance

import (
	"fmt"
	"strconv"

	"github.com/visomi-dev/visomi-stack/libs/go/vault"
)

func (s *suite) checkpoint() {
	f := read[struct {
		Status        string              `json:"status"`
		DataKeyHex    string              `json:"dataKeyHex"`
		Membership    raw                 `json:"membership"`
		MembershipPin vault.MembershipPin `json:"membershipPin"`
		Target        vault.Scope         `json:"target"`
		Key           vault.KeyDomain     `json:"key"`
		Live          raw                 `json:"live"`
		Deleted       raw                 `json:"deleted"`
		Messages      struct {
			State  string `json:"state"`
			Body   string `json:"body"`
			Action string `json:"action"`
		} `json:"messages"`
		Negative []struct {
			ID       string         `json:"id"`
			Pin      *vault.SyncPin `json:"pin"`
			Response raw            `json:"response"`
			Expected string         `json:"expected"`
		} `json:"negative"`
	}](s, s.file("checkpoint-v1.json"))
	log := read[vault.MembershipLog](s, f.Membership)
	context := map[string]any{"key": f.Key, "target": f.Target, "dataKeys": map[int]string{f.Key.Generation: b64(s.hex(f.DataKeyHex))}}
	member := map[string]any{"log": f.Membership, "pin": f.MembershipPin, "ownerId": log.OwnerID}
	verify := func(input raw, pin vault.SyncPin, expected string) {
		_, err := s.invoke("verify-checkpoint", map[string]any{"context": context, "membership": member,
			"pin": pin, "recovery": input})
		s.code(err, expected)
	}
	s.test("live", func() {
		verify(f.Live, vault.NewReplicaState().Pin, "ok")
		r, err := vault.ParseSyncRecovery(f.Live)
		s.require(err)
		state, err := vault.SyncStateMessage(r.Units, r.Proof.Head, f.Key, f.Target)
		s.require(err)
		s.equal(state, []byte(f.Messages.State))
		body, err := vault.SyncStateBody(r.Proof.Head, r.Proof.MembershipCheckpoint, r.Proof.StateDigest)
		s.require(err)
		s.equal(body, []byte(f.Messages.Body))
		action, err := vault.DeviceActionMessage(r.Proof.Authorization)
		s.require(err)
		s.equal(action, []byte(f.Messages.Action))
	})
	s.test("deleted", func() { verify(f.Deleted, vault.NewReplicaState().Pin, "ok") })
	for _, row := range f.Negative {
		s.test(row.ID, func() {
			pin := vault.NewReplicaState().Pin
			if row.Pin != nil {
				pin = *row.Pin
			}
			verify(row.Response, pin, row.Expected)
		})
	}
}

type exchange struct {
	Status int `json:"status"`
	Body   raw `json:"body"`
}

type pull struct {
	Request   string   `json:"request"`
	Protocols []int    `json:"protocols"`
	Response  exchange `json:"response"`
}

type push struct {
	Request  raw      `json:"request"`
	Response exchange `json:"response"`
}

type step struct {
	Enqueue     string   `json:"enqueue"`
	Push        string   `json:"push"`
	LostReceipt bool     `json:"lostReceipt"`
	Pulls       []string `json:"pulls"`
	Complete    bool     `json:"complete"`
	Expected    struct {
		Error   string `json:"error"`
		Pin     string `json:"pin"`
		Unit    string `json:"unit"`
		Pending string `json:"pending"`
	} `json:"expected"`
}

type syncFixture struct {
	Format      string                     `json:"format"`
	Version     int                        `json:"version"`
	CSRF        string                     `json:"csrf"`
	Signing     string                     `json:"signing"`
	DataKeys    map[string]string          `json:"dataKeys"`
	Events      map[string]vault.SyncEvent `json:"events"`
	Pins        map[string]vault.SyncPin   `json:"pins"`
	Requests    map[string]raw             `json:"requests"`
	Pulls       map[string]pull            `json:"pulls"`
	Pushes      map[string]push            `json:"pushes"`
	Transcripts []struct {
		ID    string `json:"id"`
		Steps []step `json:"steps"`
	} `json:"transcripts"`
}

func (s *suite) sync() {
	f := read[syncFixture](s, s.file("sync-v1.json"))
	first := f.Events["first"].Envelope.Context
	s.check(f.Version == 1 && first.ObjectID != "", "unsupported sync fixture")
	context := vault.ReplicaContext{Key: first.Key, Target: first.Target, DataKeys: make(map[int][]byte)}
	for gen, key := range f.DataKeys {
		generation, err := strconv.Atoi(gen)
		s.require(err)
		context.DataKeys[generation] = s.hex(key)
	}
	writes := make(map[string]vault.SyncWrite)
	for name, p := range f.Pushes {
		s.test("push/"+name, func() {
			s.equal(s.call("verify-write", map[string]any{"write": p.Request, "signing": f.Signing}), []byte("true"))
			w, err := vault.ParseSyncWrite(p.Request)
			s.require(err)
			s.check(p.Response.Status == 200 && len(w.Protocols) == 1 && w.Protocols[0] == 1, "invalid push exchange")
			w.Protocols = nil
			writes[name] = w
			receipt, err := vault.ParsePushReceipt(p.Response.Body)
			s.require(err)
			s.check(receipt.Head == f.Pins["first"].Head(), "wrong receipt head")
		})
	}
	for name, data := range f.Requests {
		s.test("request/"+name, func() {
			r, err := vault.ParseSyncRead(data)
			s.require(err)
			body, err := vault.SyncReadBody(r, f.CSRF)
			s.require(err)
			s.check(r.Authorization != nil && vault.VerifyAction(f.Signing, *r.Authorization, body),
				"request signature rejected")
		})
	}
	pages := make(map[string]vault.SyncPage)
	for name, p := range f.Pulls {
		s.test("pull/"+name, func() {
			r, err := vault.ParseSyncRead(f.Requests[p.Request])
			s.require(err)
			if p.Protocols != nil {
				r.Protocols = p.Protocols
			}
			err = vault.VerifySyncRead(r, f.CSRF, f.Signing)
			switch p.Response.Status {
			case 400:
				failure := read[struct {
					Error string `json:"error"`
				}](s, p.Response.Body)
				s.code(err, failure.Error)
			case 200:
				s.require(err)
				body := read[map[string]raw](s, p.Response.Body)
				events := make([]vault.SyncEvent, 0)
				for _, event := range read[[]string](s, body["events"]) {
					entry, ok := f.Events[event]
					s.check(ok, "unknown event "+event)
					events = append(events, entry)
				}
				body["events"] = raw(wire(s, events))
				page, err := vault.ParseSyncPage(wire(s, body))
				s.require(err)
				pages[name] = page
			default:
				s.check(false, "unexpected pull status")
			}
		})
	}
	for _, transcript := range f.Transcripts {
		state := vault.NewReplicaState()
		s.equal(wire(s, state.Pin), wire(s, f.Pins["genesis"]))
		for index, entry := range transcript.Steps {
			s.test(fmt.Sprintf("%s/%d", transcript.ID, index+1), func() {
				if entry.Enqueue != "" {
					write, ok := writes[entry.Enqueue]
					s.check(ok, "unknown enqueue")
					next, err := context.Enqueue(state, write, false)
					s.require(err)
					state = next
				}
				next, err := s.syncStep(f, context, writes, pages, state, entry)
				state = next
				if entry.Expected.Error == "" {
					s.require(err)
				} else {
					s.code(err, entry.Expected.Error)
				}
				pin, ok := f.Pins[entry.Expected.Pin]
				s.check(ok, "unknown expected pin")
				s.equal(wire(s, state.Pin), wire(s, pin))
				unit := state.Units[first.ObjectID].Envelope
				if entry.Expected.Unit == "" {
					s.check(unit == nil, "unexpected stored envelope")
				} else {
					e, ok := f.Events[entry.Expected.Unit]
					s.check(ok, "unknown expected event")
					s.equal(wire(s, unit), wire(s, e.Envelope))
				}
				if entry.Expected.Pending == "" {
					s.check(state.Pending == nil, "unexpected pending write")
				} else {
					write, ok := writes[entry.Expected.Pending]
					s.check(ok && state.Pending != nil, "missing pending write")
					s.equal(wire(s, state.Pending.Write), wire(s, write))
				}
			})
		}
	}
}

func (s *suite) syncStep(f syncFixture, context vault.ReplicaContext, writes map[string]vault.SyncWrite,
	pages map[string]vault.SyncPage, state vault.ReplicaState, entry step,
) (vault.ReplicaState, error) {
	if entry.Push != "" {
		retry, err := state.RetryWrite()
		s.require(err)
		write, ok := writes[entry.Push]
		s.check(ok && retry != nil, "missing retry write")
		s.equal(wire(s, *retry), wire(s, write))
		if entry.LostReceipt {
			s.check(len(entry.Pulls) == 0, "pull after lost receipt")
			return state, vault.Code("receipt-lost")
		}
	}
	head := state.Pin
	batch := make([]vault.SyncPage, 0, len(entry.Pulls))
	for i, name := range entry.Pulls {
		p, ok := f.Pulls[name]
		s.check(ok, "unknown pull "+name)
		request, err := vault.ParseSyncRead(f.Requests[p.Request])
		s.require(err)
		s.check(request.Head == head.Head(), "signed request head differs from replica head")
		if p.Protocols != nil {
			request.Protocols = p.Protocols
		}
		if err := vault.VerifySyncRead(request, f.CSRF, f.Signing); err != nil {
			s.check(i+1 == len(entry.Pulls), "steps left after request failure")
			return state, err
		}
		page, ok := pages[name]
		s.check(ok, "missing page")
		if entry.Complete {
			batch = append(batch, page)
			// Advance only the expected next request head. ApplyPages authenticates the batch before commit.
			if len(page.Events) > 0 {
				last := page.Events[len(page.Events)-1]
				head.Cursor, head.Checkpoint = last.Cursor, &last.Checkpoint
			}
		} else {
			state, err = context.ApplyPages(state, []vault.SyncPage{page}, false, false)
			if err != nil {
				s.check(i+1 == len(entry.Pulls), "steps left after page failure")
				return state, err
			}
			head = state.Pin
		}
	}
	if entry.Complete {
		var err error
		state, err = context.ApplyPages(state, batch, true, false)
		if err != nil {
			return state, err
		}
	}
	if entry.Push != "" {
		return state.Acknowledge(writes[entry.Push].OperationID)
	}
	return state, nil
}
