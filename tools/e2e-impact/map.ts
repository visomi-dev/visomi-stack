// Tag the features a spec verifies through its assertions. Signing in, enrolling a vault,
// and other fixture steps get their own coverage from the specs that verify those features.
// Selection runs whole spec files. Use test-level tags when a file verifies several features.
// Map feature-specific sources narrowly and shared sources to the features that use them.
const authTags = [
  '@sign-in',
  '@sign-up',
  '@pwd-auth',
  '@pwd-reset',
  '@otp',
  '@google',
  '@recovery-codes',
  '@totp',
  '@devices',
  '@passkeys',
  '@session',
  '@security-ui',
] as const;

const vaultTags = [
  '@vault-setup',
  '@vault-unlock',
  '@pairing',
  '@recovery',
  '@sync',
  '@backup',
  '@unlock-methods',
] as const;

// These files verify distinct features or their integration. Adding another tag requires review here.
export const crossFeatureSpecs: Readonly<Record<string, readonly string[]>> = {
  // The HTTP auth suites exercise session handling, both credential flows, and the host boundary.
  'apps/web/api/e2e/authentication.e2e.spec.ts': ['@api', '@passkeys', '@session', '@telemetry', '@pwd-auth', '@otp'],
  'apps/web/gateway/e2e/authentication.e2e.spec.ts': ['@gateway', '@session', '@passkeys', '@api', '@pwd-auth', '@otp'],
  // Access coverage spans registration, second factors, resets, and session isolation.
  'apps/web/app-e2e/auth/access.auth.spec.ts': ['@sign-up', '@pwd-auth', '@session', '@otp', '@sign-in', '@pwd-reset'],
  // The same form-progress checks cover independent signup, verification, and recovery forms.
  'apps/web/app-e2e/auth/busy-forms.auth.spec.ts': [
    '@sign-up',
    '@pwd-auth',
    '@pwd-reset',
    '@recovery-codes',
    '@devices',
    '@otp',
  ],
  'apps/web/app-e2e/auth/entry.auth.spec.ts': ['@sign-in', '@sign-up', '@i18n', '@otp'],
  'apps/web/app-e2e/auth/hosts.auth.spec.ts': ['@gateway', '@sign-in', '@sign-up', '@session'],
  'apps/web/app-e2e/auth/presentation.auth.spec.ts': ['@sign-in', '@sign-up', '@pwd-auth', '@security-ui'],
  // The security pages independently verify device review, factors, password, email, and sessions.
  'apps/web/app-e2e/auth/security.auth.spec.ts': [
    '@devices',
    '@session',
    '@totp',
    '@recovery-codes',
    '@pwd-auth',
    '@otp',
    '@sign-in',
  ],
  // The vault journeys verify setup, local custody, and what persists across reload and sync.
  'apps/web/app-e2e/auth/configured-vault-reload.auth.spec.ts': ['@vault-unlock', '@session', '@shell', '@vault-setup'],
  'apps/web/app-e2e/auth/vault-demo.auth.spec.ts': ['@vault-setup', '@backup', '@vault-unlock', '@sync', '@session'],
};

