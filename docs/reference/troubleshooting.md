# Troubleshooting

Known problems collected from the repo handbook, `AGENTS.md` and the code. Each entry gives the symptom, the cause and the fix. Quoted error messages are copied from the source.

## Local development

### Old CSS still shows after a style change

- **Symptom:** a Tailwind or CSS edit doesn't appear, even after a reload or a fresh `npm run build`.
- **Cause:** a stale `.next/cache` or Turbopack cache keeps serving old CSS (`AGENTS.md`).
- **Fix:** stop the server, delete the build output and verify with a clean build:

  ```bash
  rm -rf .next
  npm run build
  ```

### "Create account" works but sign-in fails

- **Symptom:** a new password account can't sign in, and the login form asks you to verify your email.
- **Cause:** password accounts need `User.emailVerified` (`lib/credentialsAuth.ts` returns `email_verification_required`). Without SMTP in development, the verification email goes to a mock that logs `[EMAIL MOCK] Verification email queued` and deliberately never prints the link.
- **Fix:** set `emailVerified` on your local user (see [Local setup → step 6](/start/local-setup#_6-create-your-first-account)), or point `SMTP_HOST`/`SMTP_PORT` at a local mail catcher and sign up again.

### `/super-admin` returns 404

- **Symptom:** the page is not found even though you're signed in.
- **Cause:** `requireSuperAdmin()` (`lib/permissions.ts`) calls `notFound()` unless `SUPER_ADMIN_EMAIL` is set, your email matches it (case-insensitive) and your email is verified. This hides the panel's existence.
- **Fix:** set `SUPER_ADMIN_EMAIL` in `.env`, restart `npm run dev`, and make sure the account is verified.

### `/super-admin` keeps redirecting to `/super-admin-mfa`

- **Symptom:** you never get past the step-up, or you're sent back after a while.
- **Cause:** `requireSuperAdminMfa()` needs `User.mfaEnabledAt` and a valid proof cookie bound to your user and `sessionVersion`. The proof lasts 10 minutes. Enrolling TOTP needs `MFA_ENCRYPTION_KEY`, otherwise `lib/mfa.ts` throws `MFA_ENCRYPTION_KEY must be valid base64 for a 32-byte key.`
- **Fix:** set `MFA_ENCRYPTION_KEY` (`openssl rand -base64 32`), enrol an authenticator at `/account/security`, then enter a fresh code at `/super-admin-mfa`. `AUTH_SECRET` must be at least 32 characters too, because it signs the proof.

### The app doesn't load properly on a phone or LAN address

- **Symptom:** the page half-loads on a LAN IP, or sign-in redirects to `localhost`.
- **Cause:** `npm run dev` listens on `127.0.0.1` only, and Next.js blocks dev assets for unknown hosts: `next.config.ts` allows only `127.0.0.1` and hosts in `NEXT_DEV_ALLOWED_ORIGINS`. A fixed `AUTH_URL` also pins Auth.js to that host.
- **Fix:** start the server with `npm run dev -- -H 0.0.0.0`, add the LAN host to `NEXT_DEV_ALLOWED_ORIGINS` (or `*.trycloudflare.com` while using a Cloudflare quick tunnel, only for that session), and leave `AUTH_URL` and `NEXTAUTH_URL` unset for LAN or phone testing so Auth.js derives the host from the request (`.env.example`).

### Sent emails have no images or links

- **Symptom:** dashboard previews look right, but delivered emails are missing the cover, logo or event link.
- **Cause:** sent emails need an absolute `NEXT_PUBLIC_BASE_URL`. Without it, site-relative images and links are left out rather than sent as `localhost` links.
- **Fix:** set `NEXT_PUBLIC_BASE_URL` to an address recipients can reach, then restart. In production it's build-visible, so rebuild (see below).

### A webhook to a local receiver is refused

- **Symptom:** saving or delivering an organisation webhook to `http://localhost` or a private IP fails.
- **Cause:** every target is SSRF-checked at save and delivery time (`lib/webhooks/urlSafety.ts`).
- **Fix:** in development and tests only, set `WEBHOOKS_ALLOW_PRIVATE_TARGETS="1"`. A production server ignores it (outside CI test mode), and `npm run production:check` refuses it.

### Animations misbehave only in development

- **Symptom:** an animation stops halfway or runs twice under `npm run dev`.
- **Cause:** React's development double-invoked effects (mount, cleanup, mount).
- **Fix:** with `useAnimate`, don't use a one-shot "started" ref. Give each effect run its own local `current` flag, clear it in cleanup, and check it after every awaited step (`AGENTS.md`).

### An in-process singleton isn't shared

- **Symptom:** a Server Action emits an event that a route handler never receives, on the same process.
- **Cause:** Next.js can load a module more than once per process, for example in separate Server Action and route-handler bundles.
- **Fix:** keep the singleton on `globalThis` under a `Symbol.for(...)` key, as `lib/ticketCheckInEvents.ts` does for its emitter.

### Prisma model delegates are missing at runtime

- **Symptom:** a delegate such as `prisma.eventSeries` is undefined at runtime.
- **Cause:** Turbopack bundled `@prisma/client`.
- **Fix:** keep `serverExternalPackages: ["@prisma/client", "sharp"]` in `next.config.ts`.

### Public pages return 200 before a 404 or redirect

- **Symptom:** an unknown event page streams a 200, or the short-link 307 stops working.
- **Cause:** a root `app/loading.tsx`, or a dashboard `loading.tsx` above an access check, adds a Suspense boundary that streams before `notFound()` or `redirect()` run.
- **Fix:** don't add a root `app/loading.tsx`. Put loading screens below a layout that awaits its guard first. `tests/unit/dashboard-loading-boundaries.test.ts` checks this.

### `AGENTS.md` shows an unexpected diff

- **Symptom:** the `nextjs-agent-rules` block at the top of `AGENTS.md` reappears as a change.
- **Cause:** `next dev` writes and re-adds it.
- **Fix:** commit it with your work. Removing it only re-creates the change.

## Tests and CI

| Symptom | Cause | Fix |
| --- | --- | --- |
| `TEST_DATABASE_URL is required for PostgreSQL integration tests; point it only at a disposable database.` | `vitest.integration.config.mts` refuses to run without it | Create `yuyu_test`, migrate it and pass `TEST_DATABASE_URL` (see [Local setup → Verify](/start/local-setup#verify)) |
| Integration tests fail on missing tables or columns after a pull | The suite doesn't apply migrations itself | Re-run `DATABASE_URL=<test url> npm run db:deploy` on the test database |
| `Set HELP_SCREENS_DATABASE_URL to a disposable, migrated PostgreSQL database.` | `help:screenshots` seeds destructively | Point `HELP_SCREENS_DATABASE_URL` at a disposable, migrated database |
| `npm run test:e2e` tests an old build or the wrong code | Locally, Playwright reuses a server already listening on `127.0.0.1:3000` (`reuseExistingServer` is on outside CI) | Stop the other server, or set `PLAYWRIGHT_PORT` |
| `test:e2e:production` can't find the server or static assets | No standalone build | Run `npm run build` first. The script then runs `scripts/prepare-standalone.mjs` |
| `npx tsc --noEmit` fails in CI but not locally | CI runs `npx next typegen` first, so generated types differ | Run `npx next typegen && npx tsc --noEmit` |
| The Quality gate fails at `prisma migrate diff ... --exit-code` | The migrated database doesn't match `schema.prisma` (drift) | Create a migration for the schema change with `npm run db:migrate`. Don't hand-edit the schema without one |
| `npm run production:check` fails locally | It reads only the process environment and requires production values | Expected. Run it with the production environment exported |
| `CI=true with ALLOW_INSECURE_PRODUCTION_TESTS=1 is the insecure test mode ...` from `production:check` | The CI test mode is refused without its flag | In a test run, use `npm run production:check -- --allow-insecure-test-mode`, as the Quality gate does. On a deployment, remove both variables |
| `... is refused outside a GitHub Actions runner` from the server or `production:check` | The CI test mode is set outside a GitHub Actions runner | For a local production browser-test run, also set `ALLOW_INSECURE_PRODUCTION_TESTS_LOCALLY=1` for that command only. On a deployment, remove both variables (staging uses `ALLOW_PLAINTEXT_LOCAL_SERVICES=1`) |
| `<name>: sorts before <newest>, the newest migration on the base branch. Rename it with a later timestamp.` in `CI` | `scripts/check-migration-order.mjs`: `prisma migrate dev` named the migration with today's time, which sorts before migrations dated in the future | Rename the directory with a timestamp after the newest existing migration. Never rename or remove a migration that is already on `main` |
| A suite fails once, then passes | Timing under load, or another run sharing the database (see [Testing](/reference/testing#flaky-tests)) | Re-run it alone. A failure that repeats is real |
| A guard test such as `ci-workflow-hardening`, `container-image-hardening`, `helm-chart-hardening` or `reserved-slugs` fails | Your change broke a structural rule: an unpinned action, a base image without a digest, chart hardening removed, a new top-level route not reserved | Fix the change. Don't loosen the test |

## Production and deployment

### The production server refuses to start

`lib/env.ts` (`enforceRuntimeEnvironment`, called from `register()` in `instrumentation.ts`) checks the configuration when a production server starts. It collects every problem, logs them in one `Invalid production environment configuration (N problems):` message, one `  - ` line per problem, and exits with status 1, so the container restarts or stops and `/api/health` does not answer (before December 2026 the process stayed up and answered 500 on every route). `npm run production:check` prints the same checks, all in one run, so run it first. Messages name the variable and never print a value or the URL.

| Message (start) | Fix |
| --- | --- |
| `Invalid production environment configuration (N problems):` | The header of the list. Fix every line below it; the lines are the messages in this table, or `X: required in production` and format errors. See [Configuration](/reference/configuration) |
| `... is a placeholder published in the Yuyu repository ...` | That value is public (a template or CI value). Generate a new one with `openssl rand -base64 32` |
| `... looks like a template placeholder, not a generated secret ...` | Replace the placeholder with a generated value |
| `... is predictable (too few different characters, a repeated block, or a run of consecutive characters) ...` | Generate a new value. Hand-typed secrets fail this |
| `X and Y have the same value; every secret needs its own independently generated value.` | Give each its own value. When `MFA_ENCRYPTION_KEY` equals `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`, change the Server Actions key (and rebuild), not the MFA key |
| `X has the same value as the password in DATABASE_URL ...` (or `REDIS_URL`, `S3_SECRET_ACCESS_KEY`, `SMTP_PASSWORD`, `AUTH_GOOGLE_SECRET`) | Change the application secret. Rotating `AUTH_SECRET` signs everyone out |
| `AUTH_URL and NEXT_PUBLIC_BASE_URL must be the same HTTPS origin in production.` | Set both to the same `https://` origin |
| `DATABASE_URL must require TLS: use sslmode=require&sslaccept=strict ...` | Add `?sslmode=require&sslaccept=strict` (plus `&sslcert=<CA file>` for a private CA) |
| `DATABASE_URL encrypts the connection but does not verify the database server ...` | Add `sslaccept=strict`. Only if the provider's certificate cannot be verified, set `DATABASE_TLS_ALLOW_UNVERIFIED=1`, which warns at every start |
| `DATABASE_URL uses sslmode=verify-full, which the Prisma driver does not implement ...` (or `verify-ca`) | Use `sslmode=require&sslaccept=strict`. Prisma would silently treat `verify-*` as opportunistic TLS |
| `DATABASE_URL repeats sslmode ...` (or `sslaccept`, `sslcert`, `sslrootcert`, `host`) | Give each parameter once. Prisma uses the last copy |
| `REDIS_URL must use TLS (rediss://) in production.` | Use a `rediss://` URL |
| `S3_ENDPOINT must use HTTPS in production.` | Use an HTTPS endpoint |
| `ALLOWED_EMBED_ORIGINS must contain exact HTTPS origins without paths.` | List bare origins such as `https://example.org` |
| `SOURCE_CODE_URL: must be an absolute https:// URL without credentials` | Use an absolute `https://` URL without credentials, or leave it unset for the official repository |

With `sslcert`, also check the file is mounted at the path in the URL (with Helm, `database.caSecret` mounts it at `/etc/yuyu/db-ca/ca.pem`).

A `TRUSTED_PROXY_HOPS` value outside 1 to 10 is refused by both: at startup as the line `TRUSTED_PROXY_HOPS: must be a whole number from 1 to 10`, and by `production:check` as `TRUSTED_PROXY_HOPS must be a whole number from 1 to 10 ...`. `production:check` also has checks of its own: `GOOGLE_MOBILE_CLIENT_IDS must be a comma-separated list of Google OAuth client ids ending in .apps.googleusercontent.com.`, and the refusal of the CI test mode.

The CI test mode (`CI=true` with `ALLOW_INSECURE_PRODUCTION_TESTS=1`) exists for the automated tests only. Outside a GitHub Actions runner a production server refuses to start with it, naming the variables, unless `ALLOW_INSECURE_PRODUCTION_TESTS_LOCALLY=1` is also set; such a server logs an error at every start and shows "Insecure test mode ON" under Super admin → Monitoring. Single-host staging uses `ALLOW_PLAINTEXT_LOCAL_SERVICES=1` instead ([Staging](/deploy/staging)).

### Everyone is throttled together, or sign-in fails for many people at once

- **Symptom:** many users get 429 at once, sign-in says "Too many sign-in attempts", or the log shows `[rateLimit]` warnings.
- **Cause:** `TRUSTED_PROXY_IP_HEADER` names a header the edge does not set, or `TRUSTED_PROXY_HOPS` is lower than the number of proxies that append to `X-Forwarded-For` (for example a CDN or load balancer in front of the proxy). Every visitor then shares one identity (`unknown`, `invalid`, or the proxy's address).
- **Fix:** match the settings to the topology in [Reverse proxy and TLS](/deploy/reverse-proxy#what-to-set-for-each-topology), then run the forged-header check there. If instead forged headers never reach 429, the hop count is too high or the app is reachable around the proxy.

### Visitors get 429 on public pages during a launch

- **Symptom:** a popular page answers 429 to visitors from one large network.
- **Cause:** anonymous page and share-image renders are limited to 240 a minute per client address (`page`).
- **Fix:** put a caching CDN in front rather than raising the limit. Signed-in users and unlocked stations have their own, wider buckets.

### Live ticket tear-off is delayed by about 15 seconds

- **Symptom:** the ticket page updates only after a delay, not at the moment of check-in.
- **Cause:** a reverse proxy is buffering the `text/event-stream` response from `/api/ticket/:token/events`, so the client falls back to its 15-second status check. It also falls back when the stream is refused with 429 (more than 200 open streams from one address in one process).
- **Fix:** disable buffering for `/api/ticket/` (nginx: `proxy_buffering off`; the route also sends `X-Accel-Buffering: no`) and allow idle reads of at least 30 seconds. The stream pings every 25 seconds and closes after 10 minutes. At a venue where many attendees share one address, raise `TICKET_STREAMS_PER_ADDRESS`.

### Live check-in reaches only some tickets

- **Symptom:** with more than one replica, some ticket pages never update live.
- **Cause:** without a shared `REDIS_URL`, the in-process fallback only reaches viewers on the same instance.
- **Fix:** give every replica the same `REDIS_URL`. Production requires it anyway.

### Server Action forms fail after a deploy

- **Symptom:** submitting a form that was open before a deploy fails, or Server Actions fail on some replicas only.
- **Cause:** the runtime `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` differs between replicas or was rotated, which invalidates outstanding Server Action forms; or the image was built with a different `NEXT_BUILD_ACTION_SALT`, which changes every Server Action id, so pages opened before the deploy get "Failed to find Server Action".
- **Fix:** give every replica the same stable runtime key (base64, 16, 24 or 32 bytes) and rotate it only deliberately. Keep the build-only salt stable for the instance and pass it to every image build as the BuildKit secret `next_build_action_salt`. After a salt change, reload open pages once.

### Form posts get 403 behind a CDN or on another hostname

- **Symptom:** Server Actions (any page form post) answer 403 when the app is served on a hostname other than `NEXT_PUBLIC_BASE_URL`.
- **Cause:** in production `proxy.ts` refuses a page `POST` whose `Origin` is not the canonical origin or a host in `ALLOWED_ACTION_ORIGINS`, and Next.js has its own check frozen into the build.
- **Fix:** list the host in `ALLOWED_ACTION_ORIGINS` both for the image build (the Dockerfile needs an added `ARG` and `ENV`) and at runtime. See [Configuration](/reference/configuration#server-action-origins). Leave it empty when browsers reach the app's own hostname. Also check that the edge sets `X-Forwarded-Host` itself.

### A page answers 405 or 400

- **Symptom:** a request that is not `GET`, `HEAD`, `POST` or `OPTIONS` gets `405` with an `Allow` header, or a URL gets `400`.
- **Cause:** `proxy.ts` refuses other methods on pages, a path with a control character, a query parameter with a NUL byte, and a path that cannot be percent-decoded.
- **Fix:** expected. A monitor or client that sends such requests needs changing.

### A changed `NEXT_PUBLIC_BASE_URL` has no effect

- **Symptom:** links still use the old address after changing the variable and restarting.
- **Cause:** `NEXT_PUBLIC_BASE_URL` is compiled into the image (so is `ALLOWED_ACTION_ORIGINS`).
- **Fix:** rebuild with `--build-arg NEXT_PUBLIC_BASE_URL=...` and redeploy. For a hostname change, also update `AUTH_URL`, the OAuth callback, DNS, TLS, CDN, scheduler and monitoring, and keep an HTTPS redirect from the old host.

### Everyone was signed out after an upgrade

- **Symptom:** after deploying the December release, every web user has to sign in again, possibly more than once during a rolling deploy.
- **Cause:** web sessions became server-side rows with a new cookie (`__Host-yuyu.session-token.v2` on HTTPS). A rollback signs everyone out again. Rotating `AUTH_SECRET` has the same effect.
- **Fix:** expected once. Tell users beforehand.

### Rate-limited requests fail everywhere

- **Symptom:** in production, sign-ins, RSVPs and other rate-limited requests are all refused, while public pages still load.
- **Cause:** Redis is unreachable, and security-sensitive rate limiting fails closed (`lib/rateLimit.ts`). Page-render buckets count in each process meanwhile.
- **Fix:** restore Redis. Don't add a memory fallback for production.

### Email, Google sign-in, alerts or MFA fail intermittently

- **Symptom:** behind a load balancer, some requests can't send email, sign in with Google, post alerts or verify TOTP.
- **Cause:** `MFA_ENCRYPTION_KEY` differs on some replicas or jobs, or was rotated. The server validates only the key's format, so it still starts and passes health checks.
- **Fix:** run the check with the exact runtime environment, then restore the original key everywhere:

  ```bash
  node --env-file=/secure/path/yuyu.env scripts/check-instance-secrets.mjs
  ```

  If the key is lost, see [Operations](/deploy/operations#mfa-encryption-key): set one new key everywhere, re-enter the panel secrets, and have users re-enrol MFA (recovery codes issued since the key-derivation change stop working with the old key).

### Mobile Google sign-in answers 403

- **Symptom:** `POST /api/mobile/v1/auth/google` answers `403` and the apps hide Google sign-in.
- **Cause:** `GOOGLE_MOBILE_CLIENT_IDS` is not set, so mobile Google sign-in is off. Web Google sign-in is unaffected.
- **Fix:** set it to the Android and iOS OAuth client IDs. Web Google sign-in must be configured too.

### Production email stays queued

- **Symptom:** `OutboxMessage` rows pile up and nothing is sent.
- **Cause:** no SMTP is configured in the panel or the environment, or SMTP has no credentials. Production refuses unauthenticated SMTP unless the private-relay option (or `SMTP_ALLOW_UNAUTHENTICATED=1`) is set, and it requires TLS 1.2+ with certificate verification.
- **Fix:** configure SMTP at `/super-admin/settings` and use **Send test email**. Saved panel SMTP replaces the `SMTP_*` environment as a whole.

### Email goes out slowly

- **Symptom:** a broadcast or a burst of guest confirmations takes a long time.
- **Cause:** the **Sending rate** (default 20 a minute) is a total for the whole instance, shared by every replica and scheduler through Redis. Account email alternates with other email, and owners and their organisations take turns. Past 300 guest sign-ups on one event in an hour, confirmations are deliberately spread out.
- **Fix:** raise the sending rate in Super admin, Settings only as far as your provider allows. See [Operations](/deploy/operations#outbox-and-sending-rate).

### Gmail refuses logins mid-broadcast

- **Symptom:** sends fail with `EAUTH 454-4.7.0 Too many login attempts, please try again later`.
- **Cause:** a faster drain made Gmail lock the account out (`docs/DECISIONS.md`, 2026-11-03). Each outbox pass now uses one pooled SMTP login, but the provider's limits still apply.
- **Fix:** keep the sending rate at 20 a minute for Gmail and Google Workspace (`docs/DECISIONS.md`, 2026-12-22). A login failure pauses the pass and returns the message without using a retry.

### New email kinds fail with `PermanentOutboxError`

- **Symptom:** after an upgrade, some new emails are marked `FAILED`.
- **Cause:** the previous release's worker is still running and fails kinds it doesn't know.
- **Fix:** don't run old and new releases side by side. List each new kind in `OUTBOX_KINDS_ADDED_AFTER_1_1` (kinds added before the 1.1 release are in `OUTBOX_KINDS_ADDED_AFTER_1_0`) so the new release requeues those rows once. See [Add an email](/guides/add-an-email).

### Emails have no unsubscribe link or `List-Unsubscribe` header

- **Expected for essential mail:** tickets, registration status, account mail, links people asked for and a broadcast marked as an essential notice never carry one.
- **Otherwise:** the instance has no absolute `NEXT_PUBLIC_BASE_URL` (https in production) or no `MFA_ENCRYPTION_KEY`, so the worker leaves the links out rather than linking to `localhost`. See [Email preferences](/features/email-preferences#headers-and-links).

### Unsubscribe links stopped working, or opted-out guests get mail again

- **Cause:** `MFA_ENCRYPTION_KEY` changed. Email keys, unsubscribe tokens and bounce suppressions all derive from it, so stored opt-outs no longer match and old links no longer decrypt. A replica with a different key behaves the same way, intermittently.
- **Fix:** restore the previous key on every replica. Never rotate it without a re-keying plan.

### The bounce mailbox records nothing

- **Check, in order:** the Email page's bounce mailbox status (a failure shows as a category such as authentication, TLS or connection); that the relay keeps the VERP envelope sender (a relay that refuses it makes Yuyu fall back to the plain sender for an hour, with a warning alert, and one that rewrites it returns reports Yuyu cannot match); that the mailbox accepts plus-addressing; and that the report arrived after the mailbox was turned on (the first poll starts at the newest message). Send a test email to an address that does not exist on a domain you control, then press **Check now**. For providers that rewrite the sender, use their signed webhook instead. See [Bounces and complaints](/features/email-bounces#the-bounce-mailbox).

### Images disappeared after an upgrade

- **Symptom:** after the December release some logos, covers or crew and speaker photos no longer show.
- **Cause:** image URL fields now accept only a plain `/api/uploads/<key>` path, and stored values of another shape stop rendering. Replacing an image also deletes the old file, so old image URLs stop working.
- **Fix:** run `node scripts/clear-invalid-upload-urls.mjs` from the migrator image to list the affected rows, then re-upload those images (or clear them with `--apply`). See [Operations](/deploy/operations#during-and-after-the-deploy).

### The log says `[uploads] … could not be deleted`

- **Cause:** the storage credential lacks `s3:DeleteObject` (or `s3:ListBucket` for a deleted organisation's files).
- **Fix:** grant them. Uploads keep working meanwhile, but files are never removed.

### A migration stalls the site

- **Symptom:** during `npm run db:deploy`, reads and writes queue up and the site hangs.
- **Cause:** an `ALTER TABLE` waits for an ACCESS EXCLUSIVE lock behind a long transaction, and every new query queues behind it.
- **Fix:** follow the [lock checklist](/deploy/operations#locks): end long transactions first, add `options=-c%20lock_timeout%3D5s` to the migrator's `DATABASE_URL` only (on Helm, through `migration.existingSecret`, whose Secret must also hold `MFA_ENCRYPTION_KEY` when `migration.checkInstanceSecrets` is true), and if a migration times out, run `npx prisma migrate resolve --rolled-back <migration_name>` and deploy again. Run migrations that lock `RSVP` outside doors-open hours.

### Helm refuses to render or the migration Job does not start

| Symptom | Cause and fix |
| --- | --- |
| `ingress.enabled needs ingress.tls (Yuyu requires an HTTPS origin), or ingress.tlsTerminatedUpstream=true ...` | Chart 0.2.0 needs a `tls` entry, or `ingress.tlsTerminatedUpstream: true` when TLS ends at a load balancer in front |
| A render error that names `networkPolicy.ingress.from` or `networkPolicy.egress.backingServices.to` | Chart 0.3.0 creates a NetworkPolicy by default and needs its peers: set the two lists, set the matching opt-out, or set `networkPolicy.enabled: false`. See [Kubernetes with Helm](/deploy/kubernetes#upgrading-from-chart-0-2-0) |
| The migration Job is stuck in `CreateContainerConfigError` | A key in `migration.secretKeys` (or `MFA_ENCRYPTION_KEY` with `checkInstanceSecrets`) is missing from the Secret the Job reads |
| The migration Job is `OOMKilled` | Raise `migration.resources.limits.memory` (default 1Gi) |
| The log shows `Failed to update prerender cache` | Expected with the read-only root filesystem: a regenerated metadata route could not be cached under `/app/.next/server/app`. The request still succeeds |
| The app writes to a path that is not writable | Add it to `readOnlyRootFilesystem.writablePaths`, or set `readOnlyRootFilesystem.enabled=false` while investigating |

### The log warns `rsvp_status_history: change not recorded (SQLSTATE 42501)`

- **Cause:** the registration status history trigger (migration `20270113000000_rsvp_status_changes`) runs as the role that writes the registration. When the runtime database role is separate from the migration role and gets no default privileges on new tables, it cannot write `RsvpStatusChange`. Registrations keep working: the trigger only logs the warning and the change goes unrecorded.
- **Fix:** grant the runtime role `SELECT, INSERT, DELETE ON "RsvpStatusChange"`. History starts from when the grant is in place; there is no backfill. Any other SQLSTATE in the same warning means the insert failed for another reason, and the registration still went through.

### Organisation analytics say "Too much to count for this period", or the CSV answers 503

- **Cause:** every read of an organisation analytics page runs in one REPEATABLE READ snapshot with an 8-second statement timeout. A long period, "Activity in", or a people filter on a large instance can pass it. "Too many people to split for this period" on the Audience tab means new and returning people stopped at 50,000 distinct people.
- **Fix:** choose a shorter period or fewer filters. On a large instance, check that `20270113000300_org_analytics_indexes` and `20270113000400_org_analytics_people_index` are applied (`npm run db:status`); without `RSVP_attendeeKey_eventId_idx`, new and returning people read every registration of the organisation's events.

### Organisation analytics say "You're moving fast"

- **Cause:** the `orgAnalyticsView` soft limit (120 page loads a minute per user) was reached, so the page skipped its queries.
- **Fix:** wait a moment and reload. Nothing else is affected.

### A broadcast shows "Delivery not tracked", or fewer delivered than recipients

- **Cause:** delivery counts start with migration `20270113000100_broadcast_delivery_counts`. Broadcasts sent before it have no counts. During a rolling update, messages that the previous release's worker finishes are not counted, so a broadcast sent in the overlap can add up to less than its recipients. Messages still queued show as sending.
- **Fix:** nothing to repair; the counts are a guide. Finish rolling updates promptly so only the new release delivers.

### Page visits or registration form counts don't appear

- **Check, in order:** Super admin → Settings → **Count page visits and registration form use** is on (the setting is cached for 30 seconds per process); the visitor's browser does not send Do Not Track or Global Privacy Control; you are not testing as an organiser who can edit the event, or as an owner or admin of an event group's organisation (they are never counted); the event (or group) is published with a released website; and the scheduler is running, since counts move from Redis into PostgreSQL only on its one-minute pass (check the heartbeat under Super admin → Operations).
- **A grouped event's form cards stay empty:** its guests register through the group's form, which is counted on the group. Its Analytics tab shows a note instead; the **Registration form** and **Where people stop** cards are on the group's dashboard page (owners and admins).
- **Cause of lost counts:** counters wait in Redis under `yuyu:pa:` (event group pages `yuyu:pa:g:`), `yuyu:fa:` and `yuyu:fga:` (event group forms) and expire after 3 days, so a scheduler stopped for longer loses that time's counts. Without `REDIS_URL` each process keeps its own in-process counters.

### Pages break behind Cloudflare

- **Symptom:** scripts are blocked by the CSP on pages that show email addresses.
- **Cause:** Cloudflare Email Address Obfuscation injects an unsigned script.
- **Fix:** disable Email Address Obfuscation for the application hostname. Yuyu also sends `Cache-Control: no-transform` on HTML.

### The browser console reports that the CSP blocks `eval`

- **Cause:** Zod 4 probes `new Function("")` to decide whether to compile its validators, and the strict CSP (no `unsafe-eval`) reports the probe even though Zod catches it.
- **Fix:** none needed on current `main`: `@/lib/zod` turns Zod's JIT off in the browser (`jitless: true` in `lib/zod/schemas.ts`), so the report no longer appears. Servers have no CSP and keep the JIT. Never add `unsafe-eval` to the CSP to silence it. Covered by `tests/unit/zod-browser-jitless.test.ts`.

### Operational alerts stopped after an upgrade

- **Symptom:** the alerts webhook no longer receives messages, and the server log has one line per process starting `[ops alerts] the saved alert webhook is on a private or reserved address, or a port other than 443 or 8443`.
- **Cause:** the alerts webhook follows the organisation webhook target rules: a public host on port 443 or 8443 (`lib/opsWebhookTransport.ts`).
- **Fix:** use a public `https` URL, or for a chat server on your own network set `OPS_WEBHOOK_ALLOW_PRIVATE_TARGETS=1` on the server and restart. Link-local addresses, and loopback in production, are never allowed (that log line says so). Then use **Send test message** in Super admin → Settings ([The alerts webhook](/deploy/operations#the-alerts-webhook)).

### `npm run db:backup` fails

| Message | Cause and fix |
| --- | --- |
| `Backup failed: DATABASE_URL must require TLS.` | `scripts/db-backup-lib.mjs` accepts only `sslmode=require`, `verify-ca` or `verify-full`. It is an operator tool for TLS-backed databases. For a local copy, run `pg_dump` directly (for example through `docker compose exec postgres`) |
| `Backup failed: DATABASE_URL repeats ...; give each connection parameter once.` | Remove the repeated parameter, as for the server |
| `Backup failed: Required PostgreSQL command is unavailable.` | Install `psql`, `pg_dump` and `pg_restore` on the host |
| `Backup failed: PostgreSQL command failed.` with `sslaccept=strict` and no `sslcert` | The tools are asked for the system trust store (`sslrootcert=system`), which needs PostgreSQL client 16 or newer. Upgrade the client, or add `sslcert` with the provider's CA file |
| `Backup failed: Required age command is unavailable.` | `BACKUP_AGE_RECIPIENT` is set but `age` is not installed |
| A boxed `WARNING: this backup is NOT encrypted` on stderr | `BACKUP_AGE_RECIPIENT` is unset. The local archive was written and the command exits 0. Set the recipient, or pass `--allow-unencrypted` (or `BACKUP_ALLOW_UNENCRYPTED=1`) if plaintext is intended |
| `Backup failed: Refusing to upload an unencrypted backup to S3. ... The local archive <name> was kept.` | `--s3-bucket` without `BACKUP_AGE_RECIPIENT`. Set the recipient (recommended), or pass `--allow-unencrypted` to upload a plaintext archive on purpose |
| `Backup failed: S3 upload failed (<code>); the local archive <name> was kept. Uploads ask for AES256 server-side encryption by default and this store appears to reject it ...` | The S3-compatible store rejects the server-side encryption header. Pass `--s3-server-side-encryption none` and enable default encryption on the bucket |
| `Backup failed: S3 upload failed (<code>); ... Check the bucket, the endpoint and the credential.` | Any other upload failure, with the provider's error code (`AccessDenied`, `NoSuchBucket` and so on) but not its message. The local archive is kept |
| `Restore failed.` when restoring a `.dump.age` archive | Restore prints only its own refusals. An encrypted archive needs `BACKUP_AGE_IDENTITY_FILE` pointing at the age private key, for that command only |

## Further reading

- [docs/production-operations.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/production-operations.md)
- [docs/CONFIGURATION.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/CONFIGURATION.md)
- [docs/DECISIONS.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/DECISIONS.md)
- [docs/DEVELOPMENT.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/DEVELOPMENT.md)
- [Configuration](/reference/configuration), [Deployment](/reference/deployment), [Realtime](/architecture/realtime), [Background jobs](/architecture/background-jobs)
