# Docker on a single host

This is the supported way to run Yuyu without Kubernetes: two images, one environment file, a reverse proxy in front, and managed PostgreSQL, Redis, S3 and SMTP behind. The compact reference is [Deployment](/reference/deployment). This page is the step-by-step version, following `docs/DEPLOYMENT_DOCKER.md`. Read [Choose a deployment path](/deploy/overview) first if you have not.

::: warning No production Compose file
The repository provides no production `docker compose` stack. Every command below uses `docker run` against images you build or pull. `compose.staging.yml` is for [staging](/deploy/staging) only.
:::

## Before you start

You need:

- Docker with BuildKit on the build machine, and Docker on the host.
- A trusted checkout of the commit you are deploying. You use it for the preflight check and for `db:backup` and `db:restore`, which are not in either image. Running those needs Node.js 22.12 or later.
- PostgreSQL client tools (`psql`, `pg_dump`, `pg_restore`) compatible with your server, for backups. Version 16 or newer if `DATABASE_URL` has no `sslcert` (see [Operations](/deploy/operations#backups-and-restore)). The `age` command too, if you encrypt backups.
- One canonical HTTPS hostname, for example `https://events.example.com`, with DNS and a [reverse proxy](/deploy/reverse-proxy) ready.
- PostgreSQL, Redis, a private S3 bucket and SMTP. See the [overview](/deploy/overview#services-you-must-provide).

## 1. Get the images

You have two options.

**Pull from a registry** that the [publish workflow](/deploy/ci-cd) pushed to. Use the immutable `sha-...` tag, or the digest from the job summary:

```bash
export YUYU_VERSION=sha-COMMIT-RUNID-ATTEMPT   # example value, copy yours from the job summary

docker pull registry.example.com/yuyu-migrator:${YUYU_VERSION}
docker pull registry.example.com/yuyu:${YUYU_VERSION}
```

**Build from source.** Build both targets from the same reviewed commit and give them the same tag:

```bash
export YUYU_VERSION=1.0.0
export NEXT_PUBLIC_BASE_URL=https://events.example.com
export NEXT_BUILD_ACTION_SALT="<stable build-only salt>"   # once per instance: openssl rand -base64 32

docker build --target migrator \
  --tag registry.example.com/yuyu-migrator:${YUYU_VERSION} .

docker build --target runner \
  --secret id=next_build_action_salt,env=NEXT_BUILD_ACTION_SALT \
  --build-arg NEXT_PUBLIC_BASE_URL="$NEXT_PUBLIC_BASE_URL" \
  --build-arg YUYU_BUILD_SHA="$(git rev-parse HEAD)" \
  --tag registry.example.com/yuyu:${YUYU_VERSION} .
```

Rules:

- The `runner` build fails without the BuildKit secret `next_build_action_salt` (`required=true`). The build exposes it to `npm run build` as `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`, so Next.js derives the Server Action ids from it and stores it in the image's server reference manifest. Treat the salt as known to anyone with the image: it is not a runtime secret.
- Keep the salt stable for the instance. With the same salt an unchanged action keeps its id across releases and across the `linux/amd64` and `linux/arm64` builds, so open pages, such as a check-in desk, keep working through a rolling update. A new salt changes every id once; open pages then get "Failed to find Server Action" and need a reload.
- The runtime key, `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`, is never given to the build and never in the image. Next.js reads it from the running server's environment before the manifest's value. A production server refuses to start without it, or when it equals the salt stored in an image built by the Dockerfile (the image carries the marker `.next/BUILD_ACTION_SALT`; `lib/env.ts` compares the decoded bytes). A plain `npm run build` outside Docker takes the key from the shell or `.env` and is not checked.
- Moving from an image built with `--secret id=NEXT_SERVER_ACTIONS_ENCRYPTION_KEY,...`: use the old key's value as `NEXT_BUILD_ACTION_SALT` (action ids stay the same, so nothing needs a reload) and give the runtime a newly generated key in the same deploy. Older images contain the old key in `.next/server/server-reference-manifest.json`; keep them in a private registry and delete tags you no longer need.
- Two settings are build-visible: `NEXT_PUBLIC_BASE_URL`, and `ALLOWED_ACTION_ORIGINS`, which the Dockerfile does **not** pass into the build. If you need it, add `ARG ALLOWED_ACTION_ORIGINS` and `ENV ALLOWED_ACTION_ORIGINS=$ALLOWED_ACTION_ORIGINS` to the `builder` stage and pass `--build-arg`; it must also be set at runtime. Changing either means a rebuild. SMTP, Google sign-in and alerts live in the database and never need one.
- `YUYU_BUILD_SHA` is optional. With it, the authenticated readiness probe and Super admin → Monitoring show which commit is running.
- Do not share the runtime key between independent Yuyu instances. Rotating it is a runtime change only: set the new value and restart every replica (a rolling restart is fine). It invalidates outstanding Server Action forms.
- Never deploy `latest`. Push immutable tags to a private registry.

What the images contain (`Dockerfile`):

| Image | Contents |
| --- | --- |
| `runner` | The Next.js standalone server on `node:22-alpine`, pinned by digest. Runs as the non-root user `nextjs` (uid 1001). The application files belong to root, so the server process cannot change them; only `/app/.next/cache` belongs to `nextjs`. Has no `.env` files (`.dockerignore` keeps every `.env*` file out of the build context), holds the build-only salt but not the runtime Server Actions key, sets `UV_THREADPOOL_SIZE=16`, includes `font-dejavu` (Sharp needs it for tickets and certificates), and has a `HEALTHCHECK` on `/api/health` |
| `migrator` | Production dependencies only (`npm ci --omit=dev`, so `npm audit --omit=dev` covers it), `prisma/`, and three scripts: `verify-production-schema.mjs`, `check-instance-secrets.mjs` and the one-off `clear-invalid-upload-urls.mjs`. Runs as uid 1000 (the `node` user). Default command `npx prisma migrate deploy` |

## 2. Write the environment file

Keep the file outside the repository and readable only by its owner:

```bash
umask 077
touch /secure/path/yuyu.env
```

A skeleton, using the variable names from `docs/CONFIGURATION.md`. This is an example. Replace every placeholder, and note that the server refuses to start on placeholder-like, predictable or reused secrets:

```dotenv
# Example only. Docker's --env-file keeps quotes literally, so write values without quotes.
DATABASE_URL=postgresql://yuyu:PASSWORD@db.example.com:5432/yuyu?sslmode=require&sslaccept=strict&connection_limit=10&pool_timeout=20
# Private CA: append &sslcert=/etc/yuyu/db-ca/ca.pem and mount the file (see step 5)
REDIS_URL=rediss://:PASSWORD@redis.example.com:6379

AUTH_URL=https://events.example.com
NEXT_PUBLIC_BASE_URL=https://events.example.com
SUPER_ADMIN_EMAIL=you@example.com

AUTH_SECRET=<generated, at least 32 characters>
CRON_SECRET=<generated, at least 32 characters>
HEALTHCHECK_SECRET=<generated, at least 32 characters>
NEXT_SERVER_ACTIONS_ENCRYPTION_KEY=<base64, 32 bytes, different from the build's NEXT_BUILD_ACTION_SALT>
MFA_ENCRYPTION_KEY=<base64, 32 bytes, different from every other secret>

TRUSTED_PROXY_IP_HEADER=x-forwarded-for
TRUSTED_PROXY_HOPS=1

S3_BUCKET=yuyu-production
S3_REGION=region-name
# S3_ENDPOINT=https://s3.example.com
# S3_ACCESS_KEY_ID=...
# S3_SECRET_ACCESS_KEY=...
# S3_FORCE_PATH_STYLE=1

# Required for Google sign-in in the mobile apps:
# GOOGLE_MOBILE_CLIENT_IDS=...apps.googleusercontent.com,...apps.googleusercontent.com

# Optional fallback for bootstrap and disaster recovery. Ignored once SMTP is saved in the panel.
# EMAIL_FROM=Yuyu Events <noreply@events.example.com>
# SMTP_HOST=smtp.example.com
# SMTP_PORT=587
# SMTP_USER=...
# SMTP_PASSWORD=...
```

The preflight requires these twelve variables: `DATABASE_URL`, `AUTH_SECRET`, `AUTH_URL`, `NEXT_PUBLIC_BASE_URL`, `REDIS_URL`, `CRON_SECRET`, `HEALTHCHECK_SECRET`, `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`, `MFA_ENCRYPTION_KEY`, `TRUSTED_PROXY_IP_HEADER`, `S3_BUCKET` and `S3_REGION`. For one reverse proxy on the same host, `x-forwarded-for` with `TRUSTED_PROXY_HOPS=1` is correct whether the proxy overwrites or appends. With a CDN or a second proxy in front, see [Reverse proxy and TLS](/deploy/reverse-proxy#what-to-set-for-each-topology).

Key points:

| Rule | Why |
| --- | --- |
| `AUTH_URL` and `NEXT_PUBLIC_BASE_URL` are the same HTTPS origin | Startup and the preflight reject a mismatch |
| `DATABASE_URL` has `sslmode=require&sslaccept=strict` (and `sslcert` for a private CA), each parameter once | Startup refuses plain `sslmode=require`, `verify-ca`, `verify-full` and repeated TLS parameters. See [Database TLS](/reference/configuration#database-tls) |
| Every secret is generated independently with `openssl rand -base64 32` | Startup refuses published placeholders, placeholder wording, predictable values and any two equal secrets (including the password in `DATABASE_URL` or `REDIS_URL`) |
| `MFA_ENCRYPTION_KEY` is identical for the app and every migrator or one-off container, and stable across releases | It decrypts TOTP seeds and the panel's SMTP, Google and alert secrets. A different key still starts and passes health checks, then fails at use |
| `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` is the same on every replica, differs from the build's `NEXT_BUILD_ACTION_SALT`, and differs from `MFA_ENCRYPTION_KEY` | Server Actions break across replicas otherwise, and the server refuses to start when the key equals the salt stored in the image. If it equals the MFA key today, change the Server Actions key |
| Remove `CI`, `ALLOW_INSECURE_PRODUCTION_TESTS`, `ALLOW_INSECURE_PRODUCTION_TESTS_LOCALLY`, `WEBHOOKS_ALLOW_PRIVATE_TARGETS` and `ALLOW_PLAINTEXT_LOCAL_SERVICES` | They are for CI, local tests and single-host staging. The preflight refuses the CI test mode and the webhook switch, and a production server with the CI test mode refuses to start outside a GitHub Actions runner |
| Never set `NEXT_BUILD_ACTION_SALT` in the runtime environment | It is a build setting only |
| Avoid `DATABASE_TLS_ALLOW_UNVERIFIED` | It accepts an unverified database certificate and warns at every start |

Blank values are treated as unset. Never print the file in logs or shell traces.

## 3. Run the preflight

From the trusted checkout:

```bash
node --env-file=/secure/path/yuyu.env scripts/check-production-env.mjs
```

It prints `Production environment preflight passed.`, or `Production environment preflight failed (N problems):` with one line per problem, so one run shows everything to fix. It checks the required list, secret lengths, key shapes and the [secret rules](/reference/configuration#secret-rules), the HTTPS origins, the database TLS settings, `rediss://`, an HTTPS `S3_ENDPOINT`, paired S3 keys, SMTP credentials, the proxy header and `TRUSTED_PROXY_HOPS`, and the `GOOGLE_MOBILE_CLIENT_IDS` format. It refuses the CI test mode unless run with `--allow-insecure-test-mode`. It notes when no SMTP fallback exists and when a Google client is set without `GOOGLE_MOBILE_CLIENT_IDS`. It cannot see the database.

## 4. Back up, then migrate

On a new empty database there is nothing to back up. For an upgrade, take and verify a backup first ([Operations](/deploy/operations#backups-and-restore)).

```bash
docker run --rm \
  --env-file /secure/path/yuyu.env \
  registry.example.com/yuyu-migrator:${YUYU_VERSION}

docker run --rm \
  --env-file /secure/path/yuyu.env \
  registry.example.com/yuyu-migrator:${YUYU_VERSION} \
  node scripts/verify-production-schema.mjs
```

The migrator's default command is `npx prisma migrate deploy`. The second command checks the schema contract. For an upgrade, also run the instance-secret check, which fails if `MFA_ENCRYPTION_KEY` cannot decrypt what the panel saved, and warns when the super-admin account has no authenticator:

```bash
docker run --rm \
  --env-file /secure/path/yuyu.env \
  registry.example.com/yuyu-migrator:${YUYU_VERSION} \
  node scripts/check-instance-secrets.mjs
```

If `DATABASE_URL` names an `sslcert` file, mount it into these containers too (`--volume /secure/path/db-ca.pem:/etc/yuyu/db-ca/ca.pem:ro` in this example). The CA bundle is public, so make it readable by the container users (uid 1000 in the migrator, uid 1001 in the app): after the `umask 077` in step 2 a file created in the same shell is mode 600, so run `chmod 0644 /secure/path/db-ca.pem` (the Helm chart mounts it with mode 0444).

A migration that waits on a table lock can stall the site. Release notes for some versions call for a lock timeout on the migrator's `DATABASE_URL` only, which on Docker means a separate env file for the migrator. See [Upgrades](#upgrade-an-existing-installation) and [Operations](/deploy/operations#locks).

## 5. Start the application

With the proxy on the host, bind to loopback only:

```bash
docker run -d \
  --name yuyu \
  --restart unless-stopped \
  --env-file /secure/path/yuyu.env \
  --publish 127.0.0.1:3000:3000 \
  --read-only \
  --tmpfs /tmp:size=256m,mode=1777,noexec,nosuid,nodev \
  --tmpfs /app/.next/cache:size=1g,uid=1001,gid=1001,mode=0750,noexec,nosuid,nodev \
  --cap-drop ALL \
  --security-opt no-new-privileges:true \
  --memory 4g \
  --pids-limit 512 \
  registry.example.com/yuyu:${YUYU_VERSION}
```

The hardening options mirror the Helm chart's pod settings. The root filesystem is read-only; Next.js writes only its fetch cache under `/app/.next/cache`, and `/tmp` is scratch space, both in memory and emptied on restart. `--cap-drop ALL` and `no-new-privileges` remove Linux capabilities and setuid privilege gains, and the memory and process limits stop one runaway container from taking the host down (4 GB is the Helm chart's limit). When Next.js regenerates a prerendered metadata route (`/sitemap.xml`, `/robots.txt` and similar) it logs `Failed to update prerender cache` and serves the fresh result; that line is expected.

Add `--volume /secure/path/db-ca.pem:/etc/yuyu/db-ca/ca.pem:ro` when `DATABASE_URL` uses `sslcert`. The path is an example; it must match the URL, and the file must be readable by uid 1001 (`chmod 0644`, see step 4).

If the proxy is another container, put both on a private Docker network instead of publishing a port. Do not publish PostgreSQL, Redis or storage administration ports to the internet. Docker's default bridge network allows the outbound access the app needs. Check any host firewall or egress proxy.

## 6. Health checks

| Check | Command | Expect |
| --- | --- | --- |
| Liveness, local | `curl --fail http://127.0.0.1:3000/api/health` | 200 and `{"ok":true,"time":...}`. Nothing else: no uptime |
| Liveness, public | `curl --fail https://events.example.com/api/health` | 200 |
| Readiness | `curl --fail -i -H "Authorization: Bearer $HEALTHCHECK_SECRET" http://127.0.0.1:3000/api/health/db` | 200. Runs `SELECT 1`. With `YUYU_BUILD_SHA` set at build, an `X-Yuyu-Build` header with the first 12 characters of the commit |
| Container health | <code v-pre>docker inspect --format '{{.State.Health.Status}}' yuyu</code> | `healthy` |

`/api/health` is dependency-free. `/api/health/db` answers 404 without the exact bearer value, so an unauthenticated probe cannot tell it exists. Pass the secret in the header, never in a URL. The image's own `HEALTHCHECK` calls `/api/health` every 30 s with a 20 s start period. Monitoring that read `uptimeMs` from `/api/health` loses it in the December release.

Then confirm the outbox worker is alive. After about a minute the heartbeat row advances:

```sql
SELECT key, "lastSucceededAt", "lastSent", "lastFailed", "lastError" FROM "OperationalHeartbeat";
```

Look at the `outbox-scheduler` row.

## 7. First sign-in and panel setup

1. Sign in with the `SUPER_ADMIN_EMAIL` account and enrol authenticator MFA at once. The super-admin area needs a fresh TOTP step-up and is unavailable until MFA is enrolled, and until then the server log warns at each start.
2. Open `/super-admin/settings`. Save SMTP, the sending rate if your provider allows more than 20 a minute, optionally Google sign-in, and optionally the alerts webhook. If Google is enabled, register `https://events.example.com/api/auth/callback/google` with Google.
3. Use **Send test email** (and **Send test message** for the webhook). Do this before accepting registrations.
4. Keep an environment SMTP fallback in your secrets store for disaster recovery. It applies only while the panel has no SMTP saved.
5. Add the scheduler and monitoring from [Operations](/deploy/operations#outbox-and-sending-rate).

## Upgrade an existing installation

Use this order for every release:

1. Complete the [production checklist](/deploy/production-checklist) items that apply. Read the release notes in `docs/PRODUCTION_RELEASE.md`, `docs/production-operations.md` and the changelog's upgrade notes for migration and overlap warnings. The December release is summarised in [Operations](/deploy/operations#the-december-2026-release).
2. Run the new release's preflight against the production environment. A release can add startup refusals.
3. Take and verify a backup. Record the running image tag.
4. Pull the new `yuyu` and `yuyu-migrator` images.
5. Run the new migrator once, then `verify-production-schema.mjs` and `check-instance-secrets.mjs` in the same image and environment.
6. Replace the application container:

   ```bash
   docker stop yuyu
   docker rename yuyu yuyu-previous

   docker run -d \
     --name yuyu \
     --restart unless-stopped \
     --env-file /secure/path/yuyu.env \
     --publish 127.0.0.1:3000:3000 \
     --read-only \
     --tmpfs /tmp:size=256m,mode=1777,noexec,nosuid,nodev \
     --tmpfs /app/.next/cache:size=1g,uid=1001,gid=1001,mode=0750,noexec,nosuid,nodev \
     --cap-drop ALL \
     --security-opt no-new-privileges:true \
     --memory 4g \
     --pids-limit 512 \
     registry.example.com/yuyu:${YUYU_VERSION}
   ```

7. Verify liveness, readiness (and `X-Yuyu-Build`), the outbox heartbeat, a test email, Redis health and the error rate.
8. Run any one-off post-deploy steps the release notes list, such as `clear-invalid-upload-urls.mjs` for the December release.
9. Remove `yuyu-previous` only when the new release is healthy.

Stopping the old container before starting the new one gives a short outage but means the two releases never run side by side. That matters when a release's notes forbid overlap: the older release's outbox worker marks email kinds it does not know as `FAILED`.

### If the new release refuses to start

A production server checks its configuration when it starts (`lib/env.ts`, the same rules as the preflight). When the check fails, the process prints one `Invalid production environment configuration (N problems)` message listing every problem, naming variables but never their values, and exits with status 1. With `--restart unless-stopped` the container restarts in a loop and `/api/health` does not answer, so the failure is visible to `docker ps`, restart policies and probes instead of the container sitting "Up" and answering 500.

1. Read the whole list: `docker logs yuyu 2>&1 | grep -A20 "Invalid production environment"`.
2. Fix every item in the environment file. The preflight from a checkout of the same commit lists the same problems without starting a server.
3. Start the container again. Meanwhile you can bring back `yuyu-previous` (`docker stop yuyu && docker start yuyu-previous`) if the migrations you ran are safe for the previous release (see the rollback notes in `docs/PRODUCTION_RELEASE.md`).

### Roll back the container

```bash
docker stop yuyu
docker rename yuyu yuyu-failed
docker rename yuyu-previous yuyu
docker start yuyu
```

This reverts the code only. Migrations are not reversed. Rolling back the image is safe only while the database holds nothing the old release cannot read. Otherwise restore the pre-upgrade backup. See [Operations](/deploy/operations#upgrades-and-rollback).

## Limits of the images

| Missing from the image | Where to run it instead |
| --- | --- |
| Prisma CLI and `db:*` scripts in the `runner` image | The `migrator` image, or a trusted checkout |
| `npm run storage:migrate`, `db:backup`, `db:restore` (in neither image) | A trusted checkout or operations host. `storage:migrate` is only needed while legacy database-backed assets exist |
| `scripts/check-production-env.mjs` (in neither image) | A trusted checkout |

An image-only installer and a bundled production Compose stack are noted in the repository as future work, not current features.

## Further reading

- [Reverse proxy and TLS](/deploy/reverse-proxy), [Operations runbook](/deploy/operations), [Production checklist](/deploy/production-checklist)
- [Deployment](/reference/deployment), [Configuration](/reference/configuration), [Scripts](/reference/scripts)
- [docs/DEPLOYMENT_DOCKER.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/DEPLOYMENT_DOCKER.md)
