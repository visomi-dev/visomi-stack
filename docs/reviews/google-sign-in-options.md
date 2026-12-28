# Google sign-in presentation options (VIS-28)

The gateway uses a first-party button with a server redirect in single mode
and the Google Identity Services (GIS) button in split mode.

| Concern          | Single mode                                                         | Split mode                                                             |
| ---------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Button           | Application-owned dimensions, accessible name and busy state        | Google controls the visible button's height, typography and corners    |
| Browser requests | First-party pages initiate a top-level navigation to Google         | The auth page loads the GIS script and iframe from Google              |
| Configuration    | `GOOGLE_AUTH_CLIENT_ID` and server-only `GOOGLE_AUTH_CLIENT_SECRET` | `GOOGLE_AUTH_CLIENT_ID` and authorized JavaScript origin `AUTH_ORIGIN` |
| Return to Stack  | Exact OAuth redirect URI `<SITE_ORIGIN>/api/auth/google/callback`   | GIS supplies an ID token for `POST /api/auth/google/complete`          |

## Single mode

The button calls the CSRF-protected `POST /api/auth/google/start` and
navigates to the returned authorization URL. Missing either Google setting
disables the provider and hides the button. Other sign-in methods remain
available.

Google returns by top-level GET to the locale-independent API callback. The
host-only `SameSite=Lax` session cookie allows this navigation. The server
matches the hashed state and current session, consumes the flow, and exchanges
the code through the installed `google-auth-library` client. S256 PKCE uses a
verifier derived from the server secret, session and flow state. The flow
stores the state's hash, nonce and validated destination. Google receives
`openid email` and the account chooser prompt.

The callback is rate limited, uses `Cache-Control: no-store` and
`Referrer-Policy: no-referrer`, and is excluded from HTTP telemetry. A 303
returns the browser to the localized application with a controlled result.
When extra email verification is required, the verification page retrieves
its pending flow from the session. Login, linking and reauthentication share
token and account validation and the existing Passport session machinery.

## Split mode

GIS keeps the provider-rendered button and submits its ID token to the
existing completion route. The adapter passes the page locale, selects
`outline` or `filled_black` for the theme and follows the available width up
to 400px. Google's iframe controls the 40px visible height. Container CSS
controls spacing and alignment around it. The auth document uses
`strict-origin` so GIS can validate its embedding origin. CSP permits GIS
sources on that surface only.

The isolated Chromium rendering review covered English and Spanish, light
and dark themes, and 320px, 390px and 1280px viewports with synthetic auth
responses. That review exercised button presentation. Use the
[deployment guide](../deployment.md#switch-domain-modes) for the OAuth client
configuration in either mode.

[GIS rendering API](https://developers.google.com/identity/gsi/web/reference/js-reference#GsiButtonConfiguration)
· [Google branding](https://developers.google.com/identity/branding-guidelines)
· [Google server flow](https://developers.google.com/identity/openid-connect/openid-connect#server-flow)
