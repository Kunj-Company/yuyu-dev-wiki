# Operations runbook

Day-two tasks for a running Yuyu instance: backups and restores, the outbox and its scheduler, monitoring and alerts, secret rotation, upgrades and rollback (including the December 2026 release), and first response to incidents. It draws on `docs/production-operations.md`, `docs/PRODUCTION_RELEASE.md`, the changelog's upgrade notes and the files in `scripts/`. The compact command tables are in [Deployment](/reference/deployment) and [Scripts](/reference/scripts). This page is the procedure view.

## Backups and restore

`npm run db:backup` and `npm run db:restore` run from a trusted checkout on an operations host. They are in neither container image. The host needs Node.js 22.12 or later, the PostgreSQL `psql`, `pg_dump` and `pg_restore` clients compatible with your server, and the `age` command if you encrypt archives.

### Database TLS for the backup tools

`DATABASE_URL` is written for Prisma, so `scripts/db-backup-lib.mjs` translates its TLS settings for libpq (`libpqTlsEnvironment` in `scripts/database-tls-rules.mjs`):

| `DATABASE_URL` has | The PostgreSQL tools get |
| --- | --- |
| `sslaccept=strict` and `sslcert=<file>` | `PGSSLMODE=verify-full`, `PGSSLROOTCERT=<file>` |
| `sslaccept=strict` without `sslcert` | `PGSSLMODE=verify-full`, `PGSSLROOTCERT=system` (the system trust store, which needs **PostgreSQL client 16 or newer**) |
| No `sslaccept=strict` | `sslmode` passed through as `PGSSLMODE` |

The backup scripts themselves still require `sslmode` to be `require`, `verify-ca` or `verify-full`, and refuse a URL that repeats `sslmode`, `sslaccept`, `sslcert`, `sslrootcert` or `host`. So with the production URL, either add `sslcert` or install a version 16+ client.

### Back up

```bash
npm run db:backup
```

What it does (`scripts/db-backup.mjs`, `scripts/db-backup-lib.mjs`):

- Loads `.env` if it exists. Values already in the environment win, which is what you want in CI and production.
- Reads only `DATABASE_URL` for the connection, with the TLS rules above. The URL must include host, user and password.
- Queries the live database size and requires free space of that size plus 20% plus 256 MiB.
- Runs `pg_dump --format=custom --compress=9` and writes the archive and a SHA-256 metadata sidecar (`<name>.dump` and `<name>.dump.json`) to `backups/`. That directory is git-ignored. Keep it on encrypted storage.
- Keeps the newest seven complete archive and sidecar pairs and deletes older ones. Incomplete pairs are kept for investigation.
- Passes the password through a temporary PostgreSQL password file (`PGPASSFILE`), created owner-only in `backups/` and never overwriting an existing file, not through the URL or command-line arguments. `PG*` variables already in the environment are dropped first.
- Runs with umask `077`, so archives, metadata and unfinished dumps are owner-only. The password file, unfinished dumps and downloaded restore archives are removed when the command is interrupted (Ctrl-C, `kill`, a closed terminal). After a hard kill the next backup removes such leftovers once they are more than two hours old.

### Encrypt archives with age

