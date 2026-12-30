# CI/CD and image publishing

The repository has five GitHub Actions workflows in `.github/workflows/` and a Dependabot configuration in `.github/dependabot.yml`. Four workflows run checks. The fifth publishes the two container images after the main check passes. None of them deploys anything or runs migrations against a server. Getting an image onto a host and migrating the database remain manual release steps. See [Docker on a single host](/deploy/docker) and [Kubernetes with Helm](/deploy/kubernetes).

## The workflows at a glance

| File | Workflow name | Triggers | Purpose |
| --- | --- | --- | --- |
| `ci.yml` | `CI` | Pull requests, pushes to `main` | Lightweight checks, the migration-order check, and a migration integrity job |
| `quality.yml` | `Quality gate` | Pull requests, pushes to `main` | The full gate: audit, migrations, tests, preflight, build, container smoke tests, browser tests |
| `codeql.yml` | `CodeQL` | Pull requests, pushes to `main`, weekly | Static analysis of the JavaScript and TypeScript code |
| `secret-scan.yml` | `Secret scan` | Pull requests | gitleaks over the pull request's commits |
| `publish-images.yml` | `Publish Docker Hub images` | `workflow_run` of `Quality gate` completing on `main` | Builds and pushes `yuyu` and `yuyu-migrator` |

Only `Quality gate` gates publishing. A green `CI` run does not trigger it.

### Hardening shared by all workflows

- **No token permissions by default.** Each workflow sets `permissions: {}` at the top, and each job asks only for what it needs (`contents: read`, plus `security-events: write` for CodeQL).
- **No stored checkout credentials.** Every `actions/checkout` step sets `persist-credentials: false`.
- **Every action is pinned to a full commit SHA**, with a comment naming the release (for example `actions/checkout@… # v4.4.0`). Update the SHA and the comment together. `tests/unit/ci-workflow-hardening.test.ts` checks the workflows.
- **Node 22.** Both check workflows use `actions/setup-node` with `node-version: 22`, matching the `node:22-alpine` images and `engines.node >=22.12` in `package.json`.
- **Superseded runs are cancelled.** `CI` and `Quality gate` group runs by pull request number (or by commit on `main`) with `cancel-in-progress: true`. A new push to a pull request cancels the previous run. Pushes to `main` are keyed by commit, so they are never cancelled, and every `main` commit still gets the complete gate that publishing waits for.

## Quality gate (`quality.yml`)

One job, `verify`, on `ubuntu-latest` with Node 22 and a 45-minute timeout (a normal run takes 10 to 17 minutes). It starts `postgres:16-alpine` (database `yuyu_ci`) and `redis:7-alpine` as service containers and sets CI-only environment values, including `ALLOW_INSECURE_PRODUCTION_TESTS=1` and `TRUSTED_PROXY_IP_HEADER=x-forwarded-for` (GitHub sets `CI=true` on its runners). The job runs these steps in order:

| Step | Command |
| --- | --- |
| Install | `npm ci` |
| Dependency audit | `npm audit --omit=dev` (fails on any production advisory) |
| Migrate | `npm run db:deploy` |
| Schema contract | `npm run db:verify` |
| Drift check | `npx prisma migrate diff --from-url "$DATABASE_URL" --to-schema-datamodel prisma/schema.prisma --exit-code` |
| Lint | `npm run lint` |
| Types | `npx next typegen && npx tsc --noEmit` |
| Unit tests | `npm run test:unit` |
| Coverage | `npm run test:coverage` |
| Integration tests | `npm run test:integration` |
| Env preflight | `npm run production:check -- --allow-insecure-test-mode` |
| Build | `npm run build` |
| Build-only salt | Derives `NEXT_BUILD_ACTION_SALT` from the repository name, and runs `npm run build` with it, as the image build does |
| Docker build | `docker build` of the `runner` target with the salt as the BuildKit secret `next_build_action_salt` and `YUYU_BUILD_SHA="$GITHUB_SHA"`. A random canary runtime key is written into `.env`, `.env.production` and `.env.production.local` and set in the build environment first |
| Container smoke test | Runs the image with host networking and `CI=true`, with the same hardening as the deployment guides (read-only root filesystem, `tmpfs` for `/tmp` and `/app/.next/cache`, `--cap-drop ALL`, `no-new-privileges`, memory and process limits), polls `/api/health` (30 retries, 2 s apart), and checks that `sharp` loads inside it and that the runtime user cannot write the application files |
| Image contents | Checks that the server reference manifest holds the build-only salt, and searches every layer of `docker save` for the canary runtime key, which must appear nowhere |
| Migration image | Builds the `migrator` target, fails if `eslint`, `typescript`, `vitest` or `@playwright/test` is inside it, and runs `npx prisma migrate status` from it against the migrated database |
| Browser tests | Installs Chromium and runs `npm run test:e2e:production`, with `TRUSTED_PROXY_IP_HEADER=cf-connecting-ip`, `WEBHOOKS_ALLOW_PRIVATE_TARGETS=1` and `SUPER_ADMIN_EMAIL=legal-pages-admin@example.test` (for `tests/e2e/legal-pages.spec.ts`) |

