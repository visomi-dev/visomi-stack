package vaultbridge

import (
	"strconv"

	"github.com/visomi-dev/visomi-stack/libs/go/vault"
)

type membershipInput struct {
	Log     raw                 `json:"log"`
	Pin     vault.MembershipPin `json:"pin"`
	OwnerID string              `json:"ownerId"`
}

func (m membershipInput) verify(key vault.KeyDomain) (*vault.VerifiedMembership, error) {
	return vault.VerifyMembershipLog(m.Log, m.Pin, m.OwnerID, key)
}

type replicaContext struct {
	Key          vault.KeyDomain   `json:"key"`
	Target       vault.Scope       `json:"target"`
	MinimumEpoch int               `json:"minimumEpoch"`
	DataKeys     map[string]string `json:"dataKeys"`
}

func (c replicaContext) keys() (vault.ReplicaContext, func(), error) {
	keys := make(map[int][]byte, len(c.DataKeys))
	cleanup := func() {
		for _, key := range keys {
			clear(key)
		}
	}
	for wireGeneration, encoded := range c.DataKeys {
		gen, err := strconv.Atoi(wireGeneration)
		if err != nil || gen < 1 || gen > 2147483647 || strconv.Itoa(gen) != wireGeneration {
			cleanup()
			return vault.ReplicaContext{}, nil, vault.Malformed
		}
		key, err := vault.Bytes(encoded, 32)
		if err != nil {
			cleanup()
			return vault.ReplicaContext{}, nil, err
		}
		keys[gen] = key
	}
	return vault.ReplicaContext{Key: c.Key, Target: c.Target, MinimumEpoch: c.MinimumEpoch, DataKeys: keys}, cleanup, nil
}

func syncOperation(op string, data []byte) ([]byte, error) {
	switch op {
	case "membership":
		return with(data, func(p struct {
			Membership membershipInput      `json:"membership"`
			Key        vault.KeyDomain      `json:"key"`
			Roster     *[]vault.RosterEntry `json:"roster,omitzero"`
		}) ([]byte, error) {
			m, err := p.Membership.verify(p.Key)
			if err != nil {
				return nil, err
			}
			if p.Roster != nil {
				if err := m.RequireRoster(*p.Roster); err != nil {
					return nil, err
				}
			}
			return result(m.Head(), nil)
		})
	case "verify-read":
		return with(data, func(p struct {
			Read    raw    `json:"read"`
			CSRF    string `json:"csrf"`
			Signing string `json:"signing"`
		}) ([]byte, error) {
			r, err := vault.ParseSyncRead(p.Read)
			if err != nil {
				return nil, err
			}
			return result(true, vault.VerifySyncRead(r, p.CSRF, p.Signing))
		})
	case "verify-write":
		return with(data, func(p struct {
			Write   raw    `json:"write"`
			Signing string `json:"signing"`
		}) ([]byte, error) {
			w, err := vault.ParseSyncWrite(p.Write)
			if err != nil {
				return nil, err
			}
			return result(true, vault.VerifySyncWrite(w, p.Signing))
		})
	case "verify-checkpoint":
		return with(data, func(p struct {
			Context          replicaContext  `json:"context"`
			Membership       membershipInput `json:"membership"`
			RecoveryDeviceID string          `json:"recoveryDeviceId"`
			Pin              vault.SyncPin   `json:"pin"`
			Recovery         raw             `json:"recovery"`
		}) ([]byte, error) {
			context, cleanup, err := p.Context.keys()
			if err != nil {
				return nil, err
			}
			defer cleanup()
			m, err := p.Membership.verify(context.Key)
			if err != nil {
				return nil, err
			}
			r, err := vault.ParseSyncRecovery(p.Recovery)
			if err != nil {
				return nil, err
			}
			return result(true, vault.VerifySyncRecovery(r, p.Pin, context, m, p.RecoveryDeviceID))
		})
	case "checkpoint":
		return with(data, func(p struct {
			State  vault.ReplicaState `json:"state"`
			Key    vault.KeyDomain    `json:"key"`
			Target vault.Scope        `json:"target"`
		}) ([]byte, error) {
			return vault.SyncStateMessage(p.State.CheckpointUnits(), p.State.Pin.Head(), p.Key, p.Target)
		})
	case "replica":
		return with(data, replica)
	default:
		return nil, vault.Malformed
	}
}

type replicaInput struct {
	Kind             string             `json:"kind"`
	Context          replicaContext     `json:"context"`
	State            vault.ReplicaState `json:"state"`
	OperationID      string             `json:"operationId,omitzero"`
	RequireWriter    bool               `json:"requireWriter,omitzero"`
	Automatic        bool               `json:"automatic,omitzero"`
	Complete         bool               `json:"complete,omitzero"`
	Write            raw                `json:"write,omitzero"`
	Pages            []raw              `json:"pages,omitzero"`
	Recovery         raw                `json:"recovery,omitzero"`
	Membership       membershipInput    `json:"membership,omitzero"`
	RecoveryDeviceID string             `json:"recoveryDeviceId,omitzero"`
	Generation       int                `json:"generation,omitzero"`
	Epoch            int                `json:"epoch,omitzero"`
}

func replica(p replicaInput) ([]byte, error) {
	context, cleanup, err := p.Context.keys()
	if err != nil {
		return nil, err
	}
	defer cleanup()
	switch p.Kind {
	case "initial":
		return result(vault.NewReplicaState(), nil)
	case "retry":
		return result(p.State.RetryWrite())
	case "acknowledge":
		return result(p.State.Acknowledge(p.OperationID))
	case "advance":
		return result(p.State.AdvanceControl(p.Generation, p.Epoch))
	case "enqueue", "resolve":
		var write *vault.SyncWrite
		if p.Write != nil && string(p.Write) != "null" {
			w, err := vault.ParseSyncWrite(p.Write)
			if err != nil {
				return nil, err
			}
			write = &w
		}
		if p.Kind == "resolve" {
			if p.Write == nil {
				return nil, vault.Malformed
			}
			return result(context.Resolve(p.State, p.OperationID, write, p.Automatic, p.RequireWriter))
		}
		if write == nil {
			return nil, vault.Malformed
		}
		return result(context.Enqueue(p.State, *write, p.RequireWriter))
	case "apply", "recover":
		pages := make([]vault.SyncPage, 0, len(p.Pages))
		for _, raw := range p.Pages {
			page, err := vault.ParseSyncPage(raw)
			if err != nil {
				return nil, err
			}
			pages = append(pages, page)
		}
		var state vault.ReplicaState
		if p.Kind == "recover" {
			recovery, err := vault.ParseSyncRecovery(p.Recovery)
			if err != nil {
				return nil, err
			}
			membership, err := p.Membership.verify(context.Key)
			if err != nil {
				return nil, err
			}
			state, err = context.InstallRecovery(p.State, recovery, membership, p.RecoveryDeviceID, pages, p.Complete, p.RequireWriter)
			return replicaResult(state, err)
		}
		state, err = context.ApplyPages(p.State, pages, p.Complete, p.RequireWriter)
		return replicaResult(state, err)
	default:
		return nil, vault.Malformed
	}
}

// Writer reconciliation can fail after the authenticated history commits.
func replicaResult(state vault.ReplicaState, err error) ([]byte, error) {
	if err != nil && err != vault.WriterSyncRequired {
		return nil, err
	}
	return result(struct {
		State vault.ReplicaState `json:"state"`
		Error string             `json:"error"`
	}{state, vault.ErrorCode(err)}, nil)
}
