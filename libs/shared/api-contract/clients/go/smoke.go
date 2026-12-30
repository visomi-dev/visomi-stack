package contractsmoke

import "contractsmoke/client"

func smoke(api *client.ApiClient) {
	_ = api.Example().Vault().PairingRequests().Get
	_ = api.Auth().Session().Get
	_ = api.Example().Cloud().Workspaces().Get
}
