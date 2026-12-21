# Publish a blog post

The public blog reads from PostgreSQL through the compiled Astro site and gateway. The source of the example introduction is in `content/blog/introducing-visomi-stack/`.

## Prepare the translations

1. Create a directory under `content/blog/` with a lowercase, hyphenated translation key.
2. Copy the example `metadata.json` as a starting point. Set `translationKey` to the directory name and fill in the `en` and `es` titles, summaries, and slugs. The Spanish edition uses Mexican Spanish and lives at `/es/blog/`. English lives at `/en/blog/`.
3. Write the article fragments in `en.html` and `es.html`. Start section headings at `h2` because the page renders the title as `h1`. Use descriptive link text and include alt text for informative images. The publishing tool validates the fragments against an allowlist of markup, attributes, and URL schemes.
4. Use `"status": "draft"` and `"publishedAt": null` during review. To publish a translation, set it to `"published"` and enter an ISO 8601 date with a timezone, such as `"2026-12-09T06:00:00Z"`. A future date schedules publication.

## Sync to PostgreSQL

Point `DATABASE_URL` at the intended development database. Apply the versioned schema and run the publisher from the workspace root.

```sh
pnpm nx run backend-db:db-migrate
pnpm nx run web-site:blog-sync
```

The publisher validates every translation before writing and syncs them together. Keep each translation's locale and slug stable after publication. Updates to the article preserve its URL and original publication date unless you change the date in metadata. To withdraw a translation, set it to `draft` and sync again. Removing a file or directory leaves its database rows in place.

Use the [local development setup](development.md) to start PostgreSQL through Podman Compose. For a standalone publishing trial, use a Compose project name unique to your checkout and an unused loopback port. This example uses synthetic values.

```sh
export COMPOSE_PROJECT_NAME="visomi-blog-$(node -p 'require("node:crypto").randomBytes(6).toString("hex")')"
export POSTGRES_PORT="$(pnpm --silent ports postgres)"
export REDIS_PORT="$(pnpm --silent ports redis)"
export MINIO_PORT="$(pnpm --silent ports minio)"
export MINIO_CONSOLE_PORT="$(pnpm --silent ports minioConsole)"
export POSTGRES_DB=blog_example POSTGRES_USER=blog_example
export POSTGRES_PASSWORD=synthetic-blog-password
export APP_PORT="$(pnpm --silent ports gateway)"
export SITE_ORIGIN="http://site.stack.localhost:${APP_PORT}"
export AUTH_ORIGIN="http://auth.stack.localhost:${APP_PORT}"
export APP_ORIGIN="http://app.stack.localhost:${APP_PORT}"
export VAULT_ORIGIN="http://vault.stack.localhost:${APP_PORT}"
export AUTH_RP_ID=auth.stack.localhost VAULT_RP_ID=vault.stack.localhost
export SESSION_SECRET=synthetic-local-blog-session-secret-32-bytes
export DATABASE_URL="postgresql://blog_example:${POSTGRES_PASSWORD}@127.0.0.1:${POSTGRES_PORT}/blog_example"

podman compose --env-file /dev/null -p "$COMPOSE_PROJECT_NAME" up -d --wait postgres
pnpm nx run backend-db:db-migrate
pnpm nx run web-site:blog-sync
pnpm nx build web-gateway
NODE_ENV=development HOST=127.0.0.1 PORT="$APP_PORT" node dist/apps/web/gateway/main.js
```

Visit `/en/blog/` and `/es/blog/` on `http://site.stack.localhost:<gateway-port>`. Check each post's language link and its edition's `rss.xml`, then check `/sitemap.xml` for the published URLs. The gateway supplies the database connection to Astro. A standalone Astro dev server provides the blog's unavailable state. When the trial is over, stop the gateway and remove the disposable project with `podman compose --env-file /dev/null -p "$COMPOSE_PROJECT_NAME" down --volumes`.

## Publish to production

Production PostgreSQL is private. An authorized operator applies the validated blog rows through Railway's private access.

1. Run `pnpm nx run web-site:blog-sync` against the disposable local database above. Verify the translations and record the expected row count for the posts you intend to publish.
2. Prepare and review SQL for only those rows in `public.blog_posts`. Match existing posts by `(locale, slug)` and let PostgreSQL supply defaults for new rows.
3. Open `psql` inside the production Postgres service over `railway ssh`. Begin a transaction, apply the reviewed SQL, and count the rows for the intended locale and slug pairs. Commit only if the count matches the expected number. Roll back on any error or mismatch. [Railway SSH documentation](https://docs.railway.com/cli/ssh)

When extracting row SQL from a newer plain-text `pg_dump`, remove `\restrict` and `\unrestrict` if the older `psql` client lacks them, and remove settings such as `SET transaction_timeout` for older servers that lack them. [PostgreSQL dump compatibility](https://www.postgresql.org/docs/17/app-pgdump.html) [psql meta-commands](https://www.postgresql.org/docs/current/app-psql.html)
