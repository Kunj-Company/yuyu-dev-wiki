# Configuration

This page lists every environment variable in `.env.example`, in the `envSchema` of `lib/env.ts`, in the operations scripts and in the test tooling. Copy `.env.example` to `.env` for local development. Production values come from a secrets manager, never from a committed file. The authority is `docs/CONFIGURATION.md` in the Yuyu repository.

## How configuration is checked

| Check | Where | When | What it does |
| --- | --- | --- | --- |
| `envSchema` | `lib/env.ts` | Imported by server code | Zod format rules. `env` is a non-throwing `safeParse` used for display only |
| `enforceRuntimeEnvironment()` | `lib/env.ts`, called from `register()` in `instrumentation.ts` | Production server start (`NODE_ENV=production`) | Runs every check (`runtimeEnvironmentProblems()`): missing required values, bad formats, weak or reused secrets, non-HTTPS origins, database TLS that does not verify the server, a non-`rediss://` Redis, a non-HTTPS S3 endpoint, bad embed origins, or a bad `SOURCE_CODE_URL`. On any problem it logs one `Invalid production environment configuration (N problems):` message listing all of them and exits with status 1. The CI insecure test mode still throws instead of exiting |
| `npm run production:check` | `scripts/check-production-env.mjs` | Before deploying (the Quality gate runs it too) | Lists every problem in one run (`Production environment preflight failed (N problems):`). The same required list and the same secret and database TLS rules, plus SMTP credentials, the S3 key pair rule, `TRUSTED_PROXY_HOPS`, the `GOOGLE_MOBILE_CLIENT_IDS` format, refusal of `WEBHOOKS_ALLOW_PRIVATE_TARGETS`, and refusal of the CI test mode unless run with `--allow-insecure-test-mode` |
| `node scripts/check-instance-secrets.mjs` | Script, also in the `migrator` image | Before or after a release | Confirms `MFA_ENCRYPTION_KEY` can decrypt the secrets saved in Super admin → Settings and the enrolled authenticator seeds, without printing them. Warns when the `SUPER_ADMIN_EMAIL` account has no authenticator |

The secret rules (`scripts/production-secret-rules.mjs`) and the database TLS rules (`scripts/database-tls-rules.mjs`) are one implementation each, imported by both the startup check and the preflight, so the two cannot disagree. Messages name the variable and never print a value or the URL.

**Blank values count as unset.** `environmentValues()` in `lib/env.ts` and `envValue()` in `lib/instanceSettings.ts` drop empty strings, so placeholders such as `SMTP_HOST=""` do not fail validation.

"Required" below means required in production by both the startup check (`runtimeEnvironmentProblems()` in `lib/env.ts`) and `production:check`. In development, only `DATABASE_URL` and `AUTH_SECRET` are needed in practice.

At every production start the server also logs, and forwards to the alert webhook, two kinds of warning: a relaxed transport setting (`ALLOW_PLAINTEXT_LOCAL_SERVICES`, `DATABASE_TLS_ALLOW_UNVERIFIED`, or the CI test mode, which is logged as an error outside a GitHub Actions runner), and a super-admin account without an authenticator.

## Core and authentication