The test mode (`CI=true` with `ALLOW_INSECURE_PRODUCTION_TESTS=1`) is accepted only because the job runs on a GitHub Actions runner (`GITHUB_ACTIONS=true`); the same pair stops a production server anywhere else. The environment values in this workflow (`AUTH_SECRET`, `MFA_ENCRYPTION_KEY` and so on) are throwaway CI constants, not secrets. They are on the published-values list in `scripts/production-secret-rules.mjs`, so no deployment can start with them, and the two AES keys differ because the reuse rule applies in every mode. The run needs no repository secrets or variables.

The gate runs the same production preflight and schema checks you run at release time (in its test mode), so a green run is a reasonable precondition for deploying a commit.

## CI (`ci.yml`)

Two jobs, both on Node 22:

| Job | What it does |
| --- | --- |
| `quality` (15 min timeout) | `npm ci`; on pull requests, the migration-order check; `npx prisma validate`; lint; typecheck; `npm run test:unit`; `npm run build` with placeholder values; and `npm audit --omit=dev --audit-level=high` |
| `migration-integrity` (10 min timeout) | Starts `postgres:16-alpine`, then runs `npm run db:deploy` and `npm run db:verify` against it |

## CodeQL (`codeql.yml`)

Static analysis of the JavaScript and TypeScript code (`languages: javascript-typescript`, `build-mode: none`) on pushes to `main`, on pull requests and weekly. Results go to the repository's code scanning; a pull request shows new alerts in its checks.

## Secret scan (`secret-scan.yml`)

On pull requests, runs gitleaks v8.30.1, pinned by image digest, over the pull request's commits (base to head). Output is redacted, so a found value never reaches the log, and the job fails on any finding. The allowlist is `.gitleaks.toml`, read from the base branch so a pull request cannot widen it for itself. Throwaway test values go in that file or carry a `gitleaks:allow` comment.

### Migration-order check

On pull requests, `ci.yml` fetches the base branch and runs `node scripts/check-migration-order.mjs "origin/<base>"`. A new migration must sort after every migration on the base branch, and existing migrations must not be renamed or removed. `prisma migrate deploy` applies pending migrations in name order, and several migrations on `main` are dated in the future, so a migration named by `prisma migrate dev` with today's timestamp would sort before ones production has already applied. Name new migrations by hand with a timestamp after the newest existing one. `tests/unit/migration-order.test.ts` covers the rule.

## Publish Docker Hub images (`publish-images.yml`)

### When it runs

It fires when a `Quality gate` run completes on `main`. The `publish` job runs only if the triggering run:

- concluded `success`,
- was a `push` event, so pull requests never publish, and
- came from this repository's own branch, not a fork, so credentials never reach untrusted code.

A concurrency group per commit SHA stops two publishes of the same commit running at once, without cancelling one in progress. The job has a 90 minute timeout and `contents: read` only. The workflow file must be on the default branch for `workflow_run` to fire.

### What it does

1. Checks out the exact tested commit (`workflow_run.head_sha`) without persisting credentials.
2. Validates its settings: every one of `DOCKERHUB_USERNAME`, `DOCKERHUB_NAMESPACE`, `DOCKERHUB_TOKEN`, `NEXT_PUBLIC_BASE_URL` and `NEXT_BUILD_ACTION_SALT` must be non-empty. The namespace must be lowercase (`^[a-z0-9][a-z0-9_-]*$`). `NEXT_PUBLIC_BASE_URL` must be an HTTPS origin with no path or trailing slash. The salt must be valid base64 of 16, 24 or 32 bytes. A missing setting fails the job with `Missing GitHub Actions setting: <name>`.
3. Sets up QEMU and Buildx and logs in to Docker Hub.
4. Builds and pushes the `migrator` target as `<namespace>/yuyu-migrator:<tag>` for `linux/amd64` and `linux/arm64`.
5. Builds and pushes the `runner` target as `<namespace>/yuyu:<tag>` for the same platforms. It passes `NEXT_PUBLIC_BASE_URL` and `YUYU_BUILD_SHA` (the tested commit) as build arguments, the build-only salt as the BuildKit secret `next_build_action_salt` (the same for both platforms and every release, so Server Action ids stay stable), and `no-cache-filters: builder` so a changed secret is never served from a stale cache.
6. Attaches build provenance (`provenance: mode=max`) and an SBOM (`sbom: true`) to both images.
7. Writes both tags and both immutable digest references to the job summary.

