# Local setup

**Goal:** go from a fresh clone to a running Yuyu at `http://localhost:3000` with a signed-in user, an organisation, and super-admin access.

## Before you start

| Need | Notes |
| --- | --- |
| Node.js 22.12 or newer | `package.json` declares `"engines": { "node": ">=22.12" }`. CI runs Node 22, and the Docker image builds on `node:22-alpine` pinned by digest. Node 22.18 or newer is needed only for `npm run brand:generate` and the perf seed, which run TypeScript files directly |
| npm | The repo ships `package-lock.json`. CI uses `npm ci` |
| Docker with Compose | `docker-compose.yml` provides PostgreSQL only, published on `127.0.0.1:5432` |
| `openssl` | For generating local secrets |
| An authenticator app | Only for super-admin access (TOTP) |

Redis, SMTP and S3 are optional for local development:

| Service | Without it, locally |
| --- | --- |
| Redis | Rate limiting uses a process-local in-memory fallback, and live ticket check-in uses an in-process emitter shared through `globalThis`. Both work on a single dev server |
| SMTP | Emails are "sent" to a mock that logs a line such as `[EMAIL MOCK] Verification email queued` and never prints links |
| S3 | Uploaded assets stay in PostgreSQL as database blobs (`Asset.fileData`) |

::: tip
`local.sh` in the repo root is a macOS helper (`start | stop | restart | status`) that starts a Homebrew PostgreSQL, installs dependencies with `npm ci` when `node_modules` is missing, applies the committed migrations with `npx prisma migrate deploy` and starts the dev server. `stop` asks the dev server to exit and stops only the process listening on port 3000. The documented path below uses Docker and `npm run db:migrate`.
:::

## Steps

### 1. Clone and install

```bash
git clone https://github.com/twilighty-abhi/yuyu.git
cd yuyu
npm install            # postinstall runs `prisma generate`
```

### 2. Start PostgreSQL

```bash
docker compose up -d
docker compose ps      # wait until postgres is "healthy"
```

The Compose service runs `postgres:16-alpine` with user `yuyu`, password `yuyu_dev` and database `yuyu_dev`, stored in the `yuyu_pgdata` volume. These values already match `DATABASE_URL` in `.env.example`. The port is published on `127.0.0.1:5432` only: the password is public, so the database must not be reachable from the network your machine is on.

### 3. Create `.env`

```bash
cp .env.example .env
```

`.env` is git-ignored (`.env*` except the two example files). Never commit it.

Set these for local development:

| Variable | Local value | Why |
| --- | --- | --- |
| `DATABASE_URL` | Keep the `.env.example` value | Points at the Compose database |
| `AUTH_SECRET` | `openssl rand -base64 32` | Auth.js signing. `.env.example` leaves it blank on purpose (a value printed in a public template is not a secret), and sign-in doesn't work until you set it. The super-admin MFA proof also requires it to be at least 32 characters |
| `MFA_ENCRYPTION_KEY` | `openssl rand -base64 32` | Must decode to exactly 32 bytes. Needed to enrol TOTP, which super-admin access requires. Authenticator seeds are encrypted under a per-purpose subkey derived from it |
| `SUPER_ADMIN_EMAIL` | The email you'll sign up with | Only this verified email can open `/super-admin` |

Optional, but useful:

| Variable | When to set it |
| --- | --- |
| `AUTH_URL`, `NEXT_PUBLIC_BASE_URL` | Set both to `http://localhost:3000` for localhost-only work. Leave both unset for LAN or phone testing so Auth.js derives the host from the request. Sent emails need an absolute `NEXT_PUBLIC_BASE_URL` for links and images |
| `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` | `openssl rand -base64 32`. Not required in development, but required at runtime in production. A local `npm run build` takes it from `.env`; image builds use a separate `NEXT_BUILD_ACTION_SALT` instead ([Docker on a single host](/deploy/docker#_1-get-the-images)) |
| `CRON_SECRET`, `HEALTHCHECK_SECRET` | `openssl rand -base64 32`. Only needed if you want to call `POST /api/internal/outbox` or `GET /api/health/db` locally |
| `REDIS_URL` | Point at a Redis you run yourself (the commented example is `redis://localhost:6379`). Compose doesn't start one |
| `EMAIL_FROM`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE` | Point at a local mail catcher to read real emails. In development, SMTP without credentials is accepted |
| `EMAIL_SEND_RATE_PER_MINUTE` | Outbox emails per minute (1 to 600) when the super-admin **Sending rate** is blank. The default is 20 |
| `NEXT_DEV_ALLOWED_ORIGINS` | Comma-separated hosts allowed to load dev assets besides `127.0.0.1` (`next.config.ts`): a LAN address, or `*.trycloudflare.com` while testing on a phone through a Cloudflare quick tunnel. That wildcard matches every quick-tunnel host, not only yours, so set it only for the session that needs it |
| `S3_*` | Only when you work on storage. See [Storage and media](/features/storage-and-media) |

Generate every secret independently:

```bash
openssl rand -base64 32
```

A production server refuses to start when two of its secrets are equal, or when one is a placeholder or a value published in the repository (`scripts/production-secret-rules.mjs`), so get used to independent values locally too.

### Settings that are not for local development

Development doesn't enforce transport security, but production does (`lib/env.ts`, `npm run production:check`). Don't copy these into a local `.env` without a reason:

| Variable | What it is for |
| --- | --- |
| `DATABASE_URL` with `sslmode=require&sslaccept=strict` | Production requires a verified TLS connection to a remote database, in Prisma's spelling (add `sslcert=` for a private CA). `verify-ca` and `verify-full` are refused. Loopback hosts and Unix sockets are exempt |
| `DATABASE_TLS_ALLOW_UNVERIFIED` | `1` accepts plain `sslmode=require` for a provider whose certificate can't be verified, with a warning on every start |
| `TRUSTED_PROXY_IP_HEADER`, `TRUSTED_PROXY_HOPS` | Which header carries the client address, and with `x-forwarded-for` how many trusted proxies append to it (1 to 10, default 1). Locally there is no proxy, so requests share one rate-limit identity |
| `ALLOW_INSECURE_PRODUCTION_TESTS` | Automated tests only. With `CI=true` it turns off every transport check of a production build. A production server accepts the pair only on a GitHub Actions runner or with `ALLOW_INSECURE_PRODUCTION_TESTS_LOCALLY=1` (a local run of the production browser tests, see [Testing](/reference/testing)). `production:check` refuses it unless run with `--allow-insecure-test-mode` |
| `ALLOW_PLAINTEXT_LOCAL_SERVICES` | Single-host staging only (`compose.staging.yml`): plaintext to PostgreSQL, Redis, S3 and SMTP when their host is loopback or a single-label Compose service name |
| `GOOGLE_MOBILE_CLIENT_IDS` | The mobile apps' Google client ids. Mobile Google sign-in is off until it is set |

The full list is on [Configuration](/reference/configuration).

### 4. Apply migrations

```bash
npm run db:migrate     # prisma migrate dev
```

This applies every migration in `prisma/migrations/` to `yuyu_dev` and regenerates the Prisma client. Use `npm run db:status` to confirm nothing is pending.

### 5. Run the app

```bash
npm run dev            # prisma generate && next dev -H 127.0.0.1
```

Open `http://localhost:3000`. The development server listens on `127.0.0.1` only, so other machines on the network cannot reach it. To test from a phone on the LAN, start it with `npm run dev -- -H 0.0.0.0` and add the computer's LAN address to `NEXT_DEV_ALLOWED_ORIGINS`. `instrumentation.ts` also starts the in-process outbox worker, so queued emails are processed once a minute.

### 6. Create your first account

1. Go to `/login` and choose **Create account**. New sign-ups are allowed by default (`InstanceSetting.allowNewUserSignups` defaults to `true`). Passwords need 12 to 128 characters and at most 72 UTF-8 bytes (`lib/passwordPolicy.ts`).
2. Password accounts must verify their email before they can sign in (`lib/credentialsAuth.ts` returns `email_verification_required`). Without SMTP the verification email goes to the mock and the link is never printed, so mark the account verified in the database:

   ```bash
   docker compose exec postgres psql -U yuyu -d yuyu_dev \
     -c "UPDATE \"User\" SET \"emailVerified\" = now() WHERE email = 'you@example.com';"
   ```

   Or open `npm run db:studio`, find your row in `User` and set `emailVerified`. If you configured a mail catcher in step 3, click the link in the email instead: the verification page asks for the password you chose at sign-up before it uses the link.
3. Sign in at `/login`.

### 7. Create data

The repo has no general-purpose seed script, so create data through the UI:

1. `/dashboard/org/new`: create an organisation. Any signed-in user can, and the creator becomes its owner.
2. `/dashboard/<orgSlug>`: create an event, then use **Publish event** on its Overview tab. That sets `Event.status` and releases `EventPage.isPublished` together.
3. Open the public page at `/<orgSlug>/<eventSlug>` and register. In another browser profile, sign up a second user to test guest flows.

::: tip Large data sets
`tests/perf/seed-large-event.mts` fills an empty, disposable database (its name must contain `load` or `perf`) with one large hackathon and 20 smaller events. It's meant for query measurement. See `docs/PERFORMANCE.md`.
:::

### 8. Become super admin

1. Make sure `SUPER_ADMIN_EMAIL` in `.env` matches your account's email and `MFA_ENCRYPTION_KEY` is set. Restart `npm run dev` after editing `.env`.
2. Go to `/account/security`, choose **Set up authenticator** and enrol TOTP with your authenticator app.
3. Open `/super-admin`. You'll be redirected to `/super-admin-mfa` for a fresh TOTP code. The proof cookie lasts 10 minutes (`SUPER_ADMIN_MFA_MAX_AGE_SECONDS`), is bound to your sign-in, and is cleared when you sign out. After 5 wrong codes in a row, code entry pauses (1 minute, doubling up to 15; `lib/mfaLockout.ts`).
4. Optionally configure SMTP or Google SSO at `/super-admin/settings`. Saved settings override the `SMTP_*` and `AUTH_GOOGLE_*` environment fallbacks and apply on the next send or sign-in.

If `/super-admin` returns a 404, the signed-in email isn't verified or doesn't match `SUPER_ADMIN_EMAIL`. That's deliberate: `requireSuperAdmin()` answers with `notFound()` so the panel's existence isn't revealed.

## Checklist

- [ ] `docker compose ps` shows `postgres` healthy
- [ ] `.env` has independent values for `AUTH_SECRET` and `MFA_ENCRYPTION_KEY`, plus `SUPER_ADMIN_EMAIL`
- [ ] `npm run db:status` reports no pending migrations
- [ ] You can sign in, create an organisation and publish an event
- [ ] `/super-admin` opens after the TOTP step-up

## Verify

```bash
curl -s http://localhost:3000/api/health      # dependency-free liveness
npm run db:status
npm run lint && npx next typegen && npx tsc --noEmit && npm run test:unit
```

To run the integration suites, create a separate disposable database. Never use `yuyu_dev`:

```bash
docker compose exec postgres createdb -U yuyu yuyu_test
DATABASE_URL="postgresql://yuyu:yuyu_dev@localhost:5432/yuyu_test" npm run db:deploy
TEST_DATABASE_URL="postgresql://yuyu:yuyu_dev@localhost:5432/yuyu_test" npm run test:integration
```

Re-run the `db:deploy` line after pulling new migrations. See [Testing](/reference/testing).

## Further reading

- [docs/DEVELOPMENT.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/DEVELOPMENT.md)
- [docs/CONFIGURATION.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/CONFIGURATION.md)
- [docs/TESTING.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/TESTING.md)
- [Workflow](/start/workflow), [Troubleshooting](/reference/troubleshooting), [Auth and sessions](/architecture/auth-and-sessions)