| Variable | Production | Default | Purpose |
| --- | --- | --- | --- |
| `DATABASE_URL` | Required | None | PostgreSQL URL. A remote database needs `sslmode=require&sslaccept=strict`, plus `sslcert=<CA file>` for a private certificate authority. See [Database TLS](#database-tls) |
| `DATABASE_TLS_ALLOW_UNVERIFIED` | Avoid | Unset | `1` accepts `sslmode=require` without `sslaccept=strict`: encrypted, but the server certificate is not checked. Only for a provider whose certificate cannot be verified. The server and `production:check` print a warning while it is set |
| `AUTH_SECRET` | Required | None (`.env.example` now leaves it blank) | Auth.js signing and encryption secret, at least 32 characters, and subject to the [secret rules](#secret-rules) |
| `AUTH_URL` | Required | Unset: Auth.js trusts the request's `Host` (`trustHost` in `lib/auth.ts`), which makes LAN and tunnel development work | Canonical Auth.js origin. Must be HTTPS and the same origin as `NEXT_PUBLIC_BASE_URL`. Never run a reachable server without it |
| `NEXT_PUBLIC_BASE_URL` | Required | None | Public origin for generated links and email images. **Build-visible**: changing it needs a rebuild. Without it, sent emails leave images out rather than linking to `localhost` |
| `SUPER_ADMIN_EMAIL` | Recommended | None | The only email allowed into `/super-admin`. Must be a valid email. An existing account cannot change its email address to this one: create the account with it, or change the account's address first and then set the variable. Enrol an authenticator on that account at once: until it has one, the startup log, `check-instance-secrets.mjs` and `/super-admin-mfa` warn |
| `AUTH_GOOGLE_ID` / `AUTH_GOOGLE_SECRET` | No (legacy fallback) | None | Google OAuth client. Super admin → Settings overrides them. A saved client ID is never paired with an environment secret |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | No | None | Older aliases, read after the `AUTH_GOOGLE_*` names (`lib/instanceSettings.ts`) |
| `NEXTAUTH_SECRET` / `NEXTAUTH_URL` | No | None | Commented out in `.env.example`. Yuyu's code and `production:check` read only `AUTH_SECRET` and `AUTH_URL` |

### Database TLS

The application connects through Prisma, which reads the TLS parameters differently from `psql` and other libpq tools (`scripts/database-tls-rules.mjs`, citing prisma-engines 6.19.3):

| In `DATABASE_URL` | What Prisma does | Production startup and preflight |
| --- | --- | --- |
| No `sslmode`, or `sslmode=prefer` | TLS if the server offers it, otherwise plaintext | Refused |
| `sslmode=require` | TLS always. The server certificate is **not** checked | Refused, unless `DATABASE_TLS_ALLOW_UNVERIFIED=1` (warned) |
| `sslmode=require&sslaccept=strict` | TLS always. Chain and host name checked against the system trust store | Accepted |
| `…&sslaccept=strict&sslcert=/path/ca.pem` | The same, trusting that CA file. Use an absolute path: Prisma resolves a relative one from `prisma/` | Accepted |
| `sslmode=verify-ca` or `verify-full` | Not implemented. Silently treated as `prefer` | Refused, with a message that names the Prisma spelling |
| `sslmode`, `sslaccept`, `sslcert`, `sslrootcert` or `host` given twice | Prisma uses the last copy | Refused: a repeated parameter could undo the one the check read |

Two cases need no verified certificate: a Unix socket (`?host=/var/run/postgresql`, no TLS at all) and a loopback host (`localhost`, `127.0.0.1`, `[::1]`), which still needs `sslmode=require`.

```dotenv
# Example only
DATABASE_URL=postgresql://USER:PASSWORD@db.example.com:5432/yuyu?sslmode=require&sslaccept=strict&sslcert=/etc/yuyu/db-ca/ca.pem
```

With the Helm chart, `database.caSecret` mounts the CA bundle at `/etc/yuyu/db-ca/ca.pem` (see [Kubernetes with Helm](/deploy/kubernetes#database-ca-and-connection-pool)). On Docker, mount the file into the container yourself.

The backup and restore scripts translate the same URL for the PostgreSQL client tools: `sslaccept=strict` becomes `PGSSLMODE=verify-full` and `sslcert` becomes `PGSSLROOTCERT`. Without `sslcert` they ask libpq for the system trust store (`PGSSLROOTCERT=system`), which needs PostgreSQL client 16 or newer. See [Operations](/deploy/operations#backups-and-restore).

### Database connection pool

Each application process keeps its own Prisma pool. Without `connection_limit` in `DATABASE_URL` it opens up to `2 × CPUs + 1` connections, and a request waits at most `pool_timeout` seconds (default 10) for one. Set both in production, for example `&connection_limit=10&pool_timeout=20` (the example in `docs/CONFIGURATION.md`). Keep `replicas × connection_limit`, plus one connection for the migration job and whatever backups and other clients use, below PostgreSQL's `max_connections`. A burst of registrations for one event serialises on that event's rows, and a pool that is too small makes requests wait for a connection rather than for the database.

## Application secrets

| Variable | Production | Default | Purpose |
| --- | --- | --- | --- |
| `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` | Required | None | Base64 AES key (16, 24 or 32 decoded bytes), the same on every replica. Runtime only: the image build does not take it and the image does not contain it. A server started from an image built by the Dockerfile refuses to start when it equals the build's `NEXT_BUILD_ACTION_SALT` (compared as decoded bytes). Rotating it needs only a restart of every replica and invalidates outstanding Server Action forms |
| `NEXT_BUILD_ACTION_SALT` | Build only | None | Stable base64 value (`openssl rand -base64 32`) given to the image build as the BuildKit secret `next_build_action_salt`; the build fails without it. It derives the Server Action ids, so keep it for the instance (an unchanged action keeps its id across releases and platforms). The image stores it, so it is not a runtime secret and must differ from `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`. Never set it in the runtime environment. A plain `npm run build` outside Docker does not need it |
| `MFA_ENCRYPTION_KEY` | Required | None | Base64, exactly 32 decoded bytes. Per-purpose subkeys encrypt authenticator seeds (`v2.` values bound to the user id), key the recovery-code hashes and the replay claim, and encrypt the panel's SMTP password, Google client secret, alert webhook URL and organisation webhook signing secrets, the bounce mailbox's IMAP password and the email provider webhook secrets. Further subkeys make the email key that opt-outs and bounce suppressions are stored under, encrypt unsubscribe tokens and sign VERP bounce addresses and the `X-Yuyu-Ref` message reference. Must be identical on every replica and job, and stable: rotating it also makes every stored opt-out and suppression stop matching and every unsubscribe link already sent stop working |
| `CRON_SECRET` | Required | None | Bearer secret for `POST /api/internal/outbox`, at least 32 characters |
| `HEALTHCHECK_SECRET` | Required | None | Bearer secret for `GET /api/health/db`, at least 32 characters |

Generate each one independently with `openssl rand -base64 32`.

### Secret rules

The startup check and `production:check` refuse any of the five secrets above that:

- is a value this public repository ships or has shipped (`.env.example`, `.env.staging.example`, the CI workflows). The list is `PUBLISHED_SECRET_VALUES`, and a unit test fails when a template gains a literal that is not on it;
- reads like a placeholder (`change me`, `placeholder`, `example`, `generate`, `replace me`, `your secret`, `not for production` and similar);
- is predictable: fewer than eight different symbols, one block repeated, or mostly a run of neighbouring characters such as `0123…` (for the two AES keys, judged on the decoded bytes);
- has the same value as another of the five, or as `S3_SECRET_ACCESS_KEY`, `SMTP_PASSWORD`, `AUTH_GOOGLE_SECRET`, or the password in `DATABASE_URL` or `REDIS_URL`.

In the CI test mode the published and predictable rules are skipped, so the Quality gate can run on its committed throwaway values. Reuse is refused in every mode.

When `MFA_ENCRYPTION_KEY` equals `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`, change the Server Actions key, not the MFA key (`CHANGELOG.md` upgrade notes). Rotating `AUTH_SECRET` signs everyone out.

::: danger MFA key mismatch does not crash
The server checks only the key's format. A replica with a different `MFA_ENCRYPTION_KEY` starts and passes health checks, but on that replica email, Google sign-in, alerts and TOTP all fail, which looks intermittent behind a load balancer. Run `node scripts/check-instance-secrets.mjs`, or set `migration.checkInstanceSecrets=true` in Helm. If the key is lost, recovery codes issued before the key-derivation change (keyed with `AUTH_SECRET`) still work, but codes issued since are keyed from `MFA_ENCRYPTION_KEY` and stop working, so those users need an operator to clear their two-step verification before they can enrol again (`docs/CONFIGURATION.md`).
:::

## Redis and request trust

| Variable | Production | Default | Purpose |
| --- | --- | --- | --- |
| `REDIS_URL` | Required (`rediss://`) | Unset in development: in-process fallback | Distributed rate limits, the shared email send budget, page visit counters (`yuyu:pa:*`, event group pages under `yuyu:pa:g:*`), registration form counters (`yuyu:fa:*`, event group forms under `yuyu:fga:*`), and pub/sub for live ticket check-in across replicas. Security-sensitive traffic fails closed when Redis is unavailable |
| `TRUSTED_PROXY_IP_HEADER` | Required | None in code (`.env.example` sets `cf-connecting-ip`). Unset: every client is `unknown` | One of `x-forwarded-for`, `x-real-ip` or `cf-connecting-ip`. See [Client address](#client-address) |
| `TRUSTED_PROXY_HOPS` | Optional | `1` | Only with `x-forwarded-for`: how many trusted proxies append to it, a whole number from 1 to 10. The server refuses other values at startup (`envSchema` in `lib/env.ts`), as does `production:check`, which also warns when `x-forwarded-for` is used without it |
| `ALLOWED_ACTION_ORIGINS` | Optional | Blank: Server Actions only from the `NEXT_PUBLIC_BASE_URL` origin | Comma-separated extra hosts (`cdn.example.com`, `*.example.com`) whose pages may invoke Server Actions, on the scheme of `NEXT_PUBLIC_BASE_URL`. **Read twice**: at build time by `next.config.ts` and at runtime by `proxy.ts`. See below |
| `ALLOWED_EMBED_ORIGINS` | Optional | Blank: cross-site embedding disabled | Comma-separated exact HTTPS origins, without paths, that may frame `/embed/...` (`proxy.ts`) |
| `TICKET_STREAMS_PER_ADDRESS` | Optional | `200` | Open live-ticket streams one client address may hold per process, a whole number up to 5,000 (`lib/ticketStreamRegistry.ts`). Raise it for a venue where many attendees share one address |
| `NEXT_DEV_ALLOWED_ORIGINS` | Development only | `127.0.0.1` is always allowed | Extra hosts allowed to request dev assets (`next.config.ts`): a LAN address, or `*.trycloudflare.com` while testing on a phone through a Cloudflare quick tunnel. That wildcard matches every quick-tunnel host, not only yours, so set it only for the session that needs it. `npm run dev` listens on `127.0.0.1` only; for another device on the LAN also start it with `npm run dev -- -H 0.0.0.0`. A production build ignores this |

### Client address

Every per-address limit is keyed on the client address that `lib/clientIp.ts` reads from the configured header:

| Header | What Yuyu uses |
| --- | --- |
| `x-forwarded-for` | The entry `TRUSTED_PROXY_HOPS` places from the **right**. With the default 1 that is the last entry, the one the proxy in front of Yuyu wrote. Entries to its left, which a client can write, are ignored |
| `x-real-ip`, `cf-connecting-ip` | Exactly one address, written by an edge that overwrites whatever the client sent |

Addresses are normalised (port, brackets and zone removed, one IPv6 spelling, IPv4-mapped IPv6 as IPv4), and an IPv6 client is keyed by its /64 (`rateLimitAddress`). A missing header shares the identity `unknown`. A chain shorter than the hop count, a list in a single-address header, or anything that is not one IP address shares the identity `invalid`. A wrong setting therefore makes limits stricter (everyone throttled together), never avoidable. Which value to use for each topology is in [Reverse proxy and TLS](/deploy/reverse-proxy#client-address).

### Server Action origins

In production `proxy.ts` answers `403` to a page `POST` whose `Origin` is neither the `NEXT_PUBLIC_BASE_URL` origin nor a host in `ALLOWED_ACTION_ORIGINS` on the same scheme. Next.js has its own check, frozen into the standalone server by `next build`. A host must therefore be listed **both at build time and at runtime**: set only at runtime, Next refuses it; set only at build time, the proxy refuses it.

The shipped `Dockerfile` passes only `NEXT_PUBLIC_BASE_URL` (and `YUYU_BUILD_SHA`) into the build. To use this setting with an image, add `ARG ALLOWED_ACTION_ORIGINS` and `ENV ALLOWED_ACTION_ORIGINS=$ALLOWED_ACTION_ORIGINS` to the `builder` stage and pass `--build-arg`, or build outside Docker with the variable exported (`docs/CONFIGURATION.md`). Each entry lets that host submit Server Actions for signed-in users, so list only hosts you control.

### Rate-limit buckets

Bucket sizes live in code (`lib/rateLimit.ts`), not in the environment. The current values:

| Area | Buckets (limit per window) |
| --- | --- |
| Request layer (`proxy.ts`), anonymous | `global` 300/min and `action` 180/min per address. `page` 240 anonymous page and share-image renders per address per minute, `pagePrefetch` 1,200/min. Public files are not counted |
| Request layer, verified session or station | `globalVerified` 600/min and `actionVerified` 360/min per user or device, `pageVerified` 1,200/min, all under a per-address `verifiedIp` ceiling of 3,000/min. A well-formed mobile access token gets its own `globalVerified` bucket keyed by its digest |
| Sign-in and accounts | `auth` 10/min per address. `signInAccountClient` 10 per 10 min per account and address (IPv6 per /48). `signInAccount` 600/hour per account across addresses (a browser with the known-device cookie, or an app sending its device token, skips only this one). `signup`, `emailVerification`, `passwordReset` 5/hour (their per-email keys use the mailbox form, `lib/mailboxKey.ts`; the per-mailbox reset and verification keys count only requests that sent a link). `signInFailureAudit` 1 per 15 min per account (one `SIGN_IN_PASSWORD_FAILED` audit row). `googleIdTokenUse` accepts each Google ID token once in mobile Google sign-in (70 min) |
| Registration | `rsvpIp` 100/min per address, `rsvpIpDaily` 1,000 guest sign-ups per address per day, `rsvpEmail` 10/min per mailbox (`lib/mailboxKey.ts`), `rsvpEmailHourly` 60/hour and `rsvpEmailDaily` 120/day per mailbox (guest sign-up emails actually queued to a typed address), `groupBookingPlacesIp` 600 registrations/min per address, `passManageLinkEmail` 5/hour, `passManageLinkIp` 100/hour, `registrationNotice` 1 per 15 min, `rsvp` 10/min (organiser updates and cancelling by ticket link) |
| Check-in | `checkinUser` and `checkinStation` 300/min per operator or unlocked device, `checkinSync` 300/min, `checkin` 180/min, `checkinStationPin` 5/min per address, `checkinStationPinFailures` 50 wrong PINs/hour per event, `checkinStationPinIpFailures` 10/hour per address and event, `checkinStationUnlockIp` 30/min (counted first for every unlock attempt). A device that unlocked the event with the current PIN before, and a signed-in account with the event's check-in access, are not counted towards or refused by the event ceiling or the address limits; each gets its own `checkinStationPin` (5/min) and `checkinStationPinIpFailures` (10/hour) allowance keyed by device or account and PIN version |
| Tickets and images | `ticketStatus` 120/min and `ticketEvents` 60/min per address, `ticketDownload` and `certificateDownload` 120/min, `ogImage` 60/min (cache hits are free), `certificateMail` 3 per mailbox and event per day |
| Organiser tools | `create` 20/hour, `upload` 60/hour, `invite` 30/hour, `broadcast` 10/hour, `broadcastTest` 20/hour, `broadcastDraft` 60/min, `report` 10/hour, `dataExport` 5/hour, `orgAnalyticsExport` 20/hour per user, `orgAnalyticsView` 120/min per user (organisation analytics page loads; past it the page shows a notice instead of running its queries), `analyticsLive` 60/min per user (the Analytics tab's **Live now** polling), `webhookManage` 30/min, `webhookTest` 20/hour, `attendanceCheckSend` 10/hour, `attendanceCheckSettings` 30/min, `attendanceCheckLink` 60 per 10 min, `attendanceCheckReply` 10/min |
| Email preferences and privacy | `emailUnsubscribe` 120/min per address (one-click unsubscribe) and `emailPreferences` 30/min per address and per link or account, both counted in memory while Redis is down so an unsubscribe is never lost. `guestDataRequestIp` 20/hour and `guestDataRequestEmail` 5/hour per mailbox (`/my-data`), `guestDataAction` 30/min per link and `guestDataActionIp` 120/min per address. Account deletion, Keep my account and email change use `auth` |
| Email templates | `emailTemplateManage` 30/min (saves and resets), `emailTemplatePreview` 120/min, `emailTemplateTest` 10/hour |
| Programme, speakers and audience | `calendarFeed` 600/min per address (calendar feeds, counted in the proxy), `calendarFeedManage` 20/hour per user (personal feed link), `agenda` 120/min per person or ticket, `agendaIp` 3,000/min per address (ticket holders' stars), `nowScreen` 240/min per address (counted in memory while Redis is down), `followRequestIp` 30/hour per address, `followRequestEmail` 5/hour per mailbox, `followConfirm` 30/min per address, `follow` 60/hour per user, `followerAnnouncement` 10/hour per user, `proposalSubmit` 20/hour, `proposalManage` 30/min per link or account, `speakerPortalUpload` 120/hour per link or person, `speakerPortalUploadIp` 1,200/hour per address, `slidesDownload` 30/min per address |
| Door and badges | `badgeDesign` 30/min and `badgePrintRun` 10/min per user, `badgePrintBatch` 120/min per user; standalone walk-ins use `checkinUser` (desk) and, for the door registration QR, `rsvpIp` per address a minute, `doorRegistrationIpHourly` 600/hour and `doorRegistrationIpDaily` 3,000/day per address (every attempt), `doorRegistrationKeyHourly` 1,200/hour and `doorRegistrationKeyDaily` 6,000/day per door link (registrations made, from every address together), plus the mailbox limits when an email is typed; door registrations do not count against `rsvpIpDaily` |
| Volunteer shifts and sponsors | `crewShiftEmail` 20/hour per organiser and address, `crewShiftScheduleEvent` 3/hour per event; `sponsorLead` 30/min per person or ticket, `sponsorLeadIp` 1,500/min per address, `sponsorLeadExport` 20/hour per portal link and address, `sponsorCountIp` 1,500/min per address, `sponsorCountRepeat` 1 per 30 min per browser and sponsor |
| Wallet and push | `walletPass` 60/min and `walletImage` 120/min per address, `walletService` 300/min per address (the PassKit web service); `pushDevice` 30/min per account or ticket, `pushDeviceIp` 3,000/min per address, `eventPush` 10/hour per organiser |
| Machine API and MCP | Per API client (hashed id): `apiRead` 600/min (reads and every MCP request), `apiWrite` 60/min (writes and MCP write tools), `apiMutation` 60/min (checked again inside `lib/core`), `apiConfirmationEmail` 200 guest emails per 24 hours. MCP OAuth: `mcpOAuthRegister` 20/hour and `mcpOAuthToken` 60/min per address, and `mcpOAuthRegisterCeilingAlert` (one operator alert a day while registration is paused). `apiCredentialFailure` 10/hour per credential counts wrong secrets for an existing credential id; the first each hour is audited and the right secret is never refused. For an OAuth assistant, `apiRead` is per member. `emailTemplatePreview` 120/min also counts `validate_email_template` |
| Integrations | `integrationManage` 30/min per member and address (every change on **Settings → Integrations**). Provider request budgets are not Redis buckets: they live in `IntegrationQuotaWindow` ([Integrations](/features/integrations#quotas)) |
| APIs and other | `mobileAuth` 30/min per address, `mobileApi` 300/min per user, `search` 60/min, `shortLink` 30/min, `feedback` 8/min, `clientError` 10/min, `pageView` 120/min per address (page visit beacons; past it views are simply not counted), `formEvent` 60/min per address (registration form steps, `POST /api/form-events`; past it steps are simply not counted) |

While Redis is unavailable the page buckets count in each process instead of refusing, so an outage does not take public pages down; security buckets such as sign-in still fail closed. When the anonymous page limit refuses requests, the process logs one `[rateLimit]` warning at most every five minutes, without addresses. Refusals from the shared `unknown` or `invalid` identity point at a wrong `TRUSTED_PROXY_IP_HEADER` or `TRUSTED_PROXY_HOPS`. A launch spike from one large network is better absorbed by a caching CDN than by a higher limit.

## Email and outbox

These are legacy fallbacks. SMTP saved in Super admin → Settings **replaces every `SMTP_*` value as a whole**. No single field falls back to the environment.

| Variable | Production | Default | Purpose |
| --- | --- | --- | --- |
| `EMAIL_FROM` | No | `Yuyu Events <noreply@localhost>` (`DEFAULT_EMAIL_FROM`) | Sender. Precedence: saved value, then `EMAIL_FROM`, then the default |
| `SMTP_SERVICE` | No | None | Nodemailer well-known service name (for example `gmail`), used instead of host and port |
| `SMTP_HOST` | No | None | Custom SMTP host |
| `SMTP_PORT` | No | `587`, or `465` when `SMTP_SECURE=true` | SMTP port, 1 to 65535 |
| `SMTP_SECURE` | No | `false` | `true` or `false` |
| `SMTP_USER` / `SMTP_PASSWORD` | Needed when a service or host is set | None | `production:check` requires both unless `SMTP_ALLOW_UNAUTHENTICATED=1` |
| `SMTP_ALLOW_UNAUTHENTICATED` | No | `0` | `1` only for an intentionally unauthenticated private relay |
| `EMAIL_SEND_RATE_PER_MINUTE` | No (fallback) | `20` | Outbox emails per clock minute across all replicas, 1 to 600. The **Sending rate** saved in the panel overrides it; a blank or out-of-range value counts as unset. Keep Gmail and Google Workspace at 20 |
| `OUTBOX_RETENTION_DAYS` | No | `30` (1 to 365) | Days before sent rows (by `sentAt`) or failed rows (by `createdAt`) are purged (`lib/retention.ts`). Capability rows are already removed at delivery or terminal failure |

Neither the startup check nor `production:check` requires email settings. Until SMTP exists in the panel or the environment, production email stays queued. How the rate and the queue order work is in [Operations](/deploy/operations#outbox-and-sending-rate).

## Object storage

| Variable | Production | Default | Purpose |
| --- | --- | --- | --- |
| `S3_BUCKET` | Required | None | Private bucket |
| `S3_REGION` | Required | None | Bucket region |
| `S3_ENDPOINT` | Provider-dependent | None (AWS) | Custom endpoint for R2, MinIO and similar. Must be HTTPS in production |
| `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` | Both or neither | None | Leave both unset to use an IAM or workload role. Setting only one fails the startup check |
| `S3_FORCE_PATH_STYLE` | Optional | `0` | `1` for providers that need path-style addressing |

The storage credential needs `s3:PutObject` and `s3:GetObject`, plus `s3:DeleteObject` to delete replaced and unused uploads and `s3:ListBucket` to remove a deleted organisation's files (`lib/uploadCleanup.ts`). Without the delete permissions uploads keep working, files are never removed, and the server logs `[uploads] … could not be deleted`.

## Backups

The backup scripts run on an operations host, not in the app, and read these variables (`scripts/db-backup-lib.mjs`):

| Variable | Purpose |
| --- | --- |
| `BACKUP_AGE_RECIPIENT` | An [age](https://age-encryption.org) public key (`age1...`, several separated by commas, or an SSH public key). Set it and `npm run db:backup` encrypts every archive to it (`*.dump.age`). Unset: archives stay plaintext `.dump` files, with a warning, and S3 uploads are refused unless `BACKUP_ALLOW_UNENCRYPTED` is set. Anything that is not a public key is refused |
| `BACKUP_ALLOW_UNENCRYPTED` | `1` (or `--allow-unencrypted`) says a plaintext archive is intended: no warning, and an S3 upload is allowed. Without it and without `BACKUP_AGE_RECIPIENT`, `db:backup` warns on stderr and refuses the S3 upload (exit 1), keeping the local archive |
| `BACKUP_AGE_IDENTITY_FILE` | The age private key file, for `db:restore` of an encrypted archive only. Keep the private key off the backup host |
| `BACKUP_S3_ACCESS_KEY_ID` / `BACKUP_S3_SECRET_ACCESS_KEY` | Credential for the dedicated backup bucket. Both or neither. With neither, the AWS SDK default chain applies. The application's own `S3_ACCESS_KEY_ID` is never used for backups |

### Backup posture (display only)

| Variable | Production | Default | Purpose |
| --- | --- | --- | --- |
| `BACKUP_PROVIDER` | No (legacy fallback) | None | Displayed provider name, at most 80 characters |
| `BACKUP_LAST_SUCCESS_AT` | No (legacy fallback) | None | ISO 8601 datetime of the last successful backup |
| `BACKUP_RETENTION_DAYS` | No (legacy fallback) | None in code (`.env.example` sets `30`) | Displayed retention, 1 to 3650 |

These values never run, retain or restore backups. Any backup field saved in the panel replaces all three. Operational alerts are configured only in the panel; their one environment switch is `OPS_WEBHOOK_ALLOW_PRIVATE_TARGETS` ([Operations and alerts](#operations-and-alerts)).

## Mobile apps

| Variable | Production | Default | Purpose |
| --- | --- | --- | --- |
| `GOOGLE_MOBILE_CLIENT_IDS` | Required for Google sign-in in the apps | Unset: mobile Google sign-in is off | Comma-separated Google OAuth client IDs of the Android and iOS apps. A token's `aud` must be the web client ID or one of these, and a token issued for the web client must name one of these as `azp`. While unset, `GET /api/mobile/v1/auth/config` reports Google off and `POST /api/mobile/v1/auth/google` answers `403`. Needs web Google sign-in configured too. `production:check` refuses entries not ending in `.apps.googleusercontent.com`, and notes a missing list when a Google client is set in the environment |
| `ANDROID_APP_SHA256_CERT_FINGERPRINTS` | Optional | Unset: `[]` | Fingerprints published in `/.well-known/assetlinks.json` |
| `APPLE_APP_IDS` | Optional | Unset: empty details | `TEAMID.bundle.id` values published in `/.well-known/apple-app-site-association` |

## Image and runtime

| Variable | Where | Purpose |
| --- | --- | --- |
| `UV_THREADPOOL_SIZE` | Set to `16` by the `runner` image and the Helm chart (`uvThreadpoolSize`) | libuv threads for sharp, bcrypt, zlib, DNS and file I/O. Set it yourself if you run the app another way |
| `YUYU_BUILD_SHA` | Build argument of the `runner` target | The commit the image was built from. Shown as the `X-Yuyu-Build` header (first 12 characters) on the authenticated `/api/health/db` and under Super admin → Monitoring, never on a public route (`lib/buildInfo.ts`) |
| `SOURCE_CODE_URL` | Runtime Secret (optional; required in practice if you run a modified Yuyu) | Target of the **Source code** link in the site footer, event footer and dashboard account menu. Unset: the official repository. Must be an absolute `https://` URL without credentials; a production server refuses to start otherwise. Read by the root layout per request (`lib/openSource.ts`), never build-visible, so a change needs a restart, not a rebuild. Yuyu is `AGPL-3.0-only`, and section 13 requires a modified network deployment to offer its source |

Building from source needs Node.js 22.12 or later (`engines` in `package.json`).

## Operations and alerts

| Variable | Production | Default | Purpose |
| --- | --- | --- | --- |
| `OPS_WEBHOOK_ALLOW_PRIVATE_TARGETS` | Optional | Unset | `1` lets the operational alerts webhook (Super admin → Settings, never an organisation webhook) post to a private or internal address and any port, for an alert chat server on your own network such as a self-hosted Mattermost (`lib/opsWebhookTransport.ts`). Honoured in production, where the URL must still be `https://`. Link-local addresses (`169.254.0.0/16`, `fe80::/10`) stay refused, and in production so do loopback addresses and `localhost`. Without it, a saved alerts URL on such an address is not posted to, and each process logs that once |
| `SECURITY_CONTACT` | Optional | Unset: Yuyu's upstream channel | The `Contact` of this instance's `/.well-known/security.txt` (RFC 9116, `lib/securityTxt.ts`): an absolute `https://` URL without credentials, or `mailto:` one address. Unset, or any other value, publishes GitHub private vulnerability reporting on the Yuyu repository, with the contributing guide as `Policy`. Set it so reports about your deployment (configuration, proxy, TLS) reach you; reports about the Yuyu software itself still belong upstream. Read at runtime, no rebuild |

`/.well-known/security.txt` also carries `Expires` (360 days ahead, generated per request), `Preferred-Languages: en`, `Policy` only with the upstream contact, and `Canonical` only when `NEXT_PUBLIC_BASE_URL` is `https://`. It is served with `Cache-Control: public, max-age=86400`.

## Test and staging switches

| Variable | Production | Default | Purpose |
| --- | --- | --- | --- |
| `ALLOW_INSECURE_PRODUCTION_TESTS` | **Never** | Unset | Takes effect only together with `CI=true`. The CI test mode: permits HTTP origins, non-TLS PostgreSQL, Redis, S3 and SMTP, the in-memory Redis fallback (`REDIS_URL=memory://`), the published secret values, and `WEBHOOKS_ALLOW_PRIVATE_TARGETS` in a production build. Accepted only on a GitHub Actions runner (`GITHUB_ACTIONS=true`) or with `ALLOW_INSECURE_PRODUCTION_TESTS_LOCALLY=1`; anywhere else a production server refuses to start and names the variables. `production:check` refuses it unless run with `--allow-insecure-test-mode`. The server shows "Insecure test mode ON" under Super admin → Monitoring, and with the local switch logs it as an error at every start |
| `ALLOW_INSECURE_PRODUCTION_TESTS_LOCALLY` | **Never** | Unset | `1` allows the CI test mode outside a GitHub Actions runner, for a local run of the production-build browser tests only ([Testing](/reference/testing)) |
| `CI` | **Never** in a deployment | Unset | Set by CI. Combined with the switch above, it enables the test mode |
| `ALLOW_PLAINTEXT_LOCAL_SERVICES` | **Never** (single-host staging only) | Unset | `1` lets PostgreSQL, Redis, the S3 endpoint and SMTP skip TLS when their host is loopback or a single-label service name such as `postgres` (`scripts/transport-relaxations.mjs`). Dotted names and other IP addresses still need TLS, and nothing else is relaxed. Never in Kubernetes, where a single-label name is a Service that may run on another node |
| `WEBHOOKS_ALLOW_PRIVATE_TARGETS` | **Never** | Unset | `1` lets organisation webhooks reach `http://` and private or loopback receivers. Outside production it also lifts the rules for the operational alerts webhook. Ignored by a production server outside the CI test mode, and refused by `production:check` |

## Test and tooling variables

These are not in `.env.example`. Test configs and scripts read them.

| Variable | Read by | Purpose |
| --- | --- | --- |
| `TEST_DATABASE_URL` | `vitest.integration.config.mts` | Disposable database for integration tests. Required, and it replaces `DATABASE_URL` for the run |
| `PLAYWRIGHT_PORT` | `playwright.config.ts` | E2E server port (default `3000`) |
| `PLAYWRIGHT_PRODUCTION_SERVER` | `playwright.config.ts` | `1` runs the standalone server (set by `test:e2e:production`) |
| `PLAYWRIGHT_SERVER_COMMAND` | `playwright.config.ts` | Overrides the server command |
| `HELP_SCREENS_DATABASE_URL`, `HELP_SCREENS_SEED`, `HELP_SCREENS_PORT` | `tests/help-screenshots/` | Disposable local database, explicit opt-in (`1`), port (default `3124`) |
| `PERF_DATABASE_URL`, `PERF_OUT`, `PERF_GOLDEN_WRITE`, `PERF_GOLDEN_CHECK`, `PERF_BASE_URL`, `PERF_SERVER_PID`, `PERF_RUNS` | `tests/perf/` | Large-event measurement (see `docs/PERFORMANCE.md`) |

## Changing configuration safely

- **Build-visible values.** `NEXT_PUBLIC_BASE_URL` and `ALLOWED_ACTION_ORIGINS` are compiled into the image. Change them only with a rebuild (and keep `ALLOWED_ACTION_ORIGINS` in the runtime environment too).
- **Domain change.** Update `AUTH_URL` and `NEXT_PUBLIC_BASE_URL` together, along with the OAuth callback (`<origin>/api/auth/callback/google`), DNS, TLS, CDN, scheduler and monitors. Keep an HTTPS redirect from the old host.
- **Panel versus environment.** Values saved in Super admin → Settings (SMTP, Sending rate, Google SSO, backup posture, alerts, branding, hosting credit, privacy and legal pages, **Count page visits and registration form use**, `InstanceSetting.pageAnalyticsEnabled`, one switch for both kinds of counting, wallet pass credentials and live updates, and push notification channels) are read from PostgreSQL, so they need no restart. Wallet passes and push notifications have no environment variables of their own; they read only `NEXT_PUBLIC_BASE_URL` (live Apple passes and a blank push contact need it to be https) and the instance key derived from `MFA_ENCRYPTION_KEY` ([Wallet passes](/features/wallet-passes), [Push notifications](/features/push-notifications)).
- **Adding a variable.** See [Add config](/guides/add-config).

## Further reading

- [docs/CONFIGURATION.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/CONFIGURATION.md)
- [docs/production-operations.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/production-operations.md)
- [Deployment](/reference/deployment), [Reverse proxy and TLS](/deploy/reverse-proxy), [Security checklist](/reference/security-checklist), [Super admin](/features/super-admin)