The tag is `sha-<commit>-<run id>-<attempt>`. Every attempt gets a unique tag, and no `latest` tag is created. Treat a release as ready only when the whole job succeeds. If the second build fails, the first image may already exist.

### Required settings

The workflow reads repository-level Actions settings: `vars.DOCKERHUB_USERNAME`, `vars.DOCKERHUB_NAMESPACE`, `vars.NEXT_PUBLIC_BASE_URL`, `secrets.DOCKERHUB_TOKEN` and `secrets.NEXT_BUILD_ACTION_SALT`. In GitHub, open **Settings, Secrets and variables, Actions**.

| Kind | Name | Value |
| --- | --- | --- |
| Variable | `DOCKERHUB_USERNAME` | Docker Hub login that owns the token |
| Variable | `DOCKERHUB_NAMESPACE` | Account or organisation owning both repositories |
| Variable | `NEXT_PUBLIC_BASE_URL` | Production HTTPS origin, for example `https://events.example.com`, no trailing slash |
| Secret | `DOCKERHUB_TOKEN` | Token with Read and Write access to both repositories |
| Secret | `NEXT_BUILD_ACTION_SALT` | Build-only salt for the Server Action ids (`openssl rand -base64 32`), stable for the instance and never the runtime key |

::: tip Deployment environments
The `publish` job names no GitHub deployment environment, so it reads the settings above from the repository level. If you keep them in an environment instead (for example one called `dockerhub`, limited to the `main` branch, which keeps the token out of every other workflow), the job must also declare `environment: dockerhub`. The repository does not do that today. Until one of the two is set up, the publish job fails at its validation step.
:::

One-time setup on the registry side:

1. Create two repositories, `yuyu` and `yuyu-migrator`, under the same namespace. The images contain no instance secret (the Server Actions key is read at runtime), but the application image has your production hostname compiled in, so keep the repositories private unless you mean to publish them.
2. Create a read and write token for publishing, and a separate read-only token for the deployment server.

