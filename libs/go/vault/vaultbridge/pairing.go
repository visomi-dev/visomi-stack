package vaultbridge

import "github.com/visomi-dev/visomi-stack/libs/go/vault"

type pairingArgs struct {
	Code    string            `json:"code,omitzero"`
	Proof   vault.DeviceProof `json:"proof,omitzero"`
	Signer  vault.SigningPin  `json:"signer,omitzero"`
	Message string            `json:"message,omitzero"`
}

func (s *Session) pairing(op string, input []byte) ([]byte, error) {
	var recipient *vault.PairingRecipient
	var approver *vault.PairingApprover
	switch op {
	case "pairing-finish":
		recipient, s.recipient = s.recipient, nil
		if recipient == nil {
			return nil, vault.Corrupt
		}
		defer recipient.Clear()
	case "pairing-confirm":
		approver, s.approver = s.approver, nil
		if approver == nil {
			return nil, vault.Corrupt
		}
		defer approver.Clear()
	}
	return with(input, func(p pairingArgs) ([]byte, error) {
		switch op {
		case "pairing-start":
			if s.recipient != nil || s.approver != nil {
				return nil, vault.Corrupt
			}
			if p.Code == "" {
				code, err := vault.GeneratePairingCode()
				if err != nil {
					return nil, err
				}
				p.Code = code
			}
			state, request, err := vault.StartPairingRecipient(p.Code)
			if err != nil {
				return nil, err
			}
			s.recipient = state
			return result(struct {
				Code    string `json:"code"`
				Request string `json:"request"`
			}{p.Code, request}, nil)
		case "pairing-answer":
			if s.recipient != nil || s.approver != nil {
				return nil, vault.Corrupt
			}
			state, response, err := vault.StartPairingApprover(p.Code, p.Proof, p.Signer, p.Message)
			if err != nil {
				return nil, err
			}
			s.approver = state
			return result(response, nil)
		case "pairing-finish":
			return result(recipient.Finish(p.Proof, p.Signer, p.Message))
		case "pairing-confirm":
			return result(true, approver.Finish(p.Message))
		case "pairing-clear":
			if s.recipient != nil {
				s.recipient.Clear()
				s.recipient = nil
			}
			if s.approver != nil {
				s.approver.Clear()
				s.approver = nil
			}
			return result(true, nil)
		default:
			return nil, vault.Malformed
		}
	})
}
