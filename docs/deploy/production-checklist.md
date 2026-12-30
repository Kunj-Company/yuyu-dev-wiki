# Production readiness checklist

A consolidated go-live checklist for a self-hosted Yuyu instance. It merges `docs/PRODUCTION_RELEASE.md`, `docs/SECURITY.md`, the changelog's upgrade notes and what `scripts/check-production-env.mjs` enforces. The repository's rule is that a release is not done until every item is complete and recorded in the deployment change. Tick them off in your change record, not on this page.

::: warning What the preflight does and does not prove
`npm run production:check` validates the environment only. It cannot see the database, the proxy, the bucket or your backups. Everything under [Infrastructure](#infrastructure) and [Verify after deploy](#verify-after-deploy) is on you. This checklist is also not a substitute for an external security review. `docs/SECURITY.md` says so itself.
:::

Item sources are noted so you can check them. The PR-review checklist in [Security checklist](/reference/security-checklist) is a different document, for code reviewers.

## Infrastructure

- [ ] PostgreSQL with TLS and a verifiable server certificate (or its CA bundle at hand), encryption at rest, daily backups, point-in-time recovery and a documented restore drill
- [ ] Redis on `rediss://`. The app fails closed for security-sensitive traffic when Redis is down
- [ ] A private S3-compatible bucket. Workload or IAM role preferred. Endpoint (if custom) is HTTPS. The credential may put, get, delete and list objects (retention deletes unused uploads)
- [ ] A transactional email provider with a verified sending domain, SPF, DKIM, DMARC, bounce handling and alerting. Its sending limit is known, so the sending rate can be set to match
- [ ] TLS termination and a WAF or CDN in front of the app. The container port is private
- [ ] The edge is the only way to reach the app and any inner proxy, reports the client address as [Reverse proxy and TLS](/deploy/reverse-proxy#client-address) describes, sets `Host`, `X-Forwarded-Host` and `X-Forwarded-Proto` itself, and refuses `TRACE`
- [ ] Behind Cloudflare: origin locked to Cloudflare (Tunnel, a firewall limited to Cloudflare's ranges, or Authenticated Origin Pulls), "Pseudo IPv4" off, and Email Address Obfuscation off for the hostname
- [ ] A caching CDN in front if you expect launch spikes from one large network (anonymous page renders are limited to 240 a minute per address)
- [ ] The proxy does not buffer `/api/ticket/:token/events` and allows idle reads of at least 30 s. Request-body limit is at least 6 MB
- [ ] Outbound access from every app process: PostgreSQL, Redis, storage, SMTP (typically 465 or 587), alert webhook (HTTPS 443), organisation webhook receivers (443 and 8443), and Google endpoints if Google sign-in is used
- [ ] Centralised, PII-scrubbed logs, error reporting, uptime checks and alerts for database, Redis, outbox, mail and backup failures
- [ ] A dedicated private bucket for backups (separate from the asset bucket), with encryption at rest and a narrowly scoped credential. An age key pair for client-side backup encryption (`BACKUP_AGE_RECIPIENT`): without it `db:backup` warns, refuses S3 uploads unless `--allow-unencrypted` is given, and every archive holds working ticket, pass and other stored links, with the private key off the backup host
- [ ] The operations host has PostgreSQL client tools compatible with the server (16 or newer when `DATABASE_URL` has no `sslcert`) and Node.js 22.12 or later

## Environment and secrets

Checked by `scripts/check-production-env.mjs` and, at startup, by `lib/env.ts`. Run `node --env-file=/secure/path/yuyu.env scripts/check-production-env.mjs` and require `Production environment preflight passed.`

- [ ] All twelve required variables are set: `DATABASE_URL`, `AUTH_SECRET`, `AUTH_URL`, `NEXT_PUBLIC_BASE_URL`, `REDIS_URL`, `CRON_SECRET`, `HEALTHCHECK_SECRET`, `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`, `MFA_ENCRYPTION_KEY`, `TRUSTED_PROXY_IP_HEADER`, `S3_BUCKET`, `S3_REGION`
- [ ] `AUTH_SECRET`, `CRON_SECRET` and `HEALTHCHECK_SECRET` are each at least 32 characters
- [ ] Every one of the five secrets was generated independently (`openssl rand -base64 32`): not a value from the repository's templates or workflows, no placeholder wording, not predictable, and not equal to another secret, `S3_SECRET_ACCESS_KEY`, `SMTP_PASSWORD`, `AUTH_GOOGLE_SECRET` or the password in `DATABASE_URL` or `REDIS_URL`
- [ ] `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` is valid base64 of 16, 24 or 32 bytes, the same on every replica, and differs from the build-only `NEXT_BUILD_ACTION_SALT` the image was built with (the server refuses to start when they are equal)
- [ ] `MFA_ENCRYPTION_KEY` is valid base64 of exactly 32 bytes, differs from the Server Actions key, is identical on every replica and job, and is stable across releases
- [ ] `AUTH_URL` and `NEXT_PUBLIC_BASE_URL` are the same HTTPS origin
- [ ] `DATABASE_URL` has `sslmode=require&sslaccept=strict`, plus `sslcert=<absolute path>` for a private CA with the file mounted. No `verify-ca` or `verify-full`, and no TLS parameter or `host` given twice
- [ ] `DATABASE_URL` sets `connection_limit` and `pool_timeout`, and replicas × `connection_limit` plus the migration job stays below `max_connections`
- [ ] `DATABASE_TLS_ALLOW_UNVERIFIED` is unset, or its use is a recorded decision for a provider whose certificate cannot be verified
- [ ] `REDIS_URL` starts with `rediss://`
- [ ] `S3_ENDPOINT`, if set, is `https://`. `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` are both set or both absent
- [ ] `TRUSTED_PROXY_IP_HEADER` is one of `cf-connecting-ip`, `x-forwarded-for`, `x-real-ip`, and with `x-forwarded-for`, `TRUSTED_PROXY_HOPS` (1 to 10) equals the number of trusted proxies that append to it
- [ ] If an environment SMTP fallback exists, it has `SMTP_USER` and `SMTP_PASSWORD`, or `SMTP_ALLOW_UNAUTHENTICATED=1` is set deliberately for a private relay
- [ ] `CI`, `ALLOW_INSECURE_PRODUCTION_TESTS`, `ALLOW_INSECURE_PRODUCTION_TESTS_LOCALLY`, `WEBHOOKS_ALLOW_PRIVATE_TARGETS`, `ALLOW_PLAINTEXT_LOCAL_SERVICES` and `NEXT_BUILD_ACTION_SALT` are not set at runtime
- [ ] `OPS_WEBHOOK_ALLOW_PRIVATE_TARGETS` is set only if the alerts webhook is on your own network
- [ ] `SECURITY_CONTACT` is set (an `https://` URL or `mailto:` address) if reports about your deployment should reach you rather than Yuyu's maintainers; `/.well-known/security.txt` publishes it
- [ ] Secrets come from a secrets manager or an owner-only file. They are not in logs, shell traces or deployment records
- [ ] `SUPER_ADMIN_EMAIL` is set (recommended in `docs/CONFIGURATION.md`)
- [ ] `ALLOWED_ACTION_ORIGINS` is empty unless a trusted CDN or proxy uses a different host. If set, it is set both for the image build and at runtime. `ALLOWED_EMBED_ORIGINS` lists only exact HTTPS origins you want to permit
- [ ] If the mobile apps ship: `GOOGLE_MOBILE_CLIENT_IDS` (required for Google sign-in in the apps, entries ending in `.apps.googleusercontent.com`), `ANDROID_APP_SHA256_CERT_FINGERPRINTS` and `APPLE_APP_IDS` are set, and `/.well-known/assetlinks.json` and `/.well-known/apple-app-site-association` respond correctly
- [ ] If Google sign-in is enabled: `https://<your host>/api/auth/callback/google` is registered with Google
- [ ] `UV_THREADPOOL_SIZE` is 16 (set by the image and the chart; set it yourself on other runtimes)
- [ ] If you run a modified Yuyu: `SOURCE_CODE_URL` is the `https://` address where your version's source is published (AGPL-3.0-only, section 13). Unset, the **Source code** link points at the official repository

## Build and images

- [ ] The commit's Quality gate run is green ([CI/CD](/deploy/ci-cd))
- [ ] Both images (`runner` and `migrator`) were built from the same commit with the same immutable tag, or are pinned by digest. Nothing deploys `latest`
- [ ] The application image was built with the stable `NEXT_BUILD_ACTION_SALT` as the BuildKit secret `next_build_action_salt` (never the runtime Server Actions key), `NEXT_PUBLIC_BASE_URL` set to the production origin, and `YUYU_BUILD_SHA` set to the commit
- [ ] Image repositories are private. Images built before the build-only salt existed contain the old runtime key
- [ ] On Docker, the application runs with the hardening flags (`--read-only`, the two `--tmpfs` mounts, `--cap-drop ALL`, `no-new-privileges`, `--memory` and `--pids-limit`; see [Docker on a single host](/deploy/docker#_5-start-the-application))
- [ ] If publishing from Docker Hub: `DOCKERHUB_USERNAME`, `DOCKERHUB_NAMESPACE`, `NEXT_PUBLIC_BASE_URL`, `DOCKERHUB_TOKEN` and `NEXT_BUILD_ACTION_SALT` are set as repository Actions variables and secrets. Otherwise build from source
- [ ] On Helm: chart 0.3.1 values reviewed (Ingress `tls` or `tlsTerminatedUpstream`, `database.caSecret`, migration Job secret keys, `imagePullSecrets` if pull secrets were on the namespace's `default` ServiceAccount, and the NetworkPolicy peers `networkPolicy.ingress.from` and `networkPolicy.egress.backingServices.to`, see [Kubernetes with Helm](/deploy/kubernetes#network-policy))
- [ ] `/api/internal/` and `/api/health/db` are not routed through the public ingress or reverse proxy

## Database and migrations

- [ ] Pending migrations are reviewed. Release notes and the changelog are read for lock and overlap warnings ([Operations](/deploy/operations#upgrades-and-rollback))
- [ ] A backup exists, was verified, and was copied off the host. The running image tag and the backup file name are recorded
- [ ] Long transactions are ended before migrating (the `pg_stat_activity` query in [Operations](/deploy/operations#locks))
- [ ] Migrations that lock `RSVP` or `Event` run outside doors-open hours. For the analytics migrations that means `20270113000000_rsvp_status_changes` (its triggers hold SHARE ROW EXCLUSIVE on `RSVP`, `Event` and `EventInstance` until commit), `20270113000300_org_analytics_indexes` and `20270113000400_org_analytics_people_index` (index builds that block `RSVP` writes)
- [ ] On a large instance, the four organisation analytics indexes (`Event_organisationId_startDateTime_idx`, `RSVP_eventInstanceId_createdAt_idx`, `EventFeedbackResponse_formId_submittedAt_idx`, `RSVP_attendeeKey_eventId_idx`) were pre-built with `CREATE INDEX CONCURRENTLY` and the same names, so their migrations are no-ops ([Operations](/deploy/operations#migrations-in-order))
- [ ] The migrator ran once, with a lock timeout on its own `DATABASE_URL` when the release notes call for it
- [ ] `node scripts/verify-production-schema.mjs` (or `npm run db:verify`) passes, with no unhashed invite-link warning left after the rollout. It now also requires `RsvpStatusChange` with its CHECKs and three triggers, and the broadcast delivery count columns with their validated CHECK
- [ ] `node scripts/check-instance-secrets.mjs` passes with the production environment, and prints no super-admin warning
- [ ] `npm run storage:migrate` was run if legacy database-backed assets remain
- [ ] The app runs with a least-privileged database role. Migrations use a migration role
- [ ] With a separate runtime role that gets no default privileges on new tables, it was granted `SELECT, INSERT, DELETE ON "RsvpStatusChange"`, and the logs show no `rsvp_status_history: change not recorded` warning after a registration

## Staging rehearsal

For a first release, or any release the notes flag as risky ([Staging environment](/deploy/staging)):

- [ ] `npm ci`, `npm run production:check`, `npm run db:deploy`, `npm run db:verify`, `npm run storage:migrate`, `npm run lint`, `npx tsc --noEmit`, `npm run test:coverage` and `npm run build` ran against staging
- [ ] Auth, organisation permissions, RSVP capacity, duplicate RSVP, upload rejection, email delivery and offline check-in sync were exercised
- [ ] A draft event was published from the Overview checklist, and its public page, RSVP and short link work at once
- [ ] An open ticket tears on check-in through the production-shaped proxy, without waiting for the 15 s status check

## Deploy

- [ ] Quiet window chosen. Exports, PDF reports and large sends avoided
- [ ] If the release notes forbid old and new running together, the old container was stopped first (Docker) or the strategy is `Recreate` (Helm)
- [ ] The app was replaced with the new immutable image. On Helm the migration hook ran green
- [ ] A rollback owner is named, and the rollback path (image only, or restore) is decided ([Operations](/deploy/operations#rollback-paths))
- [ ] Organisers and users were told about visible changes, such as a one-time sign-out ([Operations](/deploy/operations#tell-organisers-and-users))

## Verify after deploy

- [ ] `GET /api/health` returns 200 locally and through the public HTTPS origin
- [ ] `GET /api/health/db` with `Authorization: Bearer $HEALTHCHECK_SECRET` returns 200 and the expected `X-Yuyu-Build`. The readiness probe or monitor uses it
- [ ] The forged-header check passes from outside: forged `X-Forwarded-For` values still end in 429, and a second network is not throttled ([Reverse proxy and TLS](/deploy/reverse-proxy#verify))
- [ ] The `outbox-scheduler` row in `OperationalHeartbeat` advances about every 60 s
- [ ] An independent scheduler calls `POST /api/internal/outbox` every minute with `Authorization: Bearer $CRON_SECRET` and a timeout of at least 60 s
- [ ] No new permanently failed email: `OutboxMessage` has no fresh `FAILED` rows with `PermanentOutboxError`
- [ ] **Send test email** in Super admin, Settings succeeds. **Send test message** succeeds if an alert webhook is configured
- [ ] An *Instance started* note arrived at the alert webhook, with no relaxed-transport or super-admin warning
- [ ] Redis health and the error rate are normal
- [ ] Smoke tests pass: `/help`, one published event page, one old ticket, one short link, a check-in, and a machine API v1 call
- [ ] One-off steps from the release notes are done (for the December release: `clear-invalid-upload-urls.mjs`, then the invite-hash `UPDATE` after a rolling deploy)
- [ ] The release, backup point, migration version and rollback owner are recorded

## First-time admin setup

- [ ] The super-admin account has enrolled authenticator MFA. Super-admin access requires a fresh TOTP step-up and is blocked until MFA is enrolled, and the server warns at each start until then
- [ ] SMTP is saved in Super admin, Settings, the sending rate matches the provider (20 for Gmail and Google Workspace), and an environment SMTP fallback is kept in the secrets store for disaster recovery
- [ ] Optional: Google sign-in saved in the panel. Optional: alerts webhook saved and tested
- [ ] Page visit and registration form counting (Super admin → Settings → **Count page visits and registration form use**, one switch, on by default) is on or off as you intend. It covers event pages, event group pages and the event and event group registration forms, sets no cookie, stores only daily totals and never an answer, and the built-in privacy policy describes it (a saved custom policy is unchanged, so describe it there yourself); turn it off if your privacy policy or the law where you operate needs that ([Analytics](/features/analytics))
- [ ] High-risk organisers are required to enable authenticator MFA at `/account/security`. Google-based users are covered by your organisation's Google MFA policy

## Operating controls

- [ ] Privacy, cookie, acceptable-use, retention and incident-response policies are published. The built-in privacy and terms pages were reviewed by someone who knows the applicable law
- [ ] Organiser data-export approvals, account export and delete handling, retention periods and a subprocessor register are defined
- [ ] A security-contact address is published, and breach notification responsibilities are documented for each region you serve
- [ ] Restore drills, access reviews, dependency scans, load tests and security tests are scheduled. Point-in-time recovery is tested every quarter with the recovery time and data-loss window recorded
- [ ] Alerts exist for failed backups, failed migrations, a stale outbox heartbeat, queue growth, outbox messages in `FAILED`, unavailable Redis, elevated 5xx rates and database saturation
- [ ] Rotation of `AUTH_SECRET` (signs everyone out), `CRON_SECRET`, OAuth, SMTP and database credentials through the secrets manager has been rehearsed ([Operations](/deploy/operations#secret-rotation))
- [ ] An independent security review is booked before processing sensitive or regulated data

## Hostname change

Only when replacing an existing hostname, do all of these in one deployment:

- [ ] `AUTH_URL` and `NEXT_PUBLIC_BASE_URL` updated, and the application rebuilt (with `ALLOWED_ACTION_ORIGINS` too, if used)
- [ ] Google OAuth callback and origin updated
- [ ] DNS, TLS, CDN or WAF, scheduler and monitoring targets updated
- [ ] An HTTPS redirect from the old host stays in place so shared event, ticket, certificate and invitation links keep working. Users may need to sign in again, because cookies are host-specific

## Known boundaries to accept or mitigate

These come from `docs/SECURITY.md`. Decide on each:

- [ ] Guest registration does not verify the address. Anyone can register an address they do not own; the ticket goes only to that address, and the confirmation emails it causes are limited per mailbox, per client address and per event
- [ ] Certificates go to whoever holds the guest's ticket token (personal feedback link) or controls the registered inbox
- [ ] Google OAuth accounts do not use the app's sign-in TOTP challenge. They must still enrol application TOTP before entering the super-admin panel
- [ ] Automated test coverage is broad but low in percentage. Do not make a high-assurance claim without more authorisation and mutation-path tests
- [ ] A wrong `TRUSTED_PROXY_IP_HEADER` or `TRUSTED_PROXY_HOPS` throttles all users together, or (with too many hops, or a reachable origin) lets a client choose its rate-limit identity. The application cannot detect that

## Further reading

- [Overview](/deploy/overview), [Docker on a single host](/deploy/docker), [Kubernetes with Helm](/deploy/kubernetes), [Operations runbook](/deploy/operations)
- [Configuration](/reference/configuration), [Security checklist](/reference/security-checklist), [Deployment](/reference/deployment)
- [docs/PRODUCTION_RELEASE.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/PRODUCTION_RELEASE.md), [docs/SECURITY.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/SECURITY.md)