Generate the salt once (`openssl rand -base64 32`) and keep it; a new salt changes every Server Action id once, and open pages need a reload. `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` and `MFA_ENCRYPTION_KEY` belong only to the deployment environment; the workflow does not read them. If an earlier setup added a `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` secret to the repository, the simplest move is to rename it to `NEXT_BUILD_ACTION_SALT` (same value, so action ids stay the same) and give the servers a newly generated runtime key; they refuse to start while the two are equal. Production database, Redis, SMTP and S3 credentials stay on the server and never go into the build workflow. The workflow does not pass `ALLOWED_ACTION_ORIGINS` into the build; if you need it, that is a change to the Dockerfile and this workflow ([Configuration](/reference/configuration#server-action-origins)).

### Retry and rebuild

- **Re-run failed jobs** retries a failed publication.
- To rebuild after changing a variable such as `NEXT_PUBLIC_BASE_URL`, re-run a successful `Quality gate` run that was triggered by a push to `main`. Its completion triggers publishing again. Choose the intended source commit.
- A new hostname needs a new image, because the origin is compiled in.

### Server Actions key

The image is built without `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`. Next.js reads the key from the running server's environment before anything stored in the build, so the key stays in the deployment environment and never enters an image, a build cache or a registry. The build gets `NEXT_BUILD_ACTION_SALT` through a BuildKit secret mount and uses it only to derive the Server Action ids; the salt is stored in the image and is not a runtime secret. `tests/unit/server-action-key-coverage.test.ts` fails on Edge routes, inline `"use server"` closures and `.bind()` on imported actions, the cases where the build's value would still be used. Images built before this change contain the runtime key: keep them private ([Docker on a single host](/deploy/docker#_1-get-the-images)).

## Dependabot

`.github/dependabot.yml` proposes weekly version updates for four ecosystems:

| Ecosystem | Groups |
| --- | --- |
| npm (at most 5 open pull requests) | `prisma` (`prisma`, `@prisma/*`), `next` (`next`, `@next/*`, `eslint-config-next`), `react` (`react`, `react-dom` and their types), and `minor-and-patch` for minor and patch updates of everything else. A major update outside the named groups stays one pull request per package |
| GitHub Actions | One `actions` group |
| Docker (the `Dockerfile` base images) | One `base-images` group. Major Node.js versions are ignored |
| Docker Compose (`compose.staging.yml` and `docker-compose.yml`) | One `compose-images` group for the digest-pinned PostgreSQL, Redis and Mailpit images. PostgreSQL and Redis majors are ignored. MinIO's images come from variables and are updated by hand |

Dependabot pull requests go through the same `CI` and `Quality gate` runs as any other. Major upgrades (for example Prisma, React or framer-motion) need a human review of the changelogs, not only green checks. Several dependencies are pinned to exact or patch ranges on purpose (`next`, `next-auth`, `sanitize-html`, `sharp`, `jose`, `ioredis`), and `effect` is overridden to a patched version.

## Using the published images

The workflow builds and pushes. It does not contact the server. The handoff is manual:

1. Take the tags (or the pinned digest references) from the job summary.
2. Pull both images on the host, or put the tags or digests into your Helm values (`image.digest` and `migration.image.digest` take a `sha256:` digest).
3. Run the migrator, then replace the app, as in the deployment guides.

## Adapting to GHCR or another registry

The chart's defaults already point at `ghcr.io/your-org/...`, but the workflow only knows Docker Hub. To publish somewhere else, change `publish-images.yml`. The edits below are an example. The repository does not ship a GHCR variant, and you should test it on a fork first.

| Part of the workflow | Docker Hub today | For GHCR (example) |
| --- | --- | --- |
| Job permissions | `contents: read` | Add `packages: write` |
| Login action | `docker/login-action` with `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN` | Same action with `registry: ghcr.io`, <code v-pre>username: ${{ github.actor }}</code>, <code v-pre>password: ${{ secrets.GITHUB_TOKEN }}</code> |
| Tag prefix | <code v-pre>${{ env.DOCKERHUB_NAMESPACE }}/yuyu...</code> | `ghcr.io/<lowercase owner>/yuyu...` |
| Settings validation | Requires the five Docker Hub settings | Drop `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN` from the check. Keep `NEXT_PUBLIC_BASE_URL` and `NEXT_BUILD_ACTION_SALT` |
| Deployment pull credential | Read-only Docker Hub token | A GitHub token or deploy credential with `read:packages`, supplied as `imagePullSecrets` on Kubernetes |

A minimal example of the login and tag changes. Keep the actions pinned to the same commit SHAs the existing workflow uses:

```yaml
# Example only. Keep `uses:` pinned to the SHAs in publish-images.yml.
permissions:
  contents: read
  packages: write

# ...
      - name: Log in to GHCR
        uses: docker/login-action@<same SHA as publish-images.yml> # v4.8.0
        with:
          registry: ghcr.io
          username: ${{ github.actor }}
          password: ${{ secrets.GITHUB_TOKEN }}

      - name: Build and push application image
        uses: docker/build-push-action@<same SHA as publish-images.yml> # v7.4.0
        with:
          tags: ghcr.io/${{ github.repository_owner }}/yuyu:${{ env.IMAGE_TAG }}
          # keep context, target, platforms, provenance, sbom, build-args, secret-envs and no-cache-filters as they are
```

GHCR requires lowercase image names, so a mixed-case owner needs lowercasing. For any other registry, keep the same structure: log in, push both targets with one shared immutable tag, and record the digests.

Whatever registry you use, keep what the existing workflow gets right:

- publish only after a green `Quality gate` on `main` from the same repository,
- never publish from pull requests or forks,
- one immutable tag per attempt for both images, with no `latest`,
- the build-only salt as a secret mount, never a build argument, and never the runtime Server Actions key,
- actions pinned to commit SHAs and no token permissions beyond what a job needs, and
- private repositories unless you mean to publish.

## Further reading

- [Deployment](/reference/deployment#docker-hub-publishing), [Testing](/reference/testing)
- [Docker on a single host](/deploy/docker), [Kubernetes with Helm](/deploy/kubernetes), [Production checklist](/deploy/production-checklist)
- [docs/DOCKERHUB_ACTIONS.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/DOCKERHUB_ACTIONS.md)