Set `BACKUP_AGE_RECIPIENT` to an [age](https://age-encryption.org) public key (`age1...`, several separated by commas, or an SSH public key). `db:backup` then encrypts every archive before storing or uploading it, removes the plaintext dump at once, and names the archive `yuyu-backup-<time>.dump.age` with `"encryption": "age"` in the sidecar. The pre-restore safety backup is encrypted the same way.

```bash
age-keygen -o yuyu-backup.key      # once, on a trusted machine; use the "Public key:" line it prints
```

- The backup host needs only the `age` command and the public key. Keep the private key off it, for example in the secrets manager or offline with the disaster-recovery documents.
- **A lost private key means the encrypted backups cannot be restored.**
- To restore an encrypted archive, set `BACKUP_AGE_IDENTITY_FILE` to the private key file for that command only. The decrypted copy is owner-only and removed when the command ends, also when it is interrupted.
- Without `BACKUP_AGE_RECIPIENT`, archives stay plaintext `.dump` files, each a complete readable copy of the database protected only by file permissions, the disk and the bucket.

### Copy to a backup bucket

Give the bucket settings as arguments and the credential through the environment. The example follows `docs/production-operations.md`:

```bash
read -r -s BACKUP_S3_SECRET_ACCESS_KEY   # not echoed, not in shell history
export BACKUP_S3_SECRET_ACCESS_KEY BACKUP_S3_ACCESS_KEY_ID=short-lived-access-key
npm run db:backup -- \
  --s3-bucket yuyu-production-backups \
  --s3-region region-name \
  --s3-endpoint https://s3.example.com \
  --s3-prefix yuyu-production \
  --s3-server-side-encryption AES256
unset BACKUP_S3_SECRET_ACCESS_KEY BACKUP_S3_ACCESS_KEY_ID
```

- `--s3-bucket`, `--s3-region` and `--s3-endpoint` (HTTPS) are required for any S3 operation.
- The credential comes from `BACKUP_S3_ACCESS_KEY_ID` and `BACKUP_S3_SECRET_ACCESS_KEY` (both or neither). With neither, the AWS SDK default chain applies (a workload role, `AWS_*` variables, a shared profile). The application's `S3_ACCESS_KEY_ID` is never used.
- The old `--s3-access-key-id` and `--s3-secret-access-key` arguments still work but print a warning, because a command line is visible in the process list and the shell history. When both are given, the environment wins.
- `--s3-server-side-encryption AES256` or `aws:kms` (optionally with `--s3-kms-key-id`) asks the provider to encrypt the archive and its metadata at rest. It is optional because some S3-compatible stores reject the header; enable default bucket encryption there instead.
- Add `--s3-force-path-style` only for providers that need it. Grant the credential only the object operations for the chosen prefix.

The backup fields in Super admin, Settings are display-only. They neither run, retain nor restore backups. Keep real backup controls with your database provider and record successful backups and drills.

### Schedule it

The repository has no backup scheduler. Run `npm run db:backup` from your own cron, CI job or provider tooling, and copy results off the host. A managed provider's daily backups and point-in-time recovery are release requirements in addition to this.

### Restore

Restore is destructive. Read the guard rails first:

- Exactly one source: `--file <archive>` or `--s3-key <key>` (a `.dump` or `.dump.age` key).
- `--production` and `--confirm-database <name>` are both required, and the name must equal the target database name parsed from `DATABASE_URL`.
- It refuses a database whose name has a `dev` or `test` segment, and any `localhost`, `127.0.0.1` or `::1` host. Through a local proxy or SSH tunnel to the real server, add `--via-local-tunnel`. Development and test database names are still refused.
- It verifies the archive's checksum and metadata, takes a local safety backup before touching data, then runs `pg_restore --clean --if-exists --no-owner --no-privileges --exit-on-error --single-transaction`, then `npm run db:status` and `npm run db:verify`.
- Only its own refusal messages are printed. Any other failure prints `Restore failed.`, because errors can carry connection details.

```bash
npm run db:restore -- \
  --file backups/yuyu-backup-2026-08-30T00-00-00-000Z.dump \
  --production \
  --confirm-database yuyu
```

From the private bucket, replace `--file` with `--s3-key yuyu-production/<archive>.dump`, repeat the bucket options used for upload and export the same `BACKUP_S3_*` credential. The archive is streamed down, checksum-verified, restored and removed. For an encrypted archive, add `BACKUP_AGE_IDENTITY_FILE=/path/to/yuyu-backup.key` to that command's environment.

::: warning Restore into an empty database after an upgrade
`pg_restore --clean` runs in one transaction. It fails on a database that has newer tables depending on older ones. After a migration, restore into a new empty database (for example `yuyu_restore`), then point the app at it. Run `db:restore` from a checkout whose migrations match the backup. A newer checkout's follow-up `db:status` sees unapplied migrations and reports `Restore failed.`
:::

### Drill

Restore into a scratch database at least quarterly. Record the time taken and the data-loss window. Test point-in-time recovery with your provider every quarter as well.

## Outbox and sending rate

Every app process runs an in-process worker once a minute. It sends queued email, purges expired rows and records a heartbeat. Organisation webhooks are delivered on their own timer beside the email drain, so slow receivers never hold up email. See [Background jobs](/architecture/background-jobs) for the internals.

### How fast email goes out

The rate is one number for the whole instance (`lib/email/sendRate.ts`, `lib/outboxWorker.ts`, `docs/DECISIONS.md` 2026-12-22):

- **The rate.** The **Sending rate** saved in Super admin, Settings (1 to 600 a minute), else `EMAIL_SEND_RATE_PER_MINUTE`, else **20 a minute**. The default is unchanged from the earlier fixed rate.
- **Shared, not per process.** Every replica, the in-process worker and the external scheduler draw from one per-minute allowance counted in Redis. Adding a scheduler or a replica does not raise the rate. If Redis cannot be reached, a pass falls back to a local allowance of at most 20 for the rest of that pass, so password resets still go out.
- **One login per pass.** Each pass uses one pooled SMTP connection, spaces its sends evenly, claims at most 100 messages per batch, and stops after 40 seconds.
- **Throughput.** At 20 a minute a 200-guest broadcast takes about 10 minutes. At 240 a minute, 3,000 emails take under 25 minutes.
- **Gmail and Google Workspace.** Keep them at 20. A faster drain made them refuse logins mid-broadcast (`454 4.7.0 Too many login attempts`). Raise the rate only as far as your provider allows.

### What goes first

1. **Account email**: password reset, email verification and collaborator invitations (`ACCOUNT_OUTBOX_KINDS` in `lib/outbox.ts`), before anything else.
2. **Fair turns between organisations** for everything else. Each queued email records its organisation (`OutboxMessage.organisationId`), and the queue serves each organisation's first message, then each one's second, least recently served first (`DeliveryTurn`, `lib/deliveryTurn.ts`). One organisation's 10,000-guest broadcast cannot hold up another's tickets. The webhook queue takes turns the same way.
3. **Within one organisation**: transactional email (tickets, bookings, team and submission mail) before guest sign-up confirmations, then bulk sends (`BULK_OUTBOX_KINDS`: custom emails, attendance confirmations, results announcements, event invitations).

Past 300 guest self sign-ups on one event in an hour (`GUEST_CONFIRMATIONS_PER_EVENT_PER_HOUR`), their confirmations are spread at that hourly pace, never later than 30 minutes before the event starts, with one warning alert. The registration form then says the email may take a while. Guests depend on this email, because a guest's registration answer no longer contains the ticket.

### SMTP failures

- A failure that certainly happened before a message (login, never connected, greeting or hello refused, setup timeouts) pauses the pass and returns the message to the queue without using a retry.
- A connection reset, timeout or `421` while a message was being sent also pauses the pass, but uses one of that message's retries, so a message that itself breaks the connection cannot hold the head of the queue and is not resent without limit (`isSmtpErrorBeforeMessage`).
- Retry delays are `2^attempts` minutes, at most 60 (password-reset and email-verification messages at most 8), and a message fails terminally after 8 attempts or a permanent error.

### Recovery scheduler

- Run an **independent scheduler** as a recovery path. Call `POST /api/internal/outbox` every minute with `Authorization: Bearer $CRON_SECRET`.
- Give the HTTP call a timeout of at least 60 seconds.
- A wrong or missing bearer gets a plain 404. A failed run returns 500 with `{"ok":false,"error":"Scheduler run failed."}`.

An example crontab entry. It is not shipped by the repository. Keep `CRON_SECRET` out of world-readable files:

```bash
# Example only
* * * * * curl --fail --silent --max-time 90 -X POST -H "Authorization: Bearer $CRON_SECRET" https://events.example.com/api/internal/outbox >/dev/null
```

Any scheduler works, for example a Kubernetes CronJob. The repository provides none.

### Check it is healthy

```sql
SELECT key, "lastSucceededAt", "lastSent", "lastFailed", "lastError" FROM "OperationalHeartbeat";
```

The `outbox-scheduler` row should advance about every 60 seconds. For permanently failed email in the last day:

```sql
SELECT kind, count(*) FROM "OutboxMessage"
WHERE status = 'FAILED' AND "lastError" LIKE '%PermanentOutboxError%' AND "createdAt" > now() - interval '1 day'
GROUP BY kind;
```

Super admin, Email shows the queue by kind. After an outage or an overlap during a rolling update, use **Retry failed email (last 7 days)** in Super admin → Operations. It requeues only failures from the last 7 days, so stale broadcasts are not resent. A requeued broadcast recipient leaves its broadcast's failed count in the same statement (`requeueFailedOutboxMessages`), so the retry's outcome is counted once.

**Page visit and registration form counts** need nothing extra to run.

| Redis keys | What | Expires | Moved into |
| --- | --- | --- | --- |
| `yuyu:pa:c:*`, `yuyu:pa:sv:*`, `yuyu:pa:sr:*`, `yuyu:pa:u:*`, queued in `yuyu:pa:dirty` | Event page counters, sources and the visitor HyperLogLog | 3 days | `EventPageDailyStat`, `EventTrafficSource` |
| `yuyu:pa:salt:<day>` | The daily salt of the visitor hash (never written to PostgreSQL) | 2 days | Nothing |
| `yuyu:pa:g:*`, queued in `yuyu:pa:g:dirty` | The same for event group pages | 3 days | `EventGroupPageDailyStat`, `EventGroupTrafficSource` |
| `yuyu:fa:c:*`, `yuyu:fa:f:*`, queued in `yuyu:fa:dirty` | Signed registration form counters per event-day and per question key (no salt or hash) | 3 days | `EventFormDailyStat`, `EventFormFieldDailyStat` |
| `yuyu:fga:c:*`, `yuyu:fga:f:*`, queued in `yuyu:fga:dirty` | The same for event group forms, per group-day | 3 days | `EventGroupFormDailyStat`, `EventGroupFormFieldDailyStat` |

Every scheduler pass, in process or through this trigger, moves them into PostgreSQL (the reply's `pageVisits`, `formFunnel` and `groupFormFunnel`). If no scheduler runs for more than 3 days, the counts of that time are lost; nothing else is affected. To stop counting, use Super admin → Settings → **Count page visits and registration form use** (one switch for both); counts already made stay until their events or groups are deleted. Nothing stored identifies a person or holds an answer, so there is nothing to export or erase per guest. See [Analytics](/features/analytics).

Retention: sent and failed non-capability outbox rows are purged after `OUTBOX_RETENTION_DAYS` (default 30). Rows carrying tokens or links are deleted right after delivery, expiry or terminal failure. The retention sweep also deletes unused uploads older than a day (hourly, 200 at a time) and a deleted organisation's files, which needs delete permission on the bucket.

## Monitoring and alerts

### Endpoints

| Endpoint | Auth | Use |
| --- | --- | --- |
| `GET /api/health` | None | Liveness. Dependency-free. Returns only `ok` and `time` (no `uptimeMs` since the December release). Also the container `HEALTHCHECK` and the Helm startup and liveness probe |
| `GET /api/health/db` | `Authorization: Bearer $HEALTHCHECK_SECRET` | Readiness. Runs `SELECT 1`. 404 without the exact bearer. Sends `X-Yuyu-Build` (first 12 characters of the commit) when the image was built with `YUYU_BUILD_SHA` |
| `POST /api/internal/outbox` | `Authorization: Bearer $CRON_SECRET` | Recovery trigger, see above |

Never put either bearer value in a URL or log. Redis is not covered by any built-in probe, so monitor it directly. Super admin → Monitoring shows the build commit, and "Insecure test mode ON" if the server runs in the CI test mode.

### What to alert on

From `docs/production-operations.md`:

- failed backups and failed migrations
- a stale outbox heartbeat
- pending or processing email queue growth, and outbox messages in `FAILED`
- unavailable Redis
- elevated 5xx rates
- database saturation

A provider's acceptance response is only SMTP handoff, not inbox placement. Yuyu classifies refusals at send time on its own, and raises one alert a day when the instance's or an organisation's bounce rate passes 5% or complaint rate passes 0.3% (once at least 100 messages went out that day; both thresholds can be changed under Super admin → Email). For bounces a relay reports later, turn on the bounce mailbox (an IMAP mailbox that receives VERP-addressed reports) or your provider's signed webhook on the same page. See [Bounces and complaints](/features/email-bounces).

### The alerts webhook

Configure it in Super admin, Settings (needs a fresh TOTP step-up). It takes a Mattermost or Slack-compatible incoming-webhook URL, which must be `https:` in production and must not embed user info. The URL carries its own credential, so it is encrypted like the SMTP password and only its host is shown. Use **Send test message** after saving.

When enabled, each app process posts:

- uncaught server errors from page renders, route handlers, Server Actions and the proxy, with the route pattern rather than the request path
- every server `console.error` line, and `console.warn` lines when **Include warnings** is on (this includes the `[rateLimit]` page-limit warning and relaxed-transport warnings)
- Auth.js sign-in failures with their error type. Expected outcomes, such as a wrong password or an unverified email, are not alerts
- outbox email delivery failures with the SMTP error code, and failed scheduler runs
- browser crashes caught by the app's error boundaries, through `POST /api/client-errors`
- an *Instance started* note whenever a process boots, which marks deploys and restarts
- at each start: an error when the server runs in the CI test mode outside a GitHub Actions runner, and (only with **Include warnings** on, because it is a warning) a note when the super-admin account has no authenticator
- a door station locked after too many wrong PINs, and the guest-confirmation pacing warning

Behaviour to know (`lib/opsAlerts.ts`):

- Every variable part of an alert is sent as a single-line code span with mentions neutralised.
- Alert text is truncated, then redacted before it leaves the instance: URLs and connection strings (including protocol-relative and `www.` links), email addresses, bearer values, `token=` parameters, labelled secrets, basic credentials, phone numbers and long opaque strings.
- Identical alerts collapse for five minutes with a repeat count afterwards. Each process sends at most 30 alerts a minute, and browser reports have their own budget of 5 a minute.
- Delivery is best effort with a 5 second timeout and never fails the request that raised it.
- Each process re-reads the setting at most every 60 seconds, so a change reaches other replicas within a minute. With several replicas expect one *Instance started* note per replica.
- Every app process needs outbound HTTPS to the webhook host.

### Organisation webhooks

Deliveries retry, and an endpoint is switched off after 20 consecutive failures. A 2xx answer slower than 5 seconds is kept as delivered, marked "Slow reply", and counts towards that limit. User actions that raised the events are unaffected. Egress needs ports 443 and 8443.

## Secret rotation

The server checks key formats and the [secret rules](/reference/configuration#secret-rules) at startup, not whether keys decrypt existing data. Plan every rotation with the effect in mind.

| Secret | Where it lives | Rotation effect and steps |
| --- | --- | --- |
| `AUTH_SECRET` | Runtime env | Rotate through the secrets manager and restart all app processes. **Signs everyone out** (`CHANGELOG.md` upgrade notes). Recovery codes issued before the MFA key-derivation change are keyed with it |
| `CRON_SECRET` | Runtime env and your scheduler | Update the secret and the scheduler's header together, then restart all app processes. Until both match, the scheduler gets 404s and only the in-process worker runs |
| `HEALTHCHECK_SECRET` | Runtime env and monitors | Update the secret, restart all processes, then update monitors. On Helm the readiness probe reads it from the container environment, so restart all pods together |
| `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` | Build-time secret and runtime env | A new key needs a new image build and the same value at runtime. Rotating it invalidates outstanding Server Action forms. Schedule it for a quiet period. If it equals `MFA_ENCRYPTION_KEY`, rotate this one, not the MFA key |
| `MFA_ENCRYPTION_KEY` | Runtime env, every replica and job | See below. The repository has no re-encryption tool |
| S3 keys, database credentials, SMTP environment fallback | Runtime env | Update the secrets manager and restart. Rehearse revocation. No secret may equal another (including the passwords inside `DATABASE_URL` and `REDIS_URL`) |
| Panel SMTP password, Google client secret, alert webhook | Database, encrypted | Re-enter in Super admin, Settings. Takes effect on the next send or sign-in with no restart. Changing the SMTP server, port, TLS setting or username needs the password again, and changing the Google client ID needs its secret |

After rotating any environment secret on Kubernetes, restart every pod together (`kubectl rollout restart`), because `envFrom` is read only at pod start. On Docker, recreate the container.

### MFA_ENCRYPTION_KEY

Per-purpose subkeys of this key encrypt authenticator seeds (`v2.` values, bound to the user id), key the recovery-code hashes and the code-replay claim, and encrypt the panel's SMTP password, Google client secret, alert webhook URL and organisation webhook signing secrets. Seeds stored as `v1.` before the key-derivation change are still read and are not rewritten.

A replica with a different key still starts and passes health checks. It does not crash-loop. But on that replica every use of a value encrypted with the original key fails: outbox delivery, Google sign-in, alerts and TOTP checks, including the super-admin step-up you need to fix settings. Behind a load balancer this looks intermittent.

Detect it, using exactly the environment the app receives:

```bash
node --env-file=/secure/path/yuyu.env scripts/check-instance-secrets.mjs
```

On Docker, run it in the migrator image. On Helm, set `migration.checkInstanceSecrets=true`. The script reads both `v1.` and `v2.` seeds, reports which stored values it cannot decrypt, never prints values or user identifiers, and exits non-zero on failure.

Fix a mismatch by putting the original key back on every replica and job. If the original key is lost:

1. Set one new key everywhere.
2. Re-enter the SMTP password, Google client secret and alert webhook in Super admin, Settings.
3. Have enrolled users re-enrol MFA. Recovery codes issued before the key-derivation change are keyed with `AUTH_SECRET` and still work. Codes issued since are keyed from `MFA_ENCRYPTION_KEY` and stop working, so those users need an operator to clear their two-step verification in the database first (`docs/CONFIGURATION.md`).

A deliberate rotation is the same situation, because nothing in `scripts/` or `lib/` re-encrypts stored seeds. Plan it as a lost-key recovery, keep the old key until users have re-enrolled, and run the check script afterwards.

If an SMTP environment fallback is kept in the secrets store, email can resume while the panel is being repaired. It applies only while the panel has no SMTP saved.

### Sessions

- **Web sessions** are rows in the `Session` table (SHA-256 digest only, `lib/webSession.ts`). The cookie counts only while its row exists. Signing out deletes that browser's row. A web session ends after 14 days without a visit and at most 30 days after sign-in. On HTTPS the cookie is `__Host-yuyu.session-token.v2`.
- **Mobile sessions** end 180 days after sign-in. Refresh tokens rotate, and presenting a replaced one outside the 30-second lost-response window revokes the session.
- Users can revoke sessions at `/account/security`. Incrementing a user's `sessionVersion` invalidates every web and mobile session for that user. Password change or reset and MFA changes do this automatically.
- Wrong two-step codes are counted per account: after 5 in a row the next attempt waits 1 minute, doubling up to 15 minutes. A correct code or a completed password reset clears the count.

## Upgrades and rollback

The step order is in [Docker on a single host](/deploy/docker#upgrade-an-existing-installation) and [Kubernetes with Helm](/deploy/kubernetes#upgrade). This section covers what can go wrong.

### Before migrating

1. Read the release notes in `docs/PRODUCTION_RELEASE.md` ("Migrations after the 2026-10-27 release"), `docs/production-operations.md` ("Recent schema migrations" and the lock checklist) and the changelog's upgrade notes.
2. Run the new release's `npm run production:check` against the production environment. A release can add startup refusals, as the December release does.
3. Take and verify a backup. Copy the archive and its `.json` sidecar off the host and note the file name. Record the running image tag. Keep the backup until the new release has run for a while. It is the full rollback path.
4. For a long-running instance, check hand-made schema drift read-only, from a checkout of the running release:

   ```bash
   npx prisma migrate diff --from-url "$DATABASE_URL" --to-schema-datamodel prisma/schema.prisma --exit-code
   ```

   Known, expected differences are listed per release in `docs/production-operations.md`. Resolve anything else before upgrading.
5. Pick a quiet window. Avoid exports, PDF reports and large sends, and keep migrations that lock `RSVP` or `Event` outside doors-open hours.

### Locks

Prisma applies each migration in one transaction with no lock timeout. Migrations that alter `Event` or `RSVP` wait for an ACCESS EXCLUSIVE lock, and while they wait, reads and writes of that table from the running pods queue behind them. Before migrating, end long transactions:

```sql
SELECT pid, state, now() - xact_start AS age, left(query, 80)
FROM pg_stat_activity
WHERE datname = current_database() AND xact_start IS NOT NULL
ORDER BY xact_start;
```

Run the migrator with a lock timeout on **the migrator's** `DATABASE_URL` only, for example `…?sslmode=require&sslaccept=strict&options=-c%20lock_timeout%3D5s`. On Docker use a separate env file for the migrator. On Helm (chart 0.2.0) point `migration.existingSecret` at a Secret of the Job's own holding that URL, plus `MFA_ENCRYPTION_KEY` (the runtime value) when `migration.checkInstanceSecrets` is true. See [Kubernetes with Helm](/deploy/kubernetes#a-lock-timeout-for-the-migration-only).

If a migration fails with `lock timeout`, it rolled back as a whole. Find and end the blocker, mark the migration, and run again:

```bash
npx prisma migrate resolve --rolled-back <migration_name>
npm run db:deploy
```

To find a blocker: `SELECT pid, pg_blocking_pids(pid), left(query, 80) FROM pg_stat_activity WHERE cardinality(pg_blocking_pids(pid)) > 0;` then `SELECT pg_terminate_backend(<pid>);`. Never kill a running migration job. That leaves a failed migration to resolve. On a large instance the release notes may suggest pre-building indexes with `CREATE INDEX CONCURRENTLY IF NOT EXISTS`. A failed concurrent build leaves an `INVALID` index. Drop it and run it again.

New migrations must sort after every existing one. CI enforces this (`scripts/check-migration-order.mjs`), because a fresh and an upgraded database would otherwise apply them in different orders.

### Old and new side by side

An older release's outbox worker marks email kinds it does not know as `FAILED` with `PermanentOutboxError`. For releases that introduce new kinds, do not run the two together: stop the old Docker container before the new one serves traffic, or use `Recreate` on Helm. As a safety net the new release requeues such rows once, if created in the last 7 days (`OUTBOX_KINDS_ADDED_AFTER_1_0` in `lib/outbox.ts`). Afterwards check Super admin, Email for `FAILED` rows of the new kinds and use **Retry failed email (last 7 days)** in Super admin → Operations.

### Rollback paths

Migrations cannot be reversed in place. A failed migration is not a rollback case. It rolled back atomically, so fix the cause and rerun it.

**Image-only rollback** is safe only while the database holds no data the old release cannot read. This is release-specific. For the release that added teams, judging, attendance confirmation and crew, the old Prisma client cannot read a `CREW` page section or a `JUDGE` grant. Check first:

```sql
SELECT count(*) FROM "EventPageSection" WHERE type = 'CREW';
SELECT count(*) FROM "EventCollaborator" WHERE 'JUDGE' = ANY(permissions);
```

When both are 0, stop the new release and start the recorded previous image. Read the release notes for the equivalent checks on other releases. The December release's are below.

**Restore the backup** once data the old release cannot read exists. This discards everything written since the backup:

1. Stop the application.
2. Create a new empty database (name without a `dev` or `test` segment).
3. From a checkout matching the backup's schema, with `DATABASE_URL` pointing at it, run `npm run db:restore -- --file backups/<name>.dump --production --confirm-database <dbname>`.
4. Point the app at the restored database and start the previous image.

The repository's rehearsal restored a small production-shaped database in 1.4 s. If a restore is not acceptable, `docs/PRODUCTION_RELEASE.md` gives a minimal cleanup for the 1.0 upgrade that removes the unreadable values (deleting the `CREW` sections and `JUDGE` grants) at the cost of losing crew pages and judge access.

## The December 2026 release

The changes on `main` after the 2026-10-27 production release: event groups and passes, per-day check-in, walk-in entry, the configurable sending rate, branding and legal pages, the security and reliability changes of the December audit, and later registering children, event-group short links, and analytics: cookieless page visit counts (event pages and event group pages), the registration form funnel, the registration status history, broadcast delivery counts and the organisation analytics workspace. The authority is the changelog's "Upgrade notes" and `docs/PRODUCTION_RELEASE.md`.

### Before deploying

- **The release refuses to start** on a published, placeholder, predictable or reused secret, and on a remote `DATABASE_URL` without `sslmode=require&sslaccept=strict` (or with `verify-ca`, `verify-full`, or a repeated TLS parameter). Run this release's `npm run production:check` first; it lists every problem in one run. A server with a refused configuration logs all problems in one message and exits with status 1 rather than staying up ([Docker](/deploy/docker#if-the-new-release-refuses-to-start)). See [Configuration](/reference/configuration#secret-rules).
- **Client address.** With `x-forwarded-for`, set `TRUSTED_PROXY_HOPS` to match the proxies in front (default 1); behind Cloudflare keep `cf-connecting-ip` and lock the origin to Cloudflare. The edge must set `Host` and `X-Forwarded-Host` itself and should refuse `TRACE`. Run the [forged-header check](/deploy/reverse-proxy#verify) after deploying.
- **Other hostnames** must be in `ALLOWED_ACTION_ORIGINS` at build time and at runtime, or their form posts get 403.
- **Mobile Google sign-in** stays off until `GOOGLE_MOBILE_CLIENT_IDS` lists the apps' client IDs.
- **Images and chart.** Next.js 16.5.3, Node.js 22.12+ to build from source, `UV_THREADPOOL_SIZE=16`, chart 0.2.0 (read-only root filesystem, Ingress TLS rule, Job secrets). See [Kubernetes with Helm](/deploy/kubernetes#upgrading-from-chart-0-1-0).
- **Staging hosts** replace the two CI test-mode lines with `ALLOW_PLAINTEXT_LOCAL_SERVICES="1"` and give the app its own MinIO user ([Staging](/deploy/staging)).
- **Storage** credentials need delete (and list) permission: retention now deletes unused uploads.
- **Slugs.** The new group and pass routes take over `/{org}/g/…` and `/pass/…`. Check for an event slug `g` or `i` and an organisation slug `pass` and rename them first (queries in `docs/PRODUCTION_RELEASE.md`, `20261223000000_group_passes`).
- Take a backup with `npm run db:backup` and record the running image.

### Migrations in order

`npm run db:deploy` applies these in name order. All are additive except where noted.

| # | Migration | Locks | Image-only rollback |
| --- | --- | --- | --- |
| 1 | `20261222000000_event_groups`: `EventGroup`, `EventGroupField`, two enum types, nullable `Event.eventGroupId` and `groupRole` | Brief ACCESS EXCLUSIVE on `Event`; a foreign key and a CHECK are validated (a scan of `Event`) under it | Works, but grouped events would accept ordinary registrations. Detach first: `UPDATE "Event" SET "eventGroupId" = NULL, "groupRole" = NULL WHERE "eventGroupId" IS NOT NULL;` |
| 2 | `20261222010000_hosting_credit`: hosting-credit columns on `InstanceSetting` | Brief, one-row settings table | Works. Shows the built-in credit |
| 3 | `20261223000000_group_passes`: `PassBooking`, `Pass`, `PassAnswer`, nullable `RSVP.passId`, three CHECKs, outbox kind `group-booking` | ACCESS EXCLUSIVE on `RSVP` for the whole transaction (two index builds, two CHECK scans): registrations and check-ins wait, typically a few seconds. **Run it outside a live event** | Works with effects: pass QR codes do not scan, `/pass/` pages 404, queued `group-booking` email fails on the old worker. Detach grouped events, and delete (not edit) pass registrations while rolled back |
| 4 | `20261224000000_outbox_rate`: nullable `InstanceSetting.emailSendRatePerMinute` with a 1 to 600 CHECK | Brief, settings table | Works. Sends at the old fixed 20 a minute |
| 5 | `20261225000000_daily_check_in`: `Event.dailyCheckIn`, `checkInDayStartMinute`, day columns, `RsvpDayCheckIn` | ACCESS EXCLUSIVE on `Event`, `CheckInEvent` and `CheckInList` until commit, through a CHECK scan of `Event`. **Outside doors-open hours** | Works. Per-day events check in once per event again |
| 6 | `20261228000000_instance_branding`: branding columns on `InstanceSetting` | Brief, settings table | Works. Yuyu branding again |
| 7 | `20261229000000_privacy_settings`: privacy columns on `InstanceSetting`, `EventGroup.personalDataRemovedAt`, `PassBooking.dataRemovedAt` | Brief, on three small tables | Works. Built-in privacy policy |
| 8 | `20261230000000_walk_in_entry`: `EventEntryMode` enum, walk-in columns on `Event` and `RSVP`, three CHECKs | ACCESS EXCLUSIVE on `Event` and `RSVP` until commit, through a scan of each. **Outside doors-open hours** | Works. Every event is registration only again |
| 9 | `20270102000000_legal_pages`: legal-page columns on `InstanceSetting` | Brief, settings table | Works. Built-in legal text |
| 10 | `20270103000100_mfa_attempt_lockout`: `User.mfaFailedAttempts`, `mfaLastFailedAt` | Brief ACCESS EXCLUSIVE on `User` | Works (but see second-factor seeds below) |
| 11 | `20270103000200_mobile_refresh_token_history`: `MobileRefreshTokenHistory` | Adding its foreign key briefly blocks writes to `MobileSession` | Works |
| 12 | `20270103000500_outbox_organisation`: `OutboxMessage.organisationId` and two indexes, `DeliveryTurn`, `RSVP.guestSelfSignUp` | Brief ACCESS EXCLUSIVE on `OutboxMessage` and **`RSVP`**; the plain index builds block queueing new email until built. **Outside doors-open hours**. With a large email backlog, pre-build both indexes `CONCURRENTLY` (the migration uses `IF NOT EXISTS`) | Works. Sends in the old order |
| 13 | `20270103000600_broadcast_idempotency`: `EventBroadcast.idempotencyKey` and a unique index | Brief, `EventBroadcast` | Works, without double-send protection |
| 14 | `20270103000700_org_invite_token_hash`: `OrganisationInvite.tokenHash`, every stored invite token hashed and replaced by `hashed:<id>`; `EventCollaborator.updatedAt`. **Not purely additive** | ACCESS EXCLUSIVE on `OrganisationInvite` and `EventCollaborator` through an `UPDATE` of every row; both small | Works, but open organisation invite links created before the rollback stop working on it: revoke and recreate them |
| 15 | `20270103000800_feedback_certificate_rules`: `EventFeedbackForm.certificateRequiresCheckIn` | Brief, `EventFeedbackForm` | Works. Ignores the switch and shows certificate links for a typed email again |
| 16 | `20270103000900_series_schedule_delay_occurrence`: nullable `EventScheduleItem.delayInstanceId`, backfilled for non-zero delays | Brief, `EventScheduleItem` | Works. A delay shows on every occurrence again |
| 17 | `20270104000000_parent_child_registration`: `allowChildren` and `maxChildrenPerRegistration` on `Event` and `EventGroup` (CHECK 1–10), `Pass.age` (CHECK 0–24) and `Pass.isChild`, `RSVP.guardianRsvpId` (foreign key `ON DELETE SET NULL`, index) and the child's guardian snapshot and consent columns, two `RSVP` CHECKs | ACCESS EXCLUSIVE on `Event`, `EventGroup`, `Pass` and **`RSVP`** until commit, through the CHECK scans and one `RSVP` index build. **Outside doors-open hours** | Works with effects: the children options disappear and new registrations with children are refused, the group page offers **Me and others** again where `maxPeoplePerBooking` is above 1, families stop moving as one unit, and editing a child's registration fails on the old release until rolling forward. Count first with the queries in `docs/PRODUCTION_RELEASE.md` |
| 18 | `20270105000000_event_group_short_code`: nullable `EventGroup.shortCode` and a unique index | Brief ACCESS EXCLUSIVE on the small `EventGroup` table | Works. Group short links show not-found until rolling forward |
| 19 | `20270110000000_page_analytics`: new tables `EventPageDailyStat` and `EventTrafficSource` (foreign keys to `Event`, count and value CHECKs) and `InstanceSetting.pageAnalyticsEnabled` (default true) | New tables only, plus a constant-default column on the one-row settings table. The two foreign keys take a brief SHARE ROW EXCLUSIVE lock on `Event`, which blocks event writes only for the catalogue change | Works: no enum values, and an older image ignores both tables and the column. Counts made in the meantime stay; visits are not counted while the older image runs |
| 20 | `20270111000000_event_group_page_analytics`: new tables `EventGroupPageDailyStat` and `EventGroupTrafficSource` (foreign keys to `EventGroup` with `ON DELETE CASCADE`, the same count and value CHECKs as the event tables). No new columns | New, empty tables; the two foreign keys take a brief SHARE ROW EXCLUSIVE lock on `EventGroup` (reads go on; group edits and bookings wait for the catalogue change only). No registration or check-in table is touched | Works: the older release ignores the tables, refuses a visit body with `g` (still an empty 204) and stops counting group pages. Group counters in Redis (`yuyu:pa:g:*`, `yuyu:pa:g:dirty`, never read by the older release) expire after 3 days. The tables can stay |
| 21 | `20270113000000_rsvp_status_changes`: new table `RsvpStatusChange` (three CHECKs, two indexes, **no foreign keys**), the functions `record_rsvp_status_change` and `delete_rsvp_status_history`, the trigger `rsvp_status_history` on `RSVP` and the cleanup triggers on `Event` and `EventInstance`. No backfill | Each `CREATE TRIGGER` takes SHARE ROW EXCLUSIVE on `RSVP`, `Event` and `EventInstance` and holds it until the migration commits: reads go on, but registrations, cancellations, check-ins and event edits wait. Nothing is scanned, so it is the migration's own milliseconds plus any long transaction already holding those tables. **Outside doors-open hours** | Works: the older release never reads the table and the trigger keeps recording its changes, with reason `unknown`. A full removal (triggers first, then functions, table and the `_prisma_migrations` row) is in `docs/PRODUCTION_RELEASE.md` and loses only the history |
| 22 | `20270113000100_broadcast_delivery_counts`: nullable `EventBroadcast.deliveredCount`, `failedCount`, `skippedCount` and the CHECK `EventBroadcast_delivery_counts_shape` | Brief ACCESS EXCLUSIVE on the small `EventBroadcast` table (no default, no rewrite); the CHECK is added `NOT VALID` and validated under SHARE UPDATE EXCLUSIVE, which blocks neither reads nor writes | Works: messages the older release sends are not counted and its new broadcasts are untracked. While both run, a broadcast sent in the overlap can show fewer delivered than it had. To drop the columns, see `docs/PRODUCTION_RELEASE.md` |
| 23 | `20270113000200_form_analytics`: new tables `EventFormDailyStat` and `EventFormFieldDailyStat` (foreign keys to `Event` with `ON DELETE CASCADE`, CHECKs on non-negative counts and the question-key shape) | New, empty tables; the two foreign keys take a brief SHARE ROW EXCLUSIVE lock on `Event` (writes wait for the catalogue change only) | Works: the older release ignores both tables and the `funnel` field of a registration request; form use is not counted while it runs. Counters in Redis (`yuyu:fa:*`) expire after 3 days. `DROP TABLE "EventFormFieldDailyStat", "EventFormDailyStat";` loses only these counts |
| 24 | `20270113000300_org_analytics_indexes`: `Event_organisationId_startDateTime_idx`, `RSVP_eventInstanceId_createdAt_idx`, `EventFeedbackResponse_formId_submittedAt_idx`, all `CREATE INDEX IF NOT EXISTS` | Each build takes a SHARE lock on its table: reads go on, writes wait. `Event` and `EventFeedbackResponse` build in moments; the **`RSVP`** index blocks registrations and check-ins until built. **Outside doors-open hours**, or on a large instance pre-build all three with `CREATE INDEX CONCURRENTLY` and the same names, which makes the migration a no-op | Works: the older release does not use them. `DROP INDEX` with the three names removes them |
| 25 | `20270113000400_org_analytics_people_index`: `RSVP_attendeeKey_eventId_idx` on `RSVP ("attendeeKey", "eventId")`, for new and returning people. Kept separate because it is the largest new index and adds a little write cost to every registration | A SHARE lock on **`RSVP`** while it builds, which blocks registrations and check-ins. **Outside doors-open hours**, or pre-build it first with `CREATE INDEX CONCURRENTLY "RSVP_attendeeKey_eventId_idx" ON "RSVP"("attendeeKey", "eventId");` | Works: the older release does not use it. Without it, new and returning people read every registration of the organisation's events and may hit the 8-second statement timeout |
| 26 | `20270116000000_group_form_analytics`: new tables `EventGroupFormDailyStat` and `EventGroupFormFieldDailyStat` (foreign keys to `EventGroup` with `ON DELETE CASCADE`, the same CHECKs on non-negative counts and the question-key shape as the event tables). No new columns, no enum values | New, empty tables; the two foreign keys take a brief SHARE ROW EXCLUSIVE lock on `EventGroup` (reads go on; group edits and bookings wait for the catalogue change only). No registration or check-in table is touched | Works: the older release ignores both tables; group form use is not counted while it runs, and the counts made before stay. Group counters in Redis (`yuyu:fga:*`, which it never reads) expire after 3 days. Event form counting is unchanged. `DROP TABLE "EventGroupFormFieldDailyStat", "EventGroupFormDailyStat";` loses only these counts |

On a large instance follow the [lock checklist](#locks): end long transactions and give the migrator a lock timeout.

### During and after the deploy

- **Everyone is signed out once** (server-side web sessions and the `__Host-yuyu.session-token.v2` cookie). While old and new replicas overlap a user can be signed out more than once, and a rollback signs everyone out again.
- **New outbox kinds** `mfa-lockout-notice`, `registration-sign-in` and `feedback-certificate` (plus `group-booking`) are covered by the requeue-once safety net.
- **Invite links created by an old replica** during a rolling deploy are accepted once. After the rollout, re-run the migration's idempotent `UPDATE` (in `docs/PRODUCTION_RELEASE.md`). `npm run db:verify` warns while unhashed links remain.
- **Upload URLs.** Run `node scripts/clear-invalid-upload-urls.mjs` once from the migrator image with the app's environment to report stored image URLs of the old shape, then with `--apply` to clear them. The report prints row IDs only. `--apply` needs `NEXT_PUBLIC_BASE_URL` and stops without clearing anything when more than 10% of a column (and more than 5 values) would be cleared; check by hand and add `--force` only if they really are invalid. A cleared image disappears from its page.

  ```bash
  docker run --rm --env-file /secure/path/yuyu.env \
    registry.example.com/yuyu-migrator:${YUYU_VERSION} \
    node scripts/clear-invalid-upload-urls.mjs          # report only
  docker run --rm --env-file /secure/path/yuyu.env \
    registry.example.com/yuyu-migrator:${YUYU_VERSION} \
    node scripts/clear-invalid-upload-urls.mjs --apply  # clear them
  ```

  When `DATABASE_URL` uses `sslcert`, add the same CA `--volume` as for the migrator ([Docker](/deploy/docker#_4-back-up-then-migrate)).

- **Optional:** the outbox organisation backfill in `docs/PRODUCTION_RELEASE.md` for email queued before the deploy, and the read-only query in `docs/production-operations.md` that lists people holding two registrations for one event (they are not merged).
- **Registration status history grant.** The `rsvp_status_history` trigger writes as the role that changes the registration. If the runtime database role is separate from the migration role and does not get default privileges on new tables, grant it `SELECT, INSERT, DELETE ON "RsvpStatusChange"`. Without the grant nothing fails: the trigger logs `rsvp_status_history: change not recorded (SQLSTATE 42501)` as a warning and the registration goes ahead unrecorded. `npm run db:verify` checks the table, its CHECKs and the three triggers, and the broadcast count columns with their validated CHECK.
- **Super-admin MFA.** Enrol the super-admin account in an authenticator if the new warning appears.
- **Monitoring** that read `uptimeMs` from `/api/health` loses it.

### Rolling back past this release

- **Second-factor seeds.** This release writes new authenticator seeds as `v2.` values and new recovery-code hashes as `v2:` values, which an older image cannot read. Before an image-only rollback, count the affected accounts with `SELECT count(*) FROM "User" WHERE "mfaSecretEncrypted" LIKE 'v2.%';`. When it is not 0, roll forward instead, or accept that those users must set up two-step verification again after an operator clears it.
- **Organisation invite links** are stored hashed; the raw column holds a placeholder until a later release drops it. See row 14 above.
- **Event groups and passes.** Detach grouped events first (rows 1 and 3).

### Tell organisers and users

From the changelog's upgrade note 14: everyone signs in again once; the email confirmation page asks for the password; guests registering without an account see "Check your email." instead of their ticket; new sign-ups queue behind an existing waitlist until the organiser promotes; group bookings over 40 registrations must be split; station search needs a name or a whole email, and the station overrides the waitlist only with **Door station can add walk-ins when full**; removing a member ends their co-organiser roles, and a changed or revoked co-organiser needs a fresh invite; organisation invite links are shown only once; members without a grant see no attendee names on the dashboard home; hackathon entries lock when judging opens; series running-order delays set before this release stop showing, and series schedule items saved earlier may need re-entering; certificates requested by typed email arrive as an emailed link; invite-only feedback needs sign-in or the personal link; replaced images' old URLs stop working; webhook changes and SMTP server changes need a recent sign-in or the saved secret again; webhook receivers that keep answering after more than 5 seconds are turned off after 20 such answers; report downloads are limited to 10 an hour; alert messages now show their details as inline code.

Changes merged after that list: the event-group page is form first and no longer offers **Me and others** for new bookings (earlier bookings keep working); registering children is off until an organiser turns it on, and existing "each person" group questions are asked of children only once **Also ask children** is ticked; phone fields accept any country code; Yuyu is now licensed under AGPL-3.0-only and every page links **Source code**; owners and admins have organisation **Analytics** and a deeper event Analytics tab; and visits to live event pages (and their speaker and session pages) and to published event group pages are counted without cookies, together with how the event and event group registration forms are used, never their answers (on by default; the super-admin can turn both off in Settings → **Count page visits and registration form use**, and the built-in privacy policy, dated 25 December 2026, describes them). Organisation analytics now leave crew out of every number by default, so totals drop by the number of crew tickets; broadcasts sent before the upgrade show "Delivery not tracked"; and the Analytics tab's cancellation and waitlist history starts at the upgrade, with no backfill.

## Incident basics

| Symptom | First checks |
| --- | --- |
| Site down | `GET /api/health` locally. If 200, the proxy or DNS. If not, container or pod logs and restarts |
| Server will not start after an upgrade | The process exits with status 1 after one `Invalid production environment configuration (N problems)` message that names every variable: a weak or reused secret, database TLS, a bad `SOURCE_CODE_URL` and so on. Run `production:check` with the same environment. See [Troubleshooting](/reference/troubleshooting#the-production-server-refuses-to-start) |
| Pods not ready, health is fine | `/api/health/db` with the bearer. Then PostgreSQL reachability, credentials and TLS settings (`sslcert` mounted at the path in the URL) |
| Email not sending | `OperationalHeartbeat` and `FAILED` rows. **Send test email**. SMTP saved in the panel, or fallback present. Egress on 465 or 587. Run `check-instance-secrets.mjs` |
| Email slow | The sending rate is a total for the instance. Check it in Super admin, Settings, and whether guest confirmations are being paced |
| Intermittent email, Google or TOTP failures | `MFA_ENCRYPTION_KEY` differs between replicas or jobs. Run the check script and restart all pods together |
| Many users throttled or sign-in fails site-wide | `TRUSTED_PROXY_IP_HEADER` or `TRUSTED_PROXY_HOPS` does not match the proxies, so everyone shares one identity. Look for the `[rateLimit]` warning. See [Reverse proxy and TLS](/deploy/reverse-proxy#client-address) |
| Visitors get 429 on pages during a launch | The 240-a-minute anonymous page limit per address. Put a caching CDN in front |
| Form posts get 403 on another hostname | `ALLOWED_ACTION_ORIGINS` missing at build time or at runtime |
| Tickets do not tear on check-in | Proxy is buffering `/api/ticket/:token/events`, or Redis is unreachable between replicas |
| Security-sensitive requests rejected | Redis is unavailable. Production fails closed (page renders keep working, counted in process) |
| Alerts silent | Webhook saved and tested, egress to the webhook host on 443. Settings re-read at most every 60 s |
| Webhook deliveries failing | Egress on 443 and 8443. Endpoints switch off after 20 consecutive failures or slow replies. User actions are unaffected |
| Migration stuck or failed | Lock section above. Do not kill the job |

More known problems and fixes: [Troubleshooting](/reference/troubleshooting).

Housekeeping the repository expects:

- Keep an incident log, publish a security-contact address and document breach-notification responsibilities per region.
- Never put passwords, reset tokens, ticket tokens, full registration answers or email addresses in logs or audit metadata. Rotate any credential that was exposed.
- Define retention for expired verification tokens, old offline rosters, unused assets and guest registration data. The scheduler purges operational rows and unused uploads on its own. Guests' personal details and old audit entries are removed only by a [retention policy](/features/retention-policies) an organisation owner or the super-admin turned on.
- Users can export their own data (`GET /api/exports/account`) and delete their own account, with a seven-day grace period; guests without an account can cancel or remove their registrations from an emailed link at `/my-data`. The super-admin can start or cancel an account deletion on a support request. See [Account deletion](/features/account-deletion).

## Further reading

- [Production checklist](/deploy/production-checklist), [Docker on a single host](/deploy/docker), [Kubernetes with Helm](/deploy/kubernetes)
- [Background jobs](/architecture/background-jobs), [Configuration](/reference/configuration), [Scripts](/reference/scripts), [Troubleshooting](/reference/troubleshooting)
- [docs/production-operations.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/production-operations.md), [docs/PRODUCTION_RELEASE.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/PRODUCTION_RELEASE.md), [CHANGELOG.md](https://github.com/twilighty-abhi/yuyu/blob/main/CHANGELOG.md)
