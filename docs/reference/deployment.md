# Deployment

Yuyu ships as two Docker images built from one `Dockerfile`: an application image (`runner` target) and a one-shot migration image (`migrator` target). On a single host you run them with `docker run`. On Kubernetes, the Helm chart in `charts/yuyu/` runs them. The application image contains only the Next.js standalone server. You provide PostgreSQL, Redis, S3-compatible storage, SMTP and TLS termination yourself. The procedures are in the [Deploy](/deploy/overview) section; this page is the compact reference.

## Key files

| Path | Role |
| --- | --- |
| `Dockerfile` | Multi-stage build: `deps`, `migrator-deps`, `migrator`, `builder`, `runner`. Every `FROM` is pinned to one `node:22-alpine` digest |
| `.dockerignore` | Excludes everything `.gitignore` does, including every `.env*` file except `.env.example` |
| `docker-compose.yml` | Local development PostgreSQL only, on `127.0.0.1` |
| `compose.staging.yml`, `.env.staging.example`, `.env.staging.services.example`, `scripts/staging/postgres-app-role.sql` | Disposable single-host staging stack. Uses `ALLOW_PLAINTEXT_LOCAL_SERVICES=1`, so it is not for production |
| `charts/yuyu/` | Helm chart 0.3.1: Deployment, Service, ServiceAccount, Ingress, HPA, PDB, NetworkPolicy, migration Job and its own ServiceAccount |
| `.github/workflows/publish-images.yml` | Builds and pushes both images to Docker Hub after a green Quality gate on `main` |
| `.github/dependabot.yml` | Weekly npm, GitHub Actions, Docker base-image and Compose image updates |
| `scripts/check-production-env.mjs` | `npm run production:check` preflight |
| `scripts/production-secret-rules.mjs`, `scripts/database-tls-rules.mjs`, `scripts/transport-relaxations.mjs` | Rules shared by the preflight and the server startup check |
| `scripts/verify-production-schema.mjs` | `npm run db:verify` schema contract check |
| `scripts/check-instance-secrets.mjs` | Checks that `MFA_ENCRYPTION_KEY` can decrypt panel secrets and seeds, and warns about a super-admin without an authenticator |
| `scripts/clear-invalid-upload-urls.mjs` | One-off clean-up of stored image URLs after the December release |
| `scripts/check-migration-order.mjs` | CI check that new migrations sort after existing ones |
| `scripts/db-backup.mjs`, `scripts/db-restore.mjs`, `scripts/db-backup-lib.mjs` | `npm run db:backup` / `npm run db:restore` |
| `scripts/prepare-standalone.mjs` | Copies `public/` and `.next/static` into `.next/standalone` for local production runs |

## Production topology

```mermaid
flowchart LR
  U[Browsers and apps] --> EDGE["CDN, WAF or proxy (TLS)"]
  EDGE --> A1[App replica]
  EDGE --> A2[App replica]
  A1 --> PG[("PostgreSQL (verified TLS)")]
  A2 --> PG
  A1 --> RD[("Redis (rediss)")]
  A2 --> RD
  A1 --> S3[(Private S3 bucket)]
  A1 --> SMTP[Authenticated SMTP]
  MIG["Migrator job"] --> PG
  CRON[External scheduler] -->|"POST /api/internal/outbox"| EDGE
```

- Every application process runs its own outbox worker once a minute. There is no separate worker container. Row claims make several workers safe, and the sending rate is shared through Redis.
- App processes need outbound access to PostgreSQL, Redis, storage, SMTP (typically 465/587), the alert webhook (HTTPS 443), organisation webhook receivers (443 and 8443), and the Google endpoints when Google SSO or mobile Google sign-in is used.
- Keep the container port private. Expose it only through a proxy that reports the client address in the header named in `TRUSTED_PROXY_IP_HEADER` (with `TRUSTED_PROXY_HOPS` for `X-Forwarded-For`) and sets `Host` and `X-Forwarded-Host` itself. See [Reverse proxy and TLS](/deploy/reverse-proxy).

