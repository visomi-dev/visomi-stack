# Background jobs

The API decides when to send an authentication code or security notice. With
`QUEUE_REDIS_URL` set, standalone API and gateway processes enqueue that work
in BullMQ. The separate `worker` process reads the queue, renders the existing
MJML-derived template, and sends it through SMTP. With the queue URL unset,
the API or gateway uses its configured SMTP transport directly.

## Local startup

Use a development SMTP account and the same private Redis service for the producer
and consumer. Export `SESSION_SECRET` and the SMTP settings below, then start the
checkout's Compose project.

```sh
QUEUE_REDIS_URL=redis://redis:6379 pnpm dev:compose --profile mail-worker up --build app worker
```

For a host-run gateway or API, start Redis with `pnpm dev:compose up -d redis`,
get its loopback port from `pnpm ports`, and set `QUEUE_REDIS_URL` to that address
in both processes. Start the consumer with `pnpm nx serve jobs-worker`. For an isolated
Redis and SMTP fixture, run `TEST_COMPOSE_CLI=podman DEV_PORT_BASE=47600 pnpm nx run jobs-worker:mail-integration`.

| Variable                     | Use                                                                                              |
| ---------------------------- | ------------------------------------------------------------------------------------------------ |
| `QUEUE_REDIS_URL`            | Required for the worker. Use the same `redis://` or `rediss://` URL for producers and consumers. |
| `SMTP_HOST`, `SMTP_FROM`     | Required for the worker.                                                                         |
| `SMTP_PORT`, `SMTP_SECURE`   | Port defaults to 587 with STARTTLS. Set `SMTP_SECURE=true` for implicit TLS.                     |
| `SMTP_USER`, `SMTP_PASSWORD` | Supply together when SMTP requires authentication.                                               |
| `SMTP_ALLOW_INSECURE_LOCAL`  | Test/development exception for loopback SMTP only.                                               |
| `MAIL_WORKER_CONCURRENCY`    | Concurrent deliveries per process. Defaults to 2, accepts 1–10.                                  |
| `OTEL_EXPORTER_OTLP_*`       | Optional [private OTLP span export](deployment.md#collector-configuration).                      |

Railway IaC configures the gateway and worker to share the private Redis broker,
and the worker references the gateway's SMTP settings. The worker fails startup
on missing required configuration. On SIGINT or SIGTERM it stops accepting jobs,
allows up to 15 seconds for active work, then closes SMTP and flushes telemetry.

## Delivery and privacy

Failed writes return the same controlled `mail_unavailable` where auth exposes
mail failures. Successful writes confirm queue acceptance. The worker attempts
delivery up to five times with exponential delays of 1, 2, 4, and 8 seconds.
It discards expired codes using the original auth-flow deadline. A stall or
ambiguous SMTP acknowledgement can cause duplicate mail. An outage, exhausted
retries, or lost Redis state can prevent delivery.
Queue writes and PostgreSQL changes use separate transactions.

Successful jobs are removed. The failed set retains up to 100 jobs with a
10-minute age limit. BullMQ applies age cleanup lazily when jobs finish. The
handler clears the payload and trace carrier before handled terminal failures.
A crash, stall, or failed cleanup can leave the payload in Redis until the job
is removed. A code still expires at the original auth deadline. Failed entries
are for diagnosis. Ask for a fresh code through the application rather than
replaying a failed job.

The queue stores a random job ID, recipient, message purpose or notice kind,
canonical template origin, and the code and expiry when needed. Redis is a private
data store. Use a no-eviction policy and choose persistence and backup access to
match the sensitivity of queued data. Logs and telemetry exclude mail data,
Redis keys, and raw errors. A separate carrier contains only the facade's
generated correlation IDs. Each attempt creates a `job.execute` child span
labeled `mail.deliver` in the original trace. The dashboard shows these attempts
under **Mail** when Jaeger export and querying are configured.

## Add a job

Keep the job name, strict Zod payload schema, delivery policy, and handler with
the owning capability. Keep correlation metadata separate and validate the domain
payload at the consumer. Have the HTTP capability decide when to enqueue and the
worker executable register the handler with explicitly owned resources. Allowlist
any new telemetry operation and test retries, terminal failures, and trace
propagation using synthetic data.
