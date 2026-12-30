using ContractSmoke.Client;

namespace ContractSmoke;

internal static class Smoke
{
    internal static async Task Check(ApiClient client)
    {
        _ = await client.Example.Vault.PairingRequests.GetAsync();
        _ = await client.Auth.Session.GetAsync();
        _ = await client.Example.Cloud.Workspaces.GetAsync();
    }
}
