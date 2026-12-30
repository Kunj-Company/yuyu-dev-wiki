# Scripts

Every npm script in `package.json` and every file in `scripts/`, with when to use each. Run npm scripts from the repo root, with Node.js 22.12 or later (`engines.node` in `package.json`).

## npm scripts: development

| Script | Runs | Use it when |
| --- | --- | --- |
| `dev` | `prisma generate && next dev -H 127.0.0.1` | Daily development at `http://localhost:3000`, on the loopback interface only. For LAN testing run `npm run dev -- -H 0.0.0.0` |
| `build` | `prisma generate && next build` | Before a PR, and before `test:e2e:production`. Produces standalone output |
| `start` | `next start` | Rarely. Production images run `.next/standalone/server.js` instead |
| `lint` | `eslint` | Every change. The config is `eslint.config.mjs` (`eslint-config-next` core-web-vitals and typescript) |
| `postinstall` | `prisma generate` | Runs automatically after `npm install` / `npm ci` |
| `brand:generate` | `node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/generate-brand-assets.ts` | After changing a brand SVG master in `public/brand/`. Needs Node 22.18 or newer. Commit the outputs |

The type check has no npm script: run `npx next typegen && npx tsc --noEmit`, as CI does.

## npm scripts: tests

| Script | Runs | Use it when |
| --- | --- | --- |
| `test` | `npm run test:unit` | Alias |
| `test:unit` | `vitest run` | Every change |
| `test:unit:watch` | `vitest` | While writing unit tests |
| `test:integration` | `vitest run --config vitest.integration.config.mts` | Domain, mutation and query changes. Requires `TEST_DATABASE_URL` pointing at a **disposable**, migrated database. Files run one at a time |
| `test:coverage` | `vitest run --config vitest.coverage.config.mts --coverage` | Before a PR, and in the Quality gate |
| `test:e2e` | `playwright test` | Routing, auth and public-flow changes. Starts `npm run dev` on `127.0.0.1:3000` (or `PLAYWRIGHT_PORT`) unless one is already running |
| `test:e2e:production` | `node scripts/prepare-standalone.mjs && PLAYWRIGHT_PRODUCTION_SERVER=1 playwright test` | Security, headers, auth, tickets and public flows. Run `npm run build` first. Serves `node .next/standalone/server.js` |
| `help:screenshots` | `playwright test -c tests/help-screenshots/playwright.config.ts` | Recapturing help-centre screenshots. Requires `HELP_SCREENS_DATABASE_URL` set to a disposable, migrated database: the seed deletes and recreates its demo data. CI never runs it |

Playwright specs seed their own fixtures through Prisma, so `DATABASE_URL` must point at a migrated database.

## npm scripts: database

| Script | Runs | Use it when |
| --- | --- | --- |
| `db:migrate` | `prisma migrate dev` | Creating or applying a development migration. Review the generated SQL before committing |
| `db:deploy` | `prisma migrate deploy` | Applying committed migrations: production release jobs, CI, and preparing a test database |
| `db:status` | `prisma migrate status` | Checking for pending or failed migrations |
| `db:verify` | `node scripts/verify-production-schema.mjs` | After migrating, to check the production schema contract (columns, constraints, indexes, triggers) |
| `db:push` | `prisma db push` | Throwaway prototyping only. **Never** for deployable changes, because it bypasses migration history |
| `db:studio` | `prisma studio` | Browsing or hand-editing local data |
| `db:backup` | `node --env-file-if-exists=.env scripts/db-backup.mjs` | Operator backups. `DATABASE_URL` must use `sslmode=require`, `verify-ca` or `verify-full`, with each TLS parameter once. `sslaccept=strict` is passed on to the PostgreSQL tools as `verify-full`. Without `BACKUP_AGE_RECIPIENT` it warns, and refuses an S3 upload unless `--allow-unencrypted` (or `BACKUP_ALLOW_UNENCRYPTED=1`) is given |
| `db:restore` | `node scripts/db-restore.mjs` | **Destructive** restore into a production database. Refuses development, test and localhost targets |

## npm scripts: operations

| Script | Runs | Use it when |
| --- | --- | --- |
| `production:check` | `node scripts/check-production-env.mjs` | Before deploying, with the production environment exported. Doesn't load `.env`. Applies the same refusals as the server's startup check and lists every problem in one run |
| `storage:migrate` | `node scripts/migrate-assets-to-s3.mjs` | Moving legacy database-blob assets into S3 during a release |

## Files in `scripts/`