## Docker image

| Stage | Base | What it does |
| --- | --- | --- |
| `deps` | `node:22-alpine` (pinned digest) | `npm ci`. Copies `prisma/schema.prisma` first so the Prisma `postinstall` works |
| `migrator-deps` | `node:22-alpine` (pinned digest) | `npm ci --omit=dev`: production dependencies only. The Prisma CLI is a production dependency for this reason |
| `migrator` | `migrator-deps` | Adds `prisma/` and `verify-production-schema.mjs`, `check-instance-secrets.mjs` and `clear-invalid-upload-urls.mjs`. `USER 1000:1000` (the `node` user). `CMD npx prisma migrate deploy` |
| `builder` | `node:22-alpine` (pinned digest) | `ARG NEXT_PUBLIC_BASE_URL`, `prisma generate`, `npm run build`. The build-only salt comes from the BuildKit secret `next_build_action_salt` (`required=true`), exposed to the build as `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` so Next.js derives stable Server Action ids from it |
| `runner` | `node:22-alpine` (pinned digest) | `NODE_ENV=production`, `UV_THREADPOOL_SIZE=16`, `font-dejavu` (for Sharp-rendered tickets and certificates), non-root user `nextjs` (uid 1001), standalone output with root-owned application files (only `.next/cache` belongs to `nextjs`), `.env`, `.env.local`, `.env.production` and `.env.development` deleted, the marker `.next/BUILD_ACTION_SALT`, `ARG YUYU_BUILD_SHA`, `HEALTHCHECK` on `/api/health`, `CMD node server.js` on port 3000 |

The four `FROM` lines name the same digest and must be updated together (Dependabot proposes base-image updates). `tests/unit/container-image-hardening.test.ts` checks the pinning and the `.dockerignore` rules, and `tests/unit/migrator-audit-coverage.test.ts` checks that the migrator installs production dependencies only, so `npm audit --omit=dev` covers it.

```bash
docker build --target migrator -t registry.example.com/yuyu-migrator:VERSION .
docker build --target runner \
  --secret id=next_build_action_salt,env=NEXT_BUILD_ACTION_SALT \
  --build-arg NEXT_PUBLIC_BASE_URL="$NEXT_PUBLIC_BASE_URL" \
  --build-arg YUYU_BUILD_SHA="$(git rev-parse HEAD)" \
  -t registry.example.com/yuyu:VERSION .
```

Rules for building:

- Build both images from the same commit and give them the same immutable tag. Never deploy `latest`.
- Two settings are build-visible: `NEXT_PUBLIC_BASE_URL` and `ALLOWED_ACTION_ORIGINS`. The Dockerfile passes only the first; add an `ARG` and `ENV` for the second if you use it, and set it at runtime too ([Configuration](/reference/configuration#server-action-origins)). Changing either means a rebuild.
- Keep `NEXT_BUILD_ACTION_SALT` stable for the instance; it is stored in the image and is not a runtime secret. The runtime `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` is never given to the build, must be the same on every replica, and must differ from the salt: a server started from an image built by the Dockerfile refuses to start when they are equal. Images built before this rule contain the runtime key; keep them private.
- Run the image with the hardening flags in [Docker on a single host](/deploy/docker#_5-start-the-application): read-only root filesystem, `tmpfs` for `/tmp` and `/app/.next/cache`, no capabilities, `no-new-privileges`, memory and process limits.
- `YUYU_BUILD_SHA` is shown as `X-Yuyu-Build` on the authenticated `/api/health/db` and under Super admin → Monitoring, never on a public route.
- Building outside Docker needs Node.js 22.12 or later.
- The `runner` image has neither the Prisma CLI nor the ops scripts (only the `prisma/` schema and migrations directory is copied). Run `storage:migrate`, `db:backup` and `db:restore` from a trusted checkout.

### Docker Hub publishing

`publish-images.yml` triggers on `workflow_run` of **Quality gate**. It publishes only when that run succeeded, was a `push` to `main`, and came from this repository, never from a fork. It validates its settings, builds `linux/amd64` and `linux/arm64` with provenance and an SBOM, and pushes:

- `<namespace>/yuyu-migrator:sha-<commit>-<run id>-<attempt>`
- `<namespace>/yuyu:sha-<commit>-<run id>-<attempt>`

The job summary records both digests. It needs the repository variables `DOCKERHUB_USERNAME`, `DOCKERHUB_NAMESPACE` and `NEXT_PUBLIC_BASE_URL` (an HTTPS origin with no trailing slash), and the secrets `DOCKERHUB_TOKEN` and `NEXT_BUILD_ACTION_SALT`. Details in [CI/CD](/deploy/ci-cd).

## Compose files

| File | Use | Notes |
| --- | --- | --- |
| `docker-compose.yml` | Local development | Only `postgres:16-alpine` (`yuyu` / `yuyu_dev`), published on `127.0.0.1:5432` only, because its password is public |
| `compose.staging.yml` | Isolated staging VM | PostgreSQL, `postgres-roles` (creates the non-superuser application role `yuyu_app` after every migration), Redis, MinIO (and `minio-init`, which creates a private bucket and the app's own MinIO user), Mailpit (UI behind a login), `migrate` (migrator target, owner role), and `app` on `127.0.0.1:3001` (read-only root filesystem, no capabilities, memory and process limits). PostgreSQL, Redis and Mailpit are pinned by digest; MinIO and `mc` by release tag. `app` reads `.env.staging`, which sets `ALLOW_PLAINTEXT_LOCAL_SERVICES=1`; service passwords and the build-only salt are in `.env.staging.services`, which Compose reads only for interpolation ([Staging](/deploy/staging)) |

::: warning
The repository has no production Compose stack. Do not use either file for real attendee data.
:::

## Helm chart

`charts/yuyu` (chart `0.3.1`, `appVersion` `0.1.0`, `kubeVersion >=1.25.0-0`).

| Value | Default | Notes |
| --- | --- | --- |
| `replicaCount` | `1` | Omitted from the Deployment when `autoscaling.enabled` is set (the HPA owns it) |
| `updateStrategy` | `RollingUpdate`, `maxUnavailable: 0`, `maxSurge: 1` | Use `Recreate` (and `rollingUpdate: null`) for a release whose notes forbid old and new running side by side |
| `image.repository` / `image.tag` / `image.digest` | `ghcr.io/your-org/yuyu` / `""` (falls back to `appVersion`) / `""` | A digest, when set, wins over the tag |
| `existingSecret` | `yuyu-runtime` | Created outside Helm. Mounted with `envFrom` on app pods, so they share one `MFA_ENCRYPTION_KEY` |
| `database.caSecret.name` / `.key` | `""` / `ca.pem` | Mounts a database CA bundle read-only at `/etc/yuyu/db-ca/ca.pem` in app pods and the migration Job. Use it as `sslcert` in `DATABASE_URL` |
| `serviceAccount.create` / `.name` / `.annotations` | `true` / `""` / `{}` | App pods get their own ServiceAccount |
| `automountServiceAccountToken` | `false` | No API token in app pods or the Job |
| `podSecurityContext` / `securityContext` | uid and gid 1001, non-root, `RuntimeDefault` seccomp / no privilege escalation, all capabilities dropped | |
| `readOnlyRootFilesystem.enabled` / `.writablePaths` | `true` / `/app/.next/cache` (1Gi) and `/tmp` (256Mi) as `emptyDir` | |
| `uvThreadpoolSize` | `"16"` | Sets `UV_THREADPOOL_SIZE` |
| `ingress.*` | Disabled, no annotations, host `events.example.com`, `tlsTerminatedUpstream: false` | An enabled Ingress needs `tls`, or `tlsTerminatedUpstream: true`. Add unbuffered-streaming annotations |
| `resources` | Requests 500m CPU, 1Gi memory. Limits 2 CPU, 4Gi memory | |
| `autoscaling.*` | Off. 2 to 6 replicas, 70% CPU, 75% memory | Needs a shared `REDIS_URL` |
| `podDisruptionBudget.*` | Off, `minAvailable: 1` | |
| `networkPolicy.enabled` | `true` (chart 0.3.0) | The chart does not render until the two peer lists below are set or waived |
| `networkPolicy.ingress.from`, `ingress.allowAllSources` | `[]`, `false` | Who may call the application port: normally the ingress controller. Required, or set the opt-out |
| `networkPolicy.egress.backingServices.*` | `to: []`, `allowAnyDestination: false`, `ports: [5432, 6379]` | The PostgreSQL and Redis peers. `to` is required, or set the opt-out |
| `networkPolicy.egress.allowDns`, `egress.dnsTo` | `true`, `[]` | DNS to any address, or only to the `dnsTo` peers |
| `networkPolicy.egress.public.*` | On: TCP 443, 8443, 465 and 587 to `0.0.0.0/0` except private, carrier-grade NAT, link-local and reserved IPv4 ranges | Add cluster ranges outside the list to `except` |
| `networkPolicy.egress.rules` | `[]` | Extra egress rules, added to the ones above: a private S3 endpoint or SMTP relay, for example |
| `networkPolicy.migrationEgress.*` | `ports: [5432]`, `rules: []` | The migration Job: DNS and these ports to the backing-service peers |
| `migration.enabled` | `true` | Pre-install and pre-upgrade hook Job |
| `migration.image.*` | `ghcr.io/your-org/yuyu-migrator`, optional `digest` | Same tag as the app |
| `migration.existingSecret` / `.secretKeys` / `.envFromSecret` | `""` / `[DATABASE_URL]` / `false` | The Job receives only these keys (plus `MFA_ENCRYPTION_KEY` with `checkInstanceSecrets`), and the Secret it reads must hold all of them, or the Job stops with `CreateContainerConfigError` |
| `migration.podSecurityContext` / `.securityContext` | uid and gid 1000, non-root | Matches the migrator image's `node` user |
| `migration.readOnlyRootFilesystem.enabled` / `.writablePaths` | `true` / `/tmp` and `/home/node` (64Mi each) as `emptyDir` | Since chart 0.3.1 |
| `migration.serviceAccount.create` / `.name` | `true` / `""` | Since chart 0.3.1: the Job's own hook ServiceAccount, no API token. `create=false` with an empty name uses the namespace's `default` account |
| `migration.resources` | Requests 100m, 256Mi. Limits 1 CPU, 1Gi | |
| `migration.backoffLimit` / `.activeDeadlineSeconds` / `.ttlSecondsAfterFinished` | `1` / `300` / `86400` | |
| `migration.checkInstanceSecrets` | `false` | When `true`, the Job runs `npx prisma migrate deploy && node scripts/check-instance-secrets.mjs` |

### Migration job

`templates/migration-job.yaml` has the hook annotations `pre-install,pre-upgrade`, weight `-5`, and deletion policy `before-hook-creation,hook-succeeded`. Its pod has its own labels (`app.kubernetes.io/component: migration`), so the Service, PDB and HPA never count it, and runs under its own ServiceAccount (a hook of weight `-10`, deleted with the Job when it succeeds) with no token and a read-only root filesystem. A failed migration blocks the rollout. The Job needs only PostgreSQL and DNS egress, and the NetworkPolicy for it is a hook of weight `-10`. `tests/unit/helm-chart-hardening.test.ts` checks these properties.

### Probes

| Probe | Check |
| --- | --- |
| Startup | `GET /api/health`, 30 attempts 5 s apart |
| Liveness | `GET /api/health` (dependency-free), every 20 s |
| Readiness | `exec` probe: `node -e` fetches `/api/health/db` with `Authorization: Bearer` set to `HEALTHCHECK_SECRET`. A failing pod leaves the Service without restarting |

```bash
helm lint charts/yuyu
helm upgrade --install yuyu charts/yuyu --namespace yuyu --create-namespace \
  --values /secure/path/values-production.yaml --wait --timeout 10m
```

## Release and upgrade procedure

1. Complete the checklist in `docs/PRODUCTION_RELEASE.md`. Deploy a commit whose Quality gate run is green.
2. Read the migration notes in `docs/PRODUCTION_RELEASE.md` ("Migrations after the 2026-10-27 release"), `docs/production-operations.md` ("Recent schema migrations" and the lock checklist) and the changelog's upgrade notes. For migrations that alter `Event` or `RSVP`, deploy at low traffic and outside doors-open hours, end long transactions, and consider adding `options=-c%20lock_timeout%3D5s` to the **migrator's** `DATABASE_URL` only (on Helm, through `migration.existingSecret`; that Secret must also hold `MFA_ENCRYPTION_KEY` when `migration.checkInstanceSecrets` is true).
3. Run the new release's `npm run production:check` with the production environment. It applies the server's startup refusals.
4. Take and verify a backup (`npm run db:backup`). Record the current image.
5. Run the new migrator once (Helm runs it as a hook). Then run `node scripts/verify-production-schema.mjs` and `node scripts/check-instance-secrets.mjs` in the same image and environment.
6. Replace the application. On Docker, stop and rename the old container, then start the new one. On Helm, `helm upgrade`.
7. Check liveness, authenticated readiness (and `X-Yuyu-Build`), a fresh outbox heartbeat, email delivery (**Send test email**), Redis health and the error rate. Run the forged-header check and any one-off steps in the release notes.

The December release's migrations, locks, rollback notes and one-off steps are summarised in [Operations](/deploy/operations#the-december-2026-release).

::: warning Old and new releases side by side
The previous release's outbox worker marks unknown email kinds `FAILED`. Add new kinds to `OUTBOX_KINDS_ADDED_AFTER_1_0` (`lib/outbox.ts`) so the new release requeues them once. For an upgrade whose notes forbid overlap, use `--set updateStrategy.type=Recreate --set updateStrategy.rollingUpdate=null`.
:::

**Rollback.** Reverting the image does not reverse a migration. Migrations must stay backward compatible. Once rows use new enum values (for example the `CREW` page section or the `JUDGE` grant) or new encodings (the December release's `v2.` authenticator seeds and hashed invite links), the old release cannot read them, and the rollback path is restoring the pre-upgrade backup. `docs/PRODUCTION_RELEASE.md` records these in its rollback notes.

Also configure an independent scheduler to call `POST /api/internal/outbox` every minute with `Authorization: Bearer $CRON_SECRET`, with an HTTP timeout of at least 60 s.

## Scaling notes

| Concern | Rule |
| --- | --- |
| Multiple replicas | All replicas must share one `REDIS_URL` (`rediss://`). Rate limits, the email send budget and live check-in pub/sub go through it. Without Redis, the in-process fallback reaches only tickets on the same instance |
| Database connections | Set `connection_limit` and `pool_timeout` in `DATABASE_URL`. Keep replicas (or the HPA maximum) × `connection_limit`, plus the migration job, below `max_connections` |
| Server Actions | Every replica uses the same runtime `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`, different from the image's build-only salt |
| MFA key | `MFA_ENCRYPTION_KEY` is identical on every pod and job. After rotating the Secret, restart all pods together (`kubectl rollout restart`), because `envFrom` is read only at pod start |
| Thread pool | `UV_THREADPOOL_SIZE=16` (image and chart) keeps image rendering from starving bcrypt, zlib and DNS. Heavy image jobs also take one of two slots per process (`lib/imageWork.ts`) |
| SSE proxy buffering | `GET /api/ticket/:token/events` is a long-lived `text/event-stream`. It sends `X-Accel-Buffering: no` and a heartbeat every 25 s. The proxy must not buffer it and must allow idle reads of at least 30 s. For ingress-nginx, use `nginx.ingress.kubernetes.io/proxy-buffering: "off"` and `proxy-read-timeout: "60"`. Each process holds at most 5,000 streams, 200 per address and 4 per ticket |
| Page renders | Anonymous renders are limited to 240 a minute per address. Put a caching CDN in front for launch spikes |
| Panel settings | Need nothing extra. Each request reads them from PostgreSQL |
| Outbox throughput | The **Sending rate** (panel, else `EMAIL_SEND_RATE_PER_MINUTE`, else 20 a minute) is a total for the whole instance, counted in Redis. Each pass uses one pooled SMTP login and stops after 40 s. Account email alternates with other email, and owners and their organisations take turns. See [Operations](/deploy/operations#outbox-and-sending-rate) |
| Egress | Under default-deny egress, allow the destinations listed in [Production topology](#production-topology), or use the chart's `networkPolicy`, which is on by default since chart 0.3.0 |

## Backup and restore

`npm run db:backup` and `npm run db:restore` run from a trusted operational host that has Node.js 22.12+, PostgreSQL client tools (`psql`, `pg_dump`, `pg_restore`) compatible with the server (16 or newer when `DATABASE_URL` has no `sslcert`), and `age` if archives are encrypted.

| Command | Behaviour |
| --- | --- |
| `npm run db:backup` | Loads `.env` if present (injected values win). Reads only `DATABASE_URL`, requires its TLS setting, and gives the PostgreSQL tools the same certificate verification as the app. Checks free space (database size plus 20% plus 256 MiB). Writes a compressed custom-format archive and a SHA-256 sidecar to the git-ignored `backups/` directory, owner-only, keeping the newest seven pairs |
| `BACKUP_AGE_RECIPIENT=age1... npm run db:backup` | Encrypts the archive with age (`*.dump.age`). Restore needs `BACKUP_AGE_IDENTITY_FILE`. Without a recipient the archive is written with a warning on stderr, and S3 uploads are refused (exit 1) unless `--allow-unencrypted` or `BACKUP_ALLOW_UNENCRYPTED=1` is given |
| `npm run db:backup -- --s3-bucket ... --s3-region ... --s3-endpoint ... --s3-prefix ...` | Also uploads to a dedicated private backup bucket. The credential comes from `BACKUP_S3_ACCESS_KEY_ID` and `BACKUP_S3_SECRET_ACCESS_KEY`, or the AWS SDK default chain. The endpoint must be HTTPS. Uploads request `AES256` server-side encryption by default; `--s3-server-side-encryption aws:kms` (with `--s3-kms-key-id`) uses KMS, and `none` is for stores that reject the header. Optional `--s3-force-path-style`. The old `--s3-access-key-id` and `--s3-secret-access-key` arguments still work with a warning |
| `npm run db:restore -- --file backups/<archive>.dump --production --confirm-database <name>` | Destructive. Refuses development, test and localhost targets. Takes a local safety backup first, then runs migration status and the schema check |
| `npm run db:restore -- --s3-key <prefix>/<archive>.dump <same S3 flags> --production --confirm-database <name>` | Downloads, verifies the checksum, restores, and removes the temporary copy |
| `--via-local-tunnel` | Lets a restore go through a local proxy or SSH tunnel. Development and test database names are still refused |

Run a restore drill at least quarterly. The backup fields in Super admin → Settings are display-only. They do not trigger or retain backups. Procedures: [Operations](/deploy/operations#backups-and-restore).

## Further reading

- [docs/DEPLOYMENT_DOCKER.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/DEPLOYMENT_DOCKER.md), [docs/DEPLOYMENT_STAGING.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/DEPLOYMENT_STAGING.md), [docs/DOCKERHUB_ACTIONS.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/DOCKERHUB_ACTIONS.md)
- [docs/PRODUCTION_RELEASE.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/PRODUCTION_RELEASE.md), [docs/production-operations.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/production-operations.md)
- `charts/yuyu/README.md` in the repo
- [Configuration](/reference/configuration), [Background jobs](/architecture/background-jobs), [Realtime](/architecture/realtime), [Change the schema](/guides/change-the-schema)
