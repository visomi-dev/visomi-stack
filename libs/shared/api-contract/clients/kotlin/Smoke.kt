import org.openapitools.client.apis.PersistenceApi
import org.openapitools.client.apis.SessionsApi

fun smoke() = listOf(
    PersistenceApi::vaultPairingRequests,
    SessionsApi::sessionsGetSession,
    PersistenceApi::cloudWorkspaces,
)
