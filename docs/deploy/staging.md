# Staging environment

`compose.staging.yml` and `.env.staging.example` define a disposable staging stack: the application and every backing service run on one VM under Docker Compose. The maintainers use it to rehearse releases on a real hostname before production. It is a test rig, not a production topology. The authority is `docs/DEPLOYMENT_STAGING.md`.

::: warning Never use staging settings for real data
PostgreSQL, Redis, MinIO and Mailpit run without TLS on the VM's private Docker network. The template therefore sets `ALLOW_PLAINTEXT_LOCAL_SERVICES=1`. Do not copy it, or the Compose file, into a production deployment, and never set it in Kubernetes. There is no production Compose stack in the repository. See [Docker on a single host](/deploy/docker) or [Kubernetes with Helm](/deploy/kubernetes).
:::

## What the stack contains

| Service | Image or target | Exposure |
| --- | --- | --- |
| `postgres` | `postgres:16-alpine`, database `yuyu_staging`, user `yuyu` | No host port |
| `redis` | `redis:7-alpine`, append-only, password required | No host port |
| `minio` | `minio/minio:RELEASE.2025-04-22T22-12-26Z` (override with `MINIO_IMAGE`) | No host port |
| `minio-init` | `minio/mc:RELEASE.2025-04-16T18-13-26Z` (override with `MINIO_MC_IMAGE`). Creates the bucket named by `S3_BUCKET`, sets it private (`mc anonymous set none`), and creates the application's own MinIO user | One-shot |
| `mailpit` | `axllent/mailpit:v1.35.1` (override with `MAILPIT_IMAGE`) | UI on `127.0.0.1:8025` |
| `migrate` | Built from the `migrator` target. Reads `.env.staging` | One-shot |
| `app` | Built from the `runner` target. Reads `.env.staging` | `127.0.0.1:3001` mapped to container port 3000 |

The MinIO, `mc` and Mailpit images are pinned to release tags rather than `latest`. Move to a newer release deliberately through the override variables in `.env.staging`.

`app` waits for `migrate` to complete successfully, for `postgres` and `redis` to be healthy, and for `minio-init` to complete. `migrate` and `app` share `.env.staging`, so they use the same `MFA_ENCRYPTION_KEY`. Compose volumes: `postgres_data`, `redis_data`, `minio_data`. Compose files publish ports on the loopback interface only, and a unit test checks that (`tests/unit/transport-relaxations.test.ts`).

Unlike production, staging builds the images on the VM from a checkout. `app` takes `NEXT_PUBLIC_BASE_URL` as a build argument and the Server Actions key as a BuildKit secret, both from `.env.staging`.

Nginx is not part of the stack. It runs directly on the host as the TLS reverse proxy and forwards to `127.0.0.1:3001`. The maintainers' nginx block is reproduced and explained in [Reverse proxy and TLS](/deploy/reverse-proxy).

## Env file

```bash
cd /opt/yuyu-staging/app          # the maintainers' server layout
cp .env.staging.example .env.staging
chmod 600 .env.staging
```

The template lists these groups of values:

| Group | Variables |
| --- | --- |
| Database | `DATABASE_URL`, `POSTGRES_PASSWORD` |
| Redis | `REDIS_URL`, `REDIS_PASSWORD` |
| URLs | `AUTH_URL`, `NEXT_PUBLIC_BASE_URL` (placeholder `events.example.com`) |
| Secrets | `AUTH_SECRET`, `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`, `MFA_ENCRYPTION_KEY`, `CRON_SECRET`, `HEALTHCHECK_SECRET` |
| Proxy | `TRUSTED_PROXY_IP_HEADER` (`x-forwarded-for`), `TRUSTED_PROXY_HOPS` (`1`, for the one nginx in front), `ALLOWED_ACTION_ORIGINS` (empty) |
| Storage | `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT` (`http://minio:9000`), `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` (the app's own MinIO user), `S3_FORCE_PATH_STYLE`, `MINIO_ROOT_USER`, `MINIO_ROOT_PASSWORD` (used only by `minio-init`) |
| Email | `EMAIL_FROM`, `SMTP_HOST` (`mailpit`), `SMTP_PORT` (`1025`), `SMTP_SECURE`, `SMTP_ALLOW_UNAUTHENTICATED` |
| Google | `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET` (empty) |
| Staging switch | `ALLOW_PLAINTEXT_LOCAL_SERVICES` (`1`) |

Rules:

- `POSTGRES_PASSWORD` must equal the password inside `DATABASE_URL`. `REDIS_PASSWORD` must equal the password inside `REDIS_URL`.
- Generate the five secrets as described in [Configuration](/reference/configuration#secret-rules). The template's `CHANGE_ME` placeholders are on the refused list, so the server will not start until every one is replaced, and no secret may equal another or a service password.
- `S3_ACCESS_KEY_ID` must differ from `MINIO_ROOT_USER` (`minio-init` stops otherwise), and `MINIO_ROOT_PASSWORD` should differ from `S3_SECRET_ACCESS_KEY`. `minio-init` gives the app user a policy limited to object reads, writes and deletes in `S3_BUCKET`, plus listing it.
- Keep `MFA_ENCRYPTION_KEY` when you recreate the file. It decrypts the SMTP password, Google client secret and alert webhook saved in Super admin, Settings.
- `AUTH_URL` and `NEXT_PUBLIC_BASE_URL` are HTTPS in the template. Only the transport to the backing services is plaintext.
- The template sets `NODE_ENV=production`, so the app runs its production code paths.
- Do **not** add `CI=true` with `ALLOW_INSECURE_PRODUCTION_TESTS=1`. Earlier versions of the template did. See [Moving an older staging host](#moving-an-older-staging-host).

## Run it

Start infrastructure, initialise the bucket and the app user, migrate, build and start the app:

```bash
docker compose --env-file .env.staging -f compose.staging.yml up -d postgres redis minio mailpit
docker compose --env-file .env.staging -f compose.staging.yml up minio-init
docker compose --env-file .env.staging -f compose.staging.yml run --rm migrate
docker compose --env-file .env.staging -f compose.staging.yml build app
docker compose --env-file .env.staging -f compose.staging.yml up -d app
docker compose --env-file .env.staging -f compose.staging.yml ps
```

Starting `app` runs `migrate` first anyway. Running it explicitly shows the output.

Check the result. Both calls should return HTTP 200:

```bash
curl -I http://127.0.0.1:3001/api/health
curl -I https://events.example.com/api/health   # your staging hostname
```

Check that the key still decrypts the saved panel secrets:

```bash
docker compose --env-file .env.staging -f compose.staging.yml run --rm migrate node scripts/check-instance-secrets.mjs
```

Mailpit's UI is bound to loopback. Reach it through an SSH tunnel.

### Redeploy

Back up first (see the note below), then:

```bash
cd /opt/yuyu-staging/app
git pull --ff-only
docker compose --env-file .env.staging -f compose.staging.yml build app migrate
docker compose --env-file .env.staging -f compose.staging.yml run --rm migrate
docker compose --env-file .env.staging -f compose.staging.yml up -d app
docker compose --env-file .env.staging -f compose.staging.yml ps
```

::: warning db:backup refuses the staging database URL
The documentation says to take a database backup before migrating, but `npm run db:backup` requires `sslmode=require`, `verify-ca` or `verify-full` in `DATABASE_URL`, and the staging URL has none. Use plain PostgreSQL tooling against the `postgres` container instead, for example `docker compose --env-file .env.staging -f compose.staging.yml exec -T postgres pg_dump -U yuyu -Fc yuyu_staging > staging.dump` (`-T` keeps Compose from allocating a TTY, which can corrupt the binary output). That command is an example, not a repository script.
:::

## ALLOW_PLAINTEXT_LOCAL_SERVICES

`ALLOW_PLAINTEXT_LOCAL_SERVICES=1` (`scripts/transport-relaxations.mjs`) relaxes exactly one thing: PostgreSQL, Redis, the S3 endpoint and the SMTP relay may be used without TLS when their host is a loopback address or a single-label service name such as `postgres`, `redis`, `minio` or `mailpit`. Everything else stays enforced:

| Still enforced with the staging switch | |
| --- | --- |
| HTTPS `AUTH_URL` and `NEXT_PUBLIC_BASE_URL` | Yes |
| TLS to a backing service whose host has a dot in its name, or any other IP address | Yes |
| The secret rules (no placeholders, no reuse) | Yes |
| The webhook SSRF guard (`WEBHOOKS_ALLOW_PRIVATE_TARGETS` is not honoured) | Yes |
| The Redis-backed rate limiter, failing closed | Yes |
| Verified TLS to an SMTP relay on another machine saved in the panel | Yes |

The server and the preflight print a warning while it is set. It is for a single-host Compose stack only: in Kubernetes a single-label name is a Service whose pods may run on another node, and on a host whose resolver has a DNS search domain such a name could resolve to another machine.

### The CI test mode is different

`CI=true` with `ALLOW_INSECURE_PRODUCTION_TESTS=1` is the test mode of the automated production-build tests in the Quality gate ([CI/CD](/deploy/ci-cd)). It switches off every transport check, honours `WEBHOOKS_ALLOW_PRIVATE_TARGETS`, allows the in-memory Redis fallback and the published secret values. It must never be set on a server people can reach:

- `npm run production:check` refuses it unless run with `--allow-insecure-test-mode`.
- A server started with it logs an error at every start (outside a GitHub Actions runner), reports it to the alerts webhook, and shows "Insecure test mode ON" under Super admin → Monitoring.

### Moving an older staging host

From `docs/DEPLOYMENT_STAGING.md` and the changelog:

1. In `.env.staging`, replace the two lines `CI="true"` and `ALLOW_INSECURE_PRODUCTION_TESTS="1"` with `ALLOW_PLAINTEXT_LOCAL_SERVICES="1"`.
2. Add `TRUSTED_PROXY_HOPS="1"`.
3. If `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` still reuse the MinIO root credentials, give the app a new pair, run `minio-init` again, and recreate the `app` container.
4. Replace any `CHANGE_ME` or reused secret: the release refuses to start on them.

### Why this is not production

- Database, cache, storage and mail traffic is unencrypted. It is acceptable only because it stays on the VM's private Docker network.
- Mail goes to Mailpit unless you save an external relay in the panel. Mailpit accepts everything and delivers nothing.
- Everything, including data, lives on one VM with no managed backups, no point-in-time recovery and no restore drill. `db:backup` and `db:restore` do not work against it as configured.

### Email and alerts in staging

The `EMAIL_FROM` and `SMTP_*` values point at Mailpit and are only a fallback. Once SMTP is saved in Super admin, Settings, they are ignored entirely. Clear the panel's SMTP to return to Mailpit. Panel changes apply on the next send or sign-in with no restart. The app container sends email from its in-process outbox worker and posts alerts straight to the webhook, so the VM needs outbound HTTPS, plus outbound SMTP for a real relay. To test real delivery, save an external TLS relay in the panel.

## Client address in staging

The template sets `TRUSTED_PROXY_IP_HEADER="x-forwarded-for"` and `TRUSTED_PROXY_HOPS="1"`. Yuyu takes the client address from the **last** entry of that header, the one the host's nginx wrote (`lib/clientIp.ts`). The staging nginx block overwrites the header with `$remote_addr`. Appending with `$proxy_add_x_forwarded_for` would be equally safe, because entries a client sent in front are ignored. `x-real-ip` works as well. If a CDN or second proxy sits in front of nginx, follow [Reverse proxy and TLS](/deploy/reverse-proxy#what-to-set-for-each-topology). nginx already answers `TRACE` with `405`.

## Using staging to rehearse a release

Staging is the place to run the production steps that need a throwaway database: `db:deploy`, `db:verify`, `storage:migrate`, and exercising auth, permissions, RSVP capacity, upload rejection, email delivery and offline check-in sync. See the [Production checklist](/deploy/production-checklist). Staging can also verify the ticket tear and the forged-header check through your proxy. See [Reverse proxy and TLS](/deploy/reverse-proxy#verify).

## Further reading

- [Production checklist](/deploy/production-checklist), [Reverse proxy and TLS](/deploy/reverse-proxy), [CI/CD](/deploy/ci-cd)
- [Deployment](/reference/deployment#compose-files), [Configuration](/reference/configuration)
- [docs/DEPLOYMENT_STAGING.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/DEPLOYMENT_STAGING.md)