| File | What it does | Invoked by |
| --- | --- | --- |
| `check-production-env.mjs` | Preflight for production config. Requires `DATABASE_URL`, `AUTH_SECRET`, `AUTH_URL`, `NEXT_PUBLIC_BASE_URL`, `REDIS_URL`, `CRON_SECRET`, `HEALTHCHECK_SECRET`, `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`, `MFA_ENCRYPTION_KEY`, `TRUSTED_PROXY_IP_HEADER`, `S3_BUCKET`, `S3_REGION`. Refuses the CI test mode (`CI=true` with `ALLOW_INSECURE_PRODUCTION_TESTS=1`) unless run with `--allow-insecure-test-mode`, and refuses it outright outside a GitHub Actions runner unless `ALLOW_INSECURE_PRODUCTION_TESTS_LOCALLY=1` is set. Checks secret lengths (32+ characters), AES key shapes, the [secret rules](/reference/configuration#secret-rules) (published, placeholder, predictable or reused values), SMTP credentials unless `SMTP_ALLOW_UNAUTHENTICATED=1`, paired S3 keys, the `GOOGLE_MOBILE_CLIENT_IDS` format, the proxy header value, `TRUSTED_PROXY_HOPS` (1 to 10, warning when `x-forwarded-for` has none), the same HTTPS origin for `AUTH_URL` and `NEXT_PUBLIC_BASE_URL`, [database TLS](/reference/configuration#database-tls), `rediss://` and an HTTPS S3 endpoint (with the `ALLOW_PLAINTEXT_LOCAL_SERVICES` exception for local hosts). Refuses `WEBHOOKS_ALLOW_PRIVATE_TARGETS`. Doesn't require SMTP or Google settings, which can live in the database, but notes when there is no SMTP fallback or no mobile Google client list | `npm run production:check` (the Quality gate adds `-- --allow-insecure-test-mode`) |
| `production-secret-rules.mjs` | The secret rules shared by the preflight and the server startup check (`lib/env.ts`): `PUBLISHED_SECRET_VALUES`, placeholder wording, predictable sequences, and one value used for two secrets or for a service password | Imported |
| `database-tls-rules.mjs` | What production accepts in `DATABASE_URL` (`databaseTlsStatus`: Prisma's `sslmode=require&sslaccept=strict`, refusal of `verify-ca`/`verify-full` and repeated parameters, loopback and Unix-socket exemptions, `DATABASE_TLS_ALLOW_UNVERIFIED`), and the matching libpq environment for the backup tools (`libpqTlsEnvironment`) | Imported by the preflight, `lib/env.ts` and the backup library |
| `transport-relaxations.mjs` | The two ways a production server may skip transport checks: the CI test mode (accepted only on a GitHub Actions runner or with `ALLOW_INSECURE_PRODUCTION_TESTS_LOCALLY=1`) and `ALLOW_PLAINTEXT_LOCAL_SERVICES=1` (loopback or single-label hosts only), and the warning printed while either is on | Imported by the preflight, `lib/env.ts`, `lib/email/transporter.ts`, `proxy.ts`, `lib/rateLimit.ts` and `lib/webhooks/urlSafety.ts` |
| `check-instance-secrets.mjs` | Confirms that `MFA_ENCRYPTION_KEY` can decrypt the secrets already stored in the database (panel SMTP password, Google client secret, alert webhook URL and the other instance settings, in both the `v1.` and the purpose-bound `v2.` forms, and enrolled TOTP seeds in both the `v1.` and `v2.` formats). Warns, without failing, when no account exists for `SUPER_ADMIN_EMAIL` or it has no authenticator. Never prints values or user identifiers. Exits non-zero on a decryption failure | `node --env-file=/secure/path/yuyu.env scripts/check-instance-secrets.mjs`, the `migrator` image, or the Helm migration job with `migration.checkInstanceSecrets=true` |
| `verify-production-schema.mjs` | Queries `information_schema` and the catalogues to verify required tables, columns, constraints, indexes and triggers. Warns while organisation invite links are stored unhashed after the December release. Since the analytics release it also requires the `RsvpStatusChange` table with its CHECKs `RsvpStatusChange_one_target`, `_changed` and `_known_reason`, the enabled triggers `rsvp_status_history` (on `RSVP`), `rsvp_status_history_cleanup_event` (on `Event`) and `rsvp_status_history_cleanup_instance` (on `EventInstance`), and `EventBroadcast.deliveredCount`, `failedCount` and `skippedCount` with a validated `EventBroadcast_delivery_counts_shape` | `npm run db:verify`, CI, `db:restore` |
| `clear-invalid-upload-urls.mjs` | One-off after the December release. Lists stored image URLs (profile photos, organisation, page and sponsor logos, event and group covers, speaker and crew photos) that are not a plain `/api/uploads/<key>` path, printing row IDs only. `--apply` clears them, refuses to run without `NEXT_PUBLIC_BASE_URL`, and stops when more than 10% of a column (and more than 5 values) would be cleared unless `--force` is given | `node scripts/clear-invalid-upload-urls.mjs [--apply [--force]]`, from the `migrator` image with the app's environment |
| `check-migration-order.mjs` | Fails when a migration on this branch sorts before one on the base branch, or an existing migration was renamed or removed, or a name does not match `<14 digits>_<snake_case>` | `ci.yml` on pull requests: `node scripts/check-migration-order.mjs origin/<base>` |
| `db-backup-lib.mjs` | Shared backup and restore library: option parsing, TLS-only `DATABASE_URL` check with the libpq translation, free-space headroom, `pg_dump`/`pg_restore` through a temporary owner-only password file, optional age encryption, SHA-256 metadata sidecar, optional S3 upload and download with environment credentials, interrupt clean-up. Keeps the newest seven archive pairs in the git-ignored `backups/` | Imported by the two scripts below |
| `db-backup.mjs` | Creates a compressed custom-format archive (umask `077`). With `BACKUP_AGE_RECIPIENT` it encrypts it with age. Without it the archive is written with a boxed warning on stderr. Add `--s3-bucket`, `--s3-region`, `--s3-endpoint` (optionally `--s3-prefix`, `--s3-server-side-encryption` (default `AES256`; `aws:kms` or `none`), `--s3-kms-key-id`, `--s3-force-path-style`) to copy it to a dedicated private bucket (an unencrypted archive is kept locally but not uploaded unless `--allow-unencrypted` or `BACKUP_ALLOW_UNENCRYPTED=1`), with the credential in `BACKUP_S3_ACCESS_KEY_ID` and `BACKUP_S3_SECRET_ACCESS_KEY` or the SDK default chain. The old `--s3-access-key-id` and `--s3-secret-access-key` arguments work with a warning | `npm run db:backup` |
| `db-restore.mjs` | Restores from exactly one of `--file` or `--s3-key`. Requires `--production` and `--confirm-database <name>`. Add `--via-local-tunnel` when reaching production through a local proxy or SSH tunnel. Decrypts an `.age` archive with `BACKUP_AGE_IDENTITY_FILE`. Takes a pre-restore safety backup, then runs `db:status` and `db:verify`. Prints only its own refusals, otherwise `Restore failed.` | `npm run db:restore -- ...` |
| `staging/postgres-app-role.sql` | Creates the staging application role `yuyu_app` (or resets its password) and grants it read and write on every table and sequence, including those later migrations add; no schema rights | The one-shot `postgres-roles` service in `compose.staging.yml`, after every migration ([Staging](/deploy/staging)) |
| `migrate-assets-to-s3.mjs` | Moves `Asset` rows with `provider: "database"` and `fileData` into S3 in batches of 25, then sets `provider: "s3"` and clears `fileData`. Requires `S3_BUCKET` and `S3_REGION` | `npm run storage:migrate` |
| `prepare-standalone.mjs` | Copies `public/` and `.next/static` into `.next/standalone/` so the standalone server can serve them | `npm run test:e2e:production` |
| `generate-brand-assets.ts` | Rasterises the dot-sign SVG masters in `public/brand/` into the PNG and ICO files for browsers, PWAs, social cards and email | `npm run brand:generate` |

Prerequisites for `db:backup` and `db:restore`: Node.js 22.12 or later, PostgreSQL `psql`, `pg_dump` and `pg_restore` clients compatible with the server (16 or newer when `DATABASE_URL` uses `sslaccept=strict` without `sslcert`, because they then use the system trust store), and `age` for encrypted archives. Full procedures are in [Operations](/deploy/operations#backups-and-restore) and `docs/production-operations.md`.

## Other runnable files

| File | Purpose |
| --- | --- |
| `local.sh` | macOS helper: `./local.sh` with `start`, `stop`, `restart` or `status`. Starts Homebrew PostgreSQL, runs `npm ci` if `node_modules` is missing, `npx prisma generate`, `npx prisma migrate deploy`, then `npm run dev`. `stop` ends `next dev` processes found with `pgrep`, then whatever still listens on port 3000, then stops the Homebrew PostgreSQL service. Prefer the Docker and `db:migrate` path in [Local setup](/start/local-setup) |
| `tests/perf/seed-large-event.mts` | Fills an empty database whose name contains `load` or `perf` with a large hackathon and 20 smaller events: `PERF_DATABASE_URL=... node tests/perf/seed-large-event.mts`. See `docs/PERFORMANCE.md` |
| `tests/perf/org-analytics.perf.ts` | Read-only timing of every organisation analytics tab, for both bases and the heaviest filters, on the seeded data (median of five warm runs): `PERF_DATABASE_URL=… npx vitest run --config tests/perf/vitest.perf.config.mts tests/perf/org-analytics.perf.ts`. See "Organisation analytics" in `docs/PERFORMANCE.md` |

## Further reading

- [docs/DEVELOPMENT.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/DEVELOPMENT.md)
- [docs/TESTING.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/TESTING.md)
- [docs/production-operations.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/production-operations.md)
- [Workflow](/start/workflow), [Testing](/reference/testing), [Deployment](/reference/deployment)