export const sourceTags = {
  'apps/web/auth/src/app/auth/**': authTags,
  'apps/web/vault/src/app/**': vaultTags,
  'apps/web/vault/src/app/shared/vault/unlock-passkeys.ts': ['@passkeys', ...vaultTags],
  'libs/web/frontend/angular/src/app/auth/**': authTags,
  'libs/web/frontend/angular/src/app/hosts.ts': ['@gateway', '@session', ...vaultTags],
  'libs/web/frontend/angular/src/app/{host-entry,layouts,not-found}/**': ['@gateway', '@shell'],
  'libs/web/frontend/angular/src/app/i18n/**': ['@i18n'],
  'libs/web/frontend/angular/src/app/observability/**': ['@consent', '@telemetry'],
  'libs/web/frontend/angular/src/app/shared/db/**': ['@cloud', ...vaultTags],
  'libs/web/frontend/angular/src/app/shared/realtime/**': ['@sync', '@pairing'],
  'libs/web/frontend/angular/src/app/strict-csp.ts': ['@gateway'],
  'apps/web/gateway/src/{surface-api,web-origins,session-continuation}*.ts': [
    '@gateway',
    '@session',
    '@sign-in',
    ...vaultTags,
  ],
  'apps/web/vault/src/app/db/example/vault/vault-routes.ts': ['@gateway', '@session', '@vault-unlock'],
  'apps/web/app/src/app/auth/passkeys/sign-in/**': ['@sign-in'],
  'apps/web/app/src/app/auth/passkeys/sign-up/**': ['@sign-up'],
  'apps/web/app/src/app/auth/passkeys/manage/**': ['@passkeys'],
  'apps/web/app/src/app/auth/passkeys/passkeys*.ts': ['@passkeys', '@sign-in', '@sign-up', '@vault-setup', '@pairing'],
  'apps/web/app/src/app/auth/password/credentials/**': ['@pwd-auth', '@sign-in', '@sign-up'],
  'apps/web/app/src/app/auth/password/verify/**': ['@pwd-auth', '@otp', '@totp'],
  'apps/web/app/src/app/auth/password/manage/**': ['@pwd-auth'],
  'apps/web/app/src/app/auth/password/{reset,reset-request}/**': ['@pwd-reset'],
  'apps/web/app/src/app/auth/password/{passwords,validation*}.ts': ['@pwd-auth', '@pwd-reset', '@recovery-codes'],
  'apps/web/app/src/app/auth/email/**': ['@otp'],
  'apps/web/app/src/app/auth/google/**': ['@google'],
  'apps/web/app/src/app/auth/recovery/**': ['@recovery-codes'],
  'apps/web/app/src/app/auth/totp/{backup-codes,backup-display}/**': ['@recovery-codes'],
  'apps/web/app/src/app/auth/totp/{manage,qr-code}/**': ['@totp'],
  'apps/web/app/src/app/auth/totp/totp.ts': ['@totp', '@recovery-codes'],
  'apps/web/app/src/app/auth/devices/**': ['@devices'],
  'apps/web/app/src/app/auth/session/**': ['@session', '@observability'],
  'apps/web/app/src/app/auth/session/reauthenticate/**': ['@pwd-auth', '@google', '@devices'],
  'apps/web/app/src/app/auth/session/methods.ts': ['@passkeys', '@pwd-auth', '@google', '@totp'],
  'apps/web/app/src/app/auth/session/browser-realtime-session*.ts': ['@cloud', '@sync'],
  'apps/web/app/src/app/auth/{session/security,passkeys/manage,password/manage,google/manage,totp/{manage,backup-codes}}/**':
    ['@security-ui'],
  'apps/web/app/src/app/auth/shared/{code-entry,email-entry,resend}/**': ['@otp', '@devices'],
  'apps/web/app/src/app/auth/shared/code-entry/**': ['@pwd-auth', '@pwd-reset', '@recovery-codes', '@totp'],
  'apps/web/app/src/app/auth/shared/{email-entry,resend}/**': [
    '@sign-in',
    '@sign-up',
    '@pwd-auth',
    '@pwd-reset',
    '@recovery-codes',
  ],
  'apps/web/app/src/app/auth/shared/{action*.ts,feedback/**,form-errors.ts,http*.ts,journey.ts,navigation.ts}':
    authTags,
  'apps/web/app/src/app/auth/layouts/**': [...authTags, '@consent'],

  'apps/web/app/src/app/db/{example-pairing-*,example-vault-pairing*,example-vault-devices/**}': ['@pairing'],
  'apps/web/app/src/app/db/{example-vault-recovery*,example-recovery-*}.ts': ['@recovery'],
  'apps/web/app/src/app/db/{example-recovery-setup,example-vault-recovery*}.ts': ['@vault-setup', '@pairing'],
  'apps/web/app/src/app/db/{example-sync-*,vault-note-draft}.ts': ['@sync'],
  'apps/web/app/src/app/db/example-transport.ts': ['@sync', '@backup'],
  'apps/web/app/src/app/db/example-vault-enrollment*.ts': ['@vault-setup', '@pairing', '@recovery'],
  'apps/web/app/src/app/db/example/cloud/**': ['@cloud'],
  'apps/web/app/src/app/db/example-availability.ts': ['@cloud', '@pairing'],
  'apps/web/app/src/app/db/example-contracts.ts': [...vaultTags, '@cloud'],
  'apps/web/app/src/app/db/{example-membership*,example-private-resource*,example-vault-profile,example-vault-workspaces*,example-workspace*,example-pin-reload*,example-route*}.ts':
    vaultTags,
  'apps/web/app/src/app/db/example/{example.ts,example.html,example-{access,setup}.spec.ts,vault/**}': vaultTags,
  'apps/web/app/src/app/shared/db/database*.ts': vaultTags,
  'apps/web/app/src/app/shared/db/http.ts': [...vaultTags, '@cloud'],
  'apps/web/app/src/app/shared/vault/{local-alternate,unlock-capabilities*}.ts': [
    '@unlock-methods',
    '@vault-setup',
    '@pairing',
  ],
  'apps/web/app/src/app/shared/vault/{vault-auto-lock*,vault-bindings}.ts': ['@vault-unlock', '@unlock-methods'],
  'apps/web/app/src/app/shared/vault/{vault-sync-*.ts,vault-sync-indicator/**}': ['@sync'],
  'apps/web/app/src/app/shared/vault/{local-unlock*,vault-messages*,vault-panel/**,vault-session*}': vaultTags,
  'apps/web/app/src/app/shared/realtime/**': ['@cloud'],
  'apps/web/app/src/app/vault/unlock/**': ['@vault-unlock', '@unlock-methods'],
  'apps/web/app/src/app/observability/**': ['@consent', '@telemetry'],
  'apps/web/app/src/app/observability/dashboard/**': ['@observability'],
  'apps/web/app/src/app/{foundations,home,not-found}/**': ['@shell'],
  'apps/web/app/src/app/i18n/**': ['@i18n'],
  'apps/web/app/src/{server,ssr-*}.ts': ['@gateway'],
  'apps/web/api/src/openapi*.ts': ['@api'],
  'apps/web/api/src/observability/**': ['@observability'],
  'apps/web/api/src/assets/**': ['@api'],
  'apps/web/api/src/access/**': ['@persistence-access', ...vaultTags, '@cloud'],
  'apps/web/api/src/auth/email/**': ['@otp'],
  'apps/web/api/src/auth/google/**': ['@google'],
  'apps/web/api/src/auth/password/**': ['@pwd-auth'],
  'apps/web/api/src/auth/password/crypto*.ts': ['@recovery-codes', '@pwd-reset'],
  'apps/web/api/src/auth/recovery/**': ['@recovery-codes', '@pwd-reset'],
  'apps/web/api/src/auth/totp/**': ['@totp', '@recovery-codes'],
  'apps/web/api/src/auth/devices/**': ['@devices', '@recovery-codes'],
  'apps/web/api/src/auth/sessions/**': ['@session'],
  'apps/web/api/src/auth/methods/**': ['@api', '@security-ui'],
  'apps/web/api/src/auth/passkeys/provider-name*.ts': ['@passkeys'],
  'apps/web/api/src/auth/passkeys/{contract,controller,router,service*}.ts': ['@passkeys', ...vaultTags],
  'apps/web/api/src/auth/{router,runtime}*.ts': ['@api', ...authTags],
  'apps/web/api/src/auth/shared/**': ['@api', ...authTags],
  'apps/web/api/src/auth/shared/{contracts,http,identity}.ts': ['@observability'],
  'apps/web/api/src/db/cloud-example.ts': ['@cloud'],
  'apps/web/api/src/db/{backup-payload,s3-backup*}.ts': ['@backup'],
  'apps/web/api/src/db/recovery-*.ts': ['@recovery', '@vault-setup'],
  'apps/web/api/src/db/{devices,device-schemas}.ts': ['@vault-setup', '@pairing', '@recovery'],
  'apps/web/api/src/db/{device-history,device-proof*,membership*,vault-access*,vault-contracts,vault-router}.ts':
    vaultTags,
  'apps/web/api/src/db/{opaque,sync-device,sync-state,vault-watch}.ts': ['@sync', '@backup', '@pairing', '@recovery'],
  'apps/web/api/src/db/{records,operation-time}.ts': ['@sync', '@pairing', '@recovery', '@backup', '@cloud'],
  'apps/web/api/src/db/{router,contracts,composition*,maintenance}.ts': [...vaultTags, '@cloud'],
  'apps/web/api/src/db/{router,contracts}.ts': ['@persistence-access'],
  'apps/web/api/tests/integration/vault-objects-compaction.integration.spec.ts': ['@sync', '@backup'],
  'apps/web/api/src/example/router.ts': ['@persistence-access', ...vaultTags, '@cloud'],
  'apps/web/api/src/example/cloud-sharing*.ts': ['@cloud'],
  'apps/jobs/worker/{src/**,project.json,rolldown.config.ts,package.json}': ['@gateway', '@otp'],
  'apps/web/gateway/src/*': ['@gateway'],
  'apps/web/gateway/src/assets/**': ['@gateway'],
  'apps/web/gateway/src/{api-module,page-errors}*.ts': ['@telemetry'],
  'apps/web/site/src/{components,scripts}/**': ['@site', '@site-pages'],
  'apps/web/site/src/pages/{index.astro,*/{index,architecture,docs}.astro}': ['@site-pages'],
  'apps/web/site/src/pages/{404.astro,500.astro,*/{foundations,button,ui}.astro,*/{system-errors,ui}/**}': ['@site'],
  'apps/web/site/src/pages/*/ui/shell.astro': ['@shell'],
  'apps/web/site/src/pages/*/privacy/**': ['@consent'],
  'apps/web/site/src/components/{site/**,app-shell.astro,nav-item.astro,navbar.astro,sidebar.astro,theme-*.astro,topbar.astro}':
    ['@shell', '@i18n', '@consent'],
  'apps/web/site/src/{content/**,i18n.ts}': ['@site', '@site-pages', '@i18n'],
  'apps/web/site/src/consent-confirmation.ts': ['@site', '@consent'],
  'apps/web/site/src/browser-privacy.ts': ['@site', '@consent', '@telemetry'],
  'apps/web/site/src/{observability.ts,logger.js}': ['@telemetry'],
  'apps/web/site/src/{blog/**,env.d.ts,pages/**/blog/**,pages/{sitemap.xml,robots.txt}.ts}': ['@blog'],
  'apps/web/site/tools/blog-*': ['@blog'],
  'content/blog/**': ['@blog'],
  'apps/web/site/src/ui-docs.ts': ['@site'],
  'apps/web/site/public/**': ['@site', '@site-pages'],

  'libs/web/frontend/db/src/{index.ts,storage.ts,lib/crypto/**,lib/db/database.ts}': vaultTags,
  'libs/web/frontend/db/src/lib/{db/replica-storage.ts,sync/**}': ['@sync', '@backup'],
  'libs/web/frontend/db/src/lib/db/{vault-key-row,vault-storage}.ts': vaultTags,
  'libs/web/frontend/db/src/lib/vault/{recovery-copy,recovery-phrase,eff-large-wordlist}.ts': [
    '@recovery',
    '@vault-setup',
  ],
  'libs/web/frontend/db/src/lib/vault/{backup,recovery}.ts': ['@recovery', '@backup', '@vault-setup'],
  'libs/web/frontend/db/src/lib/vault/{local-passkey,pin,prf*,stored-key}.ts': [
    '@vault-setup',
    '@vault-unlock',
    '@pairing',
    '@recovery',
    '@unlock-methods',
  ],
  'libs/web/frontend/db/src/lib/vault/{browser-vault,*-custody*,generation-reload*,vault-*,writer-reservations}.ts':
    vaultTags,
  'libs/web/frontend/db/{tests,tools}/**': vaultTags,

  'libs/shared/db/src/lib/recovery-copy.ts': ['@recovery', '@vault-setup'],
  'libs/shared/db/src/lib/pairing-code-contract.ts': ['@pairing'],
  'libs/shared/db/src/lib/backup-contract.ts': ['@backup'],
  'libs/shared/db/src/lib/{crypto-contract,device-contract,membership*,sync-contract,vault-contract}.ts': vaultTags,
  'libs/shared/db/src/{index.ts,lib/{example,operations*,policy*}.ts}': [...vaultTags, '@cloud'],
  'libs/shared/db/fixtures/**': vaultTags,

  'libs/backend/db/src/lib/{schema-auth*,tokens}.ts': authTags,
  'libs/backend/db/src/lib/schema-auth.ts': ['@observability'],
  'libs/web/{backend/shared/src/lib/observability/lib/http-operations,shared/observability/src/lib/{activity,features,jaeger-traces}}.ts':
    ['@observability'],
  'apps/web/app/src/app/ui/data/line-chart/**': ['@observability', '@shell'],
  'libs/web/frontend/ui/src/lib/line-chart.ts': ['@observability', '@shell'],
  'apps/web/realtime/src/observability.ts': ['@observability', '@cloud', '@sync', '@devices'],
  'libs/backend/db/src/lib/schema-vault.ts': vaultTags,
  'libs/backend/db/src/lib/backup-objects.ts': ['@backup'],
  'libs/backend/db/src/lib/schema-persistence*.ts': [...vaultTags, '@cloud'],
  'libs/backend/db/src/lib/schema-blog.ts': ['@blog'],
  'libs/backend/db/src/lib/schema-visits*.ts': ['@telemetry'],
} as const;

// These are loaded by the Playwright config via command strings, not by a spec import.
const testEntrypoints = [
  'apps/web/app-e2e/auth/support/{serve,teardown,s3-virtual-host}.ts',
  'apps/web/{api,gateway,site}/e2e/support/{serve,teardown,telemetry-preload}.*',
  '**/playwright.config.*',
] as const;

export const globalEntrypoints = [
  'apps/web/{app,auth,vault}/src/app/app.*',
  'apps/web/{auth,vault}/src/{index.html,main*.ts,server.ts}',
  'libs/web/frontend/angular/src/{server.ts,ssr-*.ts,app/app.*,app/shared/{navigation*,initial-navigation-render}.ts}',
  'apps/web/app/src/app/shared/navigation*.ts',
  'apps/web/app/src/{index.html,main*.ts,standalone.ts,server.ts}',
  'apps/web/{api,gateway,realtime}/src/{app,main,server}*.ts',
  ...testEntrypoints,
] as const;

export const viaImportGraph = [
  'apps/web/app/src/app/{layouts,ui}/**',
  'libs/web/frontend/angular/src/app/ui/**',
  'libs/{backend/shared,development/testing,web/backend/shared,web/frontend/ui,web/shared/observability}/**',
  'apps/web/app-e2e/{auth,src}/{fixtures,support}/**',
  'apps/web/{api,gateway,site}/e2e/{fixtures,support}/**',
] as const;

// Only this test project's Playwright and TypeScript commands consume its tsconfig.
export const projectConfig = 'apps/web/app-e2e/tsconfig.json';

// The host and fixture commands load .env or their own compose.env, respectively.
export const noE2e = [
  'docs/**',
  '**/*.md',
  '.env.example',
  '**/eslint.config.{js,cjs,mjs,ts,cts,mts}',
  'libs/tooling/**',
  '.github/workflows/release-stack.yml',
  // The manual storage reset and its isolated tests exercise an operator command.
  'tools/deployment/reset-all-data{,.spec,.integration}.mjs',
] as const;

export const ciWorkflow = '.github/workflows/ci.yml';

export const runAll = [
  ...globalEntrypoints,
  'apps/web/app/src/locales/**',
  'libs/web/frontend/angular/src/locales/**',
  'apps/web/site/src/{layouts,styles}/**',
  'libs/{shared/db,backend/db,web/frontend/{db,angular}}/{project.json,tsconfig*.json,vitest.config.*}',
  'libs/backend/db/{drizzle.config.ts,src/index.ts,src/lib/{database*,schema.ts,migrations/**},tools/migrate.mjs}',
  'apps/web/{edge,realtime}/**',
  'assets/brand/**',
  '**/styles*.css',
  '**/.gitkeep',
  '{package.json,tsconfig*.json,project.json}',
  'apps/**/{package.json,tsconfig*.json,project.json}',
  '**/{astro.config.*,rolldown.config.*,standalone.config.*}',
  'pnpm-{lock,workspace}.yaml',
  'nx.json',
  '.nxignore',
  '.node-version',
  '.postcssrc.json',
  'patches/**',
  ciWorkflow,
  '**/{Dockerfile,Dockerfile.*,.dockerignore,compose*.yml,compose*.yaml}',
  'tools/development/**',
  'tools/e2e-impact/**',
] as const;

export const sourceRoots = [
  'apps/web/app/src/',
  'apps/web/auth/src/',
  'apps/web/vault/src/',
  'apps/web/api/src/',
  'apps/web/gateway/src/',
  'apps/web/realtime/src/',
  'apps/web/site/src/',
  'apps/web/site/public/',
  'apps/web/site/tools/',
  'content/blog/',
  'libs/',
] as const;

export const suites = [
  { project: 'web-api', root: 'apps/web/api', testDir: 'e2e', auth: false },
  { project: 'web-app-e2e', root: 'apps/web/app-e2e', testDir: 'src', auth: false },
  { project: 'web-app-e2e', root: 'apps/web/app-e2e', testDir: 'auth', auth: true },
  { project: 'web-gateway', root: 'apps/web/gateway', testDir: 'e2e', auth: false },
  { project: 'web-site', root: 'apps/web/site', testDir: 'e2e', auth: false },
] as const;
