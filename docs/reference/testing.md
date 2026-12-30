# Testing

Yuyu has three main automated layers (Vitest unit, Vitest against PostgreSQL, Playwright), plus two manual tools for performance measurement and help-centre screenshots. Run the narrowest layer while you work, then the full set before you open a PR. CI runs all three main layers, but runs e2e only in production mode (`test:e2e:production`).

At commit `0906edfe` there are 292 unit test files (`tests/unit/`), 126 PostgreSQL suites (`tests/integration/*.db.test.ts`) and 47 Playwright specs (`tests/e2e/*.spec.ts`). `docs/TESTING.md` lists what each suite covers.

## Test layers

| Layer | Tool | Config | Location | Command | Needs running |
| --- | --- | --- | --- | --- | --- |
| Unit | Vitest (`node` environment) | `vitest.config.mts` | `tests/unit/**/*.test.ts` | `npm run test:unit` (watch: `npm run test:unit:watch`) | Nothing |
| Coverage | Vitest + V8 | `vitest.coverage.config.mts` | Same unit files | `npm run test:coverage` | Nothing |
| Integration | Vitest | `vitest.integration.config.mts` | `tests/integration/*.db.test.ts` | `npm run test:integration` | A disposable, migrated PostgreSQL named in `TEST_DATABASE_URL` |
| E2E (dev) | Playwright, Chromium | `playwright.config.ts` | `tests/e2e/*.spec.ts` | `npm run test:e2e` | Migrated PostgreSQL in `DATABASE_URL`. The config starts or reuses `npm run dev` on `127.0.0.1:3000` |
| E2E (production) | Playwright, Chromium | `playwright.config.ts` | Same specs | `npm run build && npm run test:e2e:production` | As above, plus a full production environment (see [below](#e2e-in-production-mode)) |
| Performance | Vitest + scripts | `tests/perf/vitest.perf.config.mts` | `tests/perf/` | See `docs/PERFORMANCE.md` | A disposable seeded database in `PERF_DATABASE_URL` |
| Help screenshots | Playwright | `tests/help-screenshots/playwright.config.ts` | `tests/help-screenshots/` | `npm run help:screenshots` | `HELP_SCREENS_DATABASE_URL` (disposable, local) and `HELP_SCREENS_SEED=1` |

Every Vitest config aliases `@` to the repo root and `server-only` to `tests/helpers/server-only.ts`, an empty module. That lets tests import server modules directly.

::: tip Only one helper
`tests/helpers/` contains only that `server-only` stub. There is no shared fixture factory. Each test file seeds its own rows through Prisma with a random suffix, and removes them in `afterAll`.
:::

## Writing a unit test

Unit tests are plain Vitest files that import from `@/lib/...` or `@/app/...`. A complete example, `tests/unit/bearer-secret.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { bearerSecretMatches } from "@/lib/bearerSecret";

describe("protected-route bearer matching", () => {
  const secret = "s".repeat(32);

  it("requires one exact bearer credential", () => {
    expect(bearerSecretMatches(`Bearer ${secret}`, secret)).toBe(true);
    expect(bearerSecretMatches(`bearer\t${secret}`, secret)).toBe(true);
    expect(bearerSecretMatches(secret, secret)).toBe(false);
    expect(bearerSecretMatches(`Basic ${secret}`, secret)).toBe(false);
    expect(bearerSecretMatches(`Bearer ${secret} extra`, secret)).toBe(false);
    expect(bearerSecretMatches("Bearer short", secret)).toBe(false);
    expect(bearerSecretMatches(null, secret)).toBe(false);
    expect(bearerSecretMatches(`Bearer ${secret}`, undefined)).toBe(false);
  });
});
```

Patterns you will see in existing unit tests:

- **Environment-dependent modules.** Use `vi.stubEnv(...)`, then `vi.resetModules()` and a dynamic `import()`, as `tests/unit/rate-limit-redis-outage.test.ts` does for `@/lib/rateLimit`. Call `vi.unstubAllEnvs()` in `afterEach`.
- **Server Actions.** Mock `@/lib/auth` and `@/lib/actionRateLimit` with `vi.mock` (more than 20 unit files mock `@/lib/auth`).
- **Never use real secrets or tokens.** Use obvious placeholders such as `"s".repeat(32)`.

## Writing an integration test

Integration tests call real Server Actions and cores against PostgreSQL. They mock only the session, rate limiting, cache revalidation and side channels. Excerpt from `tests/integration/publish-event.db.test.ts`:

```ts
const identity = vi.hoisted(() => ({ id: "" }));
vi.mock("@/lib/auth", () => ({ auth: async () => (identity.id ? { user: { id: identity.id } } : null) }));
vi.mock("@/lib/actionRateLimit", () => ({ isActionRateLimited: async () => false }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const webhooks = vi.hoisted(() => ({ emit: vi.fn() }));
vi.mock("@/lib/webhooks/emit", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/webhooks/emit")>()), emitWebhookEvent: webhooks.emit }));

import { prisma } from "@/lib/db";
import { publishEvent } from "@/app/actions/event";

const suffix = randomUUID().replace(/-/g, "");
```

The file then creates an organisation, users and memberships in `beforeAll`, using `suffix` in every slug and email. It switches the caller by setting `identity.id`, and deletes the organisation and users in `afterAll` before calling `prisma.$disconnect()`. Concurrency cases run the action several times inside `Promise.all` and then assert on stored rows and on `auditEvent` counts.

Conventions:

1. Name the file `tests/integration/<area>.db.test.ts`.
2. Make every unique value (slug, email) include a random suffix. Files run one at a time against a shared database, and they must not collide with earlier runs.
3. Clean up through the cascade root (usually `organisation`) plus the users you created.
4. Assert on database state, not only on the action's return value.
5. Keep each file independent of the others and of the clock, so the suites pass in any file order (`--sequence.shuffle.files`) and at any hour. The email outbox and the webhook queue are each one queue for the whole database: a test that checks what a batch claimed calls `clearOutboxQueue()` or `clearWebhookQueue()` first (`tests/helpers/queues.ts`). Tests of rules built on the rate limiter clear `REDIS_URL` and use the in-process store. Build distinct ids from one random stem with fixed, different endings.
6. A guard against runaway work (regex backtracking, unbounded expansion, a slow encoder) measures CPU time with `cpuMs` or `cpuMsAsync` (`tests/helpers/cpuTime.ts`), not the wall clock, which also counts time a busy machine kept the process waiting. A test doing a fixed amount of heavy work sets its own timeout.

### Test database setup

`vitest.integration.config.mts` throws at startup if `TEST_DATABASE_URL` is unset. It then **overwrites `DATABASE_URL`** with that value, so no Prisma client in the run can reach your development database. Files run serially (`fileParallelism: false`) with a 20-second test timeout.

```bash
docker compose up -d
docker compose exec postgres createdb -U yuyu yuyu_test
DATABASE_URL="postgresql://yuyu:yuyu_dev@localhost:5432/yuyu_test" npm run db:deploy
TEST_DATABASE_URL="postgresql://yuyu:yuyu_dev@localhost:5432/yuyu_test" npm run test:integration
```

::: danger Disposable databases only
Never point `TEST_DATABASE_URL` at `yuyu_dev`, staging or production. The suites create and delete rows and assume nothing else is writing to the database. The suite does not migrate the database itself, so re-run `db:deploy` after you pull new migrations.
:::

## E2E tests

- Specs seed and remove their own fixtures directly through Prisma (most create a `new PrismaClient()`) against `DATABASE_URL`, the same database the server under test uses. Locally that is your dev database, so test rows appear there while a run is in progress.
- Install the browser once: `npx playwright install chromium`.
- `PLAYWRIGHT_PORT` changes the port. `PLAYWRIGHT_SERVER_COMMAND` replaces the server command. Outside CI an already-running server is reused.
- In CI, `retries` is 2 and `test.only` fails the run (`forbidOnly`).
- Most story specs use `test.describe.configure({ mode: "serial" })`.

### E2E in production mode

`npm run test:e2e:production` runs `scripts/prepare-standalone.mjs`, which copies `public/` and `.next/static` into `.next/standalone`. It then sets `PLAYWRIGHT_PRODUCTION_SERVER=1`, so Playwright starts `node .next/standalone/server.js`. Run `npm run build` first. A local `npm run build` needs no build-only salt: it takes `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` from the shell or `.env`, and the startup check that the runtime key differs from the build's value applies only to images built by the Dockerfile.

The standalone server runs with `NODE_ENV=production`, so the startup check (`enforceRuntimeEnvironment()` in `lib/env.ts`, called from `instrumentation.ts`) applies; in the CI test mode a refusal throws instead of exiting. Locally, use the same variables as the `env:` block of `.github/workflows/quality.yml`. That includes `CI=true` with `ALLOW_INSECURE_PRODUCTION_TESTS=1`, which a production server accepts only on a GitHub Actions runner, so on your own machine also set `ALLOW_INSECURE_PRODUCTION_TESTS_LOCALLY=1` for that command only (`CI=true ALLOW_INSECURE_PRODUCTION_TESTS=1 ALLOW_INSECURE_PRODUCTION_TESTS_LOCALLY=1 npm run test:e2e:production`); without it the server refuses to start and says so. Never put the three in an environment file a reachable server reads. The mode allows HTTP origins, non-TLS PostgreSQL and Redis, and the workflow's published throwaway secrets (two different AES keys, because reuse is refused in every mode). `webhooks.spec.ts` also needs `WEBHOOKS_ALLOW_PRIVATE_TARGETS=1`, and `legal-pages.spec.ts` needs `SUPER_ADMIN_EMAIL=legal-pages-admin@example.test` (it creates that super-admin with an authenticator for the run). CI sets `TRUSTED_PROXY_IP_HEADER=cf-connecting-ip` for this step so that each browser context gets its own client IP.

Use production mode for changes to security, headers, auth, tickets and public flows. Some assertions differ by mode: `teams.spec.ts` expects `no-store` only under production, because `next dev` sends its own `no-cache`.

## Guard tests (architecture rules)

These unit tests read source files or contracts and fail when a structural rule is broken. If one fails, fix the code. Don't loosen the test.

| Test (`tests/unit/`) | Rule it enforces |
| --- | --- |
| `super-admin-page-guards.test.ts` | Every `app/super-admin/**/page.tsx` contains `await requireSuperAdminMfa()` and never selects `token: true` / `tokenHash: true` |
| `dashboard-loading-boundaries.test.ts` | Pins every `loading.tsx` under `app/`, the guard its layout awaits (`lib/dashboardGuards.ts`) and the pages it wraps. A new boundary, or a page under one, fails until its access check sits above it |
| `mobile-api-contract.test.ts` | `docs/mobile-api-fixtures/*.json` validate against `docs/mobile-api.openapi.yaml`. The spec lists exactly the implemented `/api/mobile/v1` routes and methods, every `$ref` resolves, every operation has a default error, and every error code is documented |
| `frontend-boundaries.test.ts` | Bounded public and attendee collections (`take: ... + 1`, explicit selects), keyboard-named calendar controls, category-only production error logging, a same-origin static-only service worker |
| `migration-safety.test.ts` | Ordering contracts inside specific migration SQL files (backup before delete, backfill before `SET NOT NULL`, outbox rows normalised before the state CHECK) |
| `event-schedule-track-migration.test.ts` | The schedule-track migration seeds tracks from legacy locations |
| `super-admin-insights.test.ts` | `SECURITY_AUDIT_ACTIONS` (`lib/superAdminInsights.ts`) lists every audit action that a data-export `route.ts` records |
| `help-content.test.ts` | Help manifest slugs are unique and safe, the manifest matches the MDX files one to one, and every link, anchor and screenshot resolves |
| `event-capabilities.test.ts` | The dashboard permission matrix in `docs/PERMISSIONS.md` for every role and grant |
| `proxy-headers.test.ts`, `next-config-headers.test.ts`, `robots.test.ts` | `no-store`, `no-referrer`, framing and crawler rules for capability pages |
| `mobile-dto.test.ts`, `team-dto.test.ts`, `judging-dto.test.ts`, `webhooks.test.ts` | Forbidden-field regressions: DTOs never expose emails, answers or tokens |
| `help-screens-guard.test.ts` | The screenshot seed runs only with `HELP_SCREENS_SEED=1`, outside production, against a local database |
| `ci-workflow-hardening.test.ts` | Workflows pin every action to a commit SHA, grant no token permissions beyond what each job needs, and check out with `persist-credentials: false`; the CodeQL and secret-scan workflows are present and pinned; Dependabot covers npm, Actions, the Docker base image and the Compose images |
| `server-action-key-coverage.test.ts` | No Edge routes, inline `"use server"` closures or `.bind()` on imported actions: the cases where Next.js would still use the build's Server Actions value instead of the runtime key |
| `staging-compose-hardening.test.ts` | The staging stack's split environment files, the `yuyu_app` role, Redis password handling, digest pins and the `app` container's hardening |
| `dev-server-exposure.test.ts` | `npm run dev` listens on `127.0.0.1` and no quick-tunnel host is allowed by default |
| `container-image-hardening.test.ts` | Every `FROM` is pinned by digest with a readable tag, `.dockerignore` excludes everything `.gitignore` does without dropping a file the Dockerfile copies, the build takes the build-only salt and never the runtime key, and the `runner` application files stay root-owned |
| `migrator-audit-coverage.test.ts` | The Prisma CLI is a production dependency at the client's version, and the migration image installs production dependencies only, so `npm audit --omit=dev` covers it |
| `helm-chart-hardening.test.ts` | No API token in pods, a read-only root filesystem with writable `emptyDir` paths (for the migration Job too), the migration Job's own ServiceAccount, labels, keys, limits and TTL, the NetworkPolicy defaults and template (it renders `charts/yuyu/ci/` with `helm template` where Helm is installed) and digest support, and an Ingress that needs TLS |
| `migration-order.test.ts` | New migrations sort after existing ones, renames, removals, duplicate timestamps and odd names are refused, and the check runs on every pull request |
| `transport-relaxations.test.ts` | The staging template does not use the CI test mode and passes the preflight and startup check as filled in, no template or guide names a real host, the staging stack pins its images and gives the app its own MinIO user, and Compose files publish on loopback only |
| `production-check-script.test.ts` | `scripts/check-production-env.mjs` behaviour, including refusing `WEBHOOKS_ALLOW_PRIVATE_TARGETS`, the CI test mode without its flag, published and reused secrets (it scans the templates and workflows for literals missing from `PUBLISHED_SECRET_VALUES`), and the `GOOGLE_MOBILE_CLIENT_IDS` format |
| `database-tls-rules.test.ts` | The `DATABASE_URL` rules follow what Prisma does: strict TLS accepted, `verify-ca`/`verify-full` and unverified TLS refused, loopback and Unix sockets exempt, repeated parameters refused, and the libpq translation for backups |
| `reserved-slugs.test.ts` | Every first-level route under `app/` and every `public/` folder is a reserved organisation slug. Add a new top-level route to `lib/reservedSlugs.ts` |
| `same-origin-guard.test.ts` | Cookie-authenticated JSON route handlers check `Sec-Fetch-Site` and `Origin` against the configured origin, and an inventory fails when a new state-changing route handler has no recorded decision |
| `proxy-matcher.test.ts`, `proxy-methods.test.ts`, `proxy-action-origin.test.ts`, `proxy-control-characters.test.ts`, `proxy-page-limit.test.ts` | `proxy.ts` runs for every page, answers 405 to other methods, refuses foreign Server Action origins, refuses control characters, and applies the page-render limits |

`docs/TESTING.md` lists what every unit, integration and e2e suite covers.

## Regression tests from the December 2026 audit

The security and reliability fixes merged in December (pull requests #110 to #119, #127, #128 and #130) each came with tests that reproduce the problem. They are ordinary suites in the layers above. Integration files are in `tests/integration/`, unit files in `tests/unit/`.

| Area | Integration suites (`*.db.test.ts`) | Unit tests (`*.test.ts`) |
| --- | --- | --- |
| Sign-up, sign-in and sessions | `signup-enumeration`, `email-verification-password`, `google-authoritative-link`, `google-link-session`, `signin-limit-per-client`, `password-reset-confirm-limit`, `session-hygiene` | `web-session`, `known-device`, `sign-in-rate-limit`, `email-verification-action`, `mobile-google-availability` |
| Second factor, mobile tokens and instance secrets | `mfa-attempt-lockout`, `mfa-key-derivation`, `recovery-code-audit`, `mobile-refresh-reuse`, `smtp-secret-rebind`, `super-admin-posture` | `mfa-lockout`, `mfa-lockout-notice`, `super-admin-posture` |
| Request layer and client address | | `client-ip`, `proxy-matcher`, `proxy-methods`, `proxy-action-origin`, `proxy-control-characters`, `proxy-page-limit`, `reserved-slugs`, `bounded-body`, `same-origin-guard`, `ticket-stream-registry` |
| Registration | `rsvp-registration-integrity`, `rsvp-hidden-event`, `discover-popularity`, `group-pass-waitlist-order` | `mailbox-key`, `group-pass-action-limits` |
| Door check-in and passes | `check-in-station-hardening`, `group-booking-door-locks`, `group-booking-concurrency`, `group-pass-main-entry-race`, `offline-sync-cost` | |
| Organisations, dashboards and invitations | `access-after-removal`, `member-invite-cleanup`, `collaborator-stale-invites`, `org-invite-token-hash`, `dashboard-member-scope`, `dashboard-member-guest-data`, `audit-transactions`, `account-export-bookings` | `dashboard-attendee-scope`, `invite-acceptance-action`, `event-dashboard-active-tab` |
| Hackathons and series | `judging-conflict-guest-email`, `hackathon-entrant-lock`, `judging-audit`, `team-changes-after-event`, `series-schedule` | `recurrence-timezone` |
| Email, webhooks and alerts | `outbox-fairness`, `webhook-fairness`, `broadcast-idempotency` | `email-attendee-names` |
| Feedback, uploads and images | `feedback-audience`, `feedback-certificates`, `upload-cleanup`, `clear-invalid-upload-urls` | `upload-url`, `upload-cleanup`, `image-work`, `share-card-render`, `event-website-stored-links` |
| Configuration and supply chain | | `database-tls-rules`, `transport-relaxations`, `db-backup-hardening`, `ci-workflow-hardening`, `container-image-hardening`, `helm-chart-hardening`, `migrator-audit-coverage`, `migration-order` |

Some of these read source files rather than run code (the workflow, Dockerfile, chart, migration-order and slug tests), so they are listed as guard tests above too. Treat a failure the same way: fix the change, not the test.

## Tests added after the audit release

Later changes merged in December 2026 came with their own suites (the analytics suites are described on [Analytics](/features/analytics)):

| Area | Integration suites (`*.db.test.ts`) | Unit tests (`*.test.ts`) | E2E (`*.spec.ts`) |
| --- | --- | --- | --- |
| Registering children | `parent-child-registration`, `family-units`, `group-booking-children` (was `group-booking-others`) | `child-registration`, `family-text` | `parent-child-registration`, `group-booking-children` |
| Event-group short links | `group-short-links` | `short-link-actions`, `short-link-resolve` | |
| Phone numbers | `group-passes` (guardian phones from several countries) | `phone` | `phone-country-code` |
| Mobile device token | `signin-limit-per-client`, `mobile-google-device-token` | `known-device`, `mobile-api-contract` | |
| NUL characters | `nul-character-input` | `nul-character` | |
| Judging aggregate cache | `judging-aggregate-cache`, `mobile-teams-judging` | `judging-cache` | |
| Certificate mail turns | `feedback-certificate-mail-organisation` | `feedback` | |
| Startup configuration and licence | | `env`, `production-check-script`, `source-code-link`, `legal-pages`, `hosting-credit-render` | `legal-pages` |
| Event header day | | `event-relative-day` | |
| Long text on pages | | `button-classes` | |
| Event analytics | `event-analytics`, `event-analytics-timing`, `event-analytics-benchmarks`, `feedback-insights` | `event-analytics-depth`, `event-dashboard-overview-metrics`, `event-analytics-timing`, `event-analytics-benchmarks` | `event-analytics-insights` |
| Door operations and Live now | `event-analytics-door` | `event-analytics-door`, `event-analytics-live-route` | `door-analytics-live` |
| Registration status history | `rsvp-status-history` | `rsvp-status-history` | `rsvp-status-history` |
| Organisation analytics | `org-analytics` | `org-analytics`, `org-analytics-filters`, `org-analytics-groupers`, `dashboard-loading-boundaries` | `org-analytics`, `dashboard-not-found` |
| Page visits | `page-analytics`, `page-analytics-redis` (skipped without `REDIS_URL`) | `page-analytics`, `short-link-resolve`, `same-origin-guard`, `privacy-policy` | `page-visits` (now also speaker and session pages) |
| Event group page visits and analytics | `group-page-analytics`, `event-group-analytics` | `page-analytics`, `group-booking-visit-credit`, `short-link-resolve`, `event-group-analytics` | `group-page-visits`, `group-analytics` |
| Registration form funnel | `form-analytics`, `form-analytics-redis` (skipped without `REDIS_URL`) | `form-analytics`, `form-funnel-tracker`, `form-analytics-read`, `same-origin-guard` | `form-funnel` |
| Event group registration form | `group-form-analytics` | `form-analytics` (group body, built-in codes, children as one, booking outcomes), `form-funnel-tracker` (group storage keys), `privacy-policy` | `group-form-funnel` |
| Broadcast reach | `broadcast-delivery-counts` | `outbox-broadcast-delivery-counts`, `broadcast-links`, `instance-admin-actions` | `broadcast-reach` |
| Super-admin Adoption | `feature-adoption` | `super-admin-page-guards` | `legal-pages` (opens Adoption as the super-admin) |
| Registration dialog after the last place | | `registration-dialog` | `redesign-journeys` (tightened) |
| Guest answer filter, Zod in the browser | | `saved-views`, `zod-browser-jitless` | `guest-answer-filter` |

The 2027 roadmap release came with these suites (the API, assistant and integration suites follow in their own table):

| Area | Integration suites (`*.db.test.ts`) | Unit tests (`*.test.ts`) | E2E (`*.spec.ts`) |
| --- | --- | --- | --- |
| Organisation email templates and the agent reference | `email-templates` | `email-templates`, `email-template-senders`, `agent-email-template-guide` | `email-templates` |
| Unsubscribe and email preferences | `email-preferences`, `email-preferences-ui` | `email-categories`, `email-unsubscribe-token`, `email-unsubscribe-route`, `email-unsubscribe-senders`, `email-unsubscribe-templates`, `outbox-email-preferences`, `email-preferences-page` | `email-preferences`, `email-unsubscribe` |
| Bounces and complaints | `email-bounces`, `email-bounce-mailbox`, `email-provider-events` | `email-bounce-classification`, `outbox-email-bounces`, `email-verp`, `email-bounce-reports`, `bounce-mailbox-poll`, `bounce-mailbox-actions`, `email-provider-events`, `email-provider-events-route`, `email-provider-webhook-actions`, `email-suppression-actions` | `email-bounces` |
| Personal data registry | `personal-data-registry`, `account-export-bookings`, `group-personal-data` | `personal-data-registry`, `account-data-export` | |
| Account deletion, email change, guests' data | `account-deletion`, `account-email-change`, `guest-data` | `account-lifecycle-mail`, `guest-data` | `account-deletion`, `guest-data` |
| Retention policies | `retention-policies` | `retention-policy`, `retention-notice-email`, `retention` | `retention-policies` |
| Structured data | `structured-data` | `structured-data` | `event-structured-data` |
| Calendar feeds | `calendar-feeds`, `calendar-feed-recovery` | `calendar-feeds`, `proxy-calendar-feeds`, `ticket-calendar-route` | `calendar-feeds` |
| Followers | `organisation-followers` | `followers`, `email-unsubscribe-route` | `org-followers` |
| Share kits | `share-kits` | `share-kits`, `share-kit-routes` | `share-kits` |
| Personal agenda | `agenda` | `agenda`, `agenda-rate-limit` | `personal-agenda` |
| Session check-in | `session-check-in`, `check-in-lists`, `check-in-lists-mobile` | `session-check-in`, `mobile-check-in-lists-dto` | `session-check-in` |
| Now and next screen | `now-screen` | `now-screen`, `kiosk-path` | `now-screen` |
| Call for speakers | `speaker-call`, `proposal-review`, `proposal-decisions` | `speaker-call`, `proposal-review`, `proposal-decisions` | `speaker-call`, `proposal-review`, `proposal-decisions` |
| Speaker portal | `speaker-portal` | `speaker-portal`, `speaker-portal-actions`, `speaker-portal-routes` | `speaker-portal` |
| Permission catalogue and custom roles | `permission-catalogue`, `custom-roles` | `permission-catalogue` (also fails on a new direct role comparison), `custom-roles` | `custom-roles` |
| On-the-spot registration | `standalone-walk-ins` | `standalone-walk-ins` | `standalone-walk-ins` |
| Shared badge designs and bulk printing | `badge-designs`, `badge-prints` | `badge-design`, `badge-print` | `badge-designs`, `bulk-badge-print` |
| Wallet passes and live updates | `wallet-passes`, `wallet-pass-updates` | `wallet-passes`, `wallet-pass-updates`, `wallet-email`, `wallet-test-certificates` | `wallet-passes` |
| Push notifications | `push-notifications`, `push-mobile` | `push-notifications`, `push-app-channels` | `push-notifications`, `push-app-settings` |
| Volunteer shifts | `crew-shifts` | `crew-shifts` | `volunteer-shifts` |
| Sponsor portal, staff passes, leads and report | `sponsor-portal`, `sponsor-staff`, `sponsor-leads`, `sponsor-report` | `sponsor-portal`, `sponsor-portal-routes`, `sponsor-staff`, `sponsor-leads`, `sponsor-report` | `sponsor-portal`, `sponsor-staff`, `sponsor-leads`, `sponsor-report` |

The API, assistant and integration features of the 2027 roadmap came with these suites:

| Area | Integration suites (`*.db.test.ts`) | Unit tests (`*.test.ts`) | E2E (`*.spec.ts`) |
| --- | --- | --- | --- |
| Machine API reads | `api-v1-reads`, `api-v1-reads-people` | `api-v1-contract`, `api-registrations`, `api-feedback-summary` | `api-access-scopes` |
| Machine API writes and the API-client actor | `api-v1-writes`, `core-api-actor` | `api-v1-writes`, `api-v1-contract` | `api-access-scopes` |
| MCP server and tools | `mcp-server`, `mcp-write-tools` | `mcp-server`, `mcp-handler-failures`, `mcp-write-tools`, `mcp-write-tool-calls` | `mcp-settings`, `mcp-write-tools` |
| MCP OAuth | `mcp-oauth` | `mcp-oauth`, `mcp-oauth-authorize-page` | `mcp-oauth` |
| Integrations, Google Sheets, Notion | `integrations`, `google-sheets-sync`, `notion-integration` | `integrations-framework`, `google-sheets-sync`, `notion-integration` | `integrations`, `google-sheets-sync` (runs in the `instance-settings` project) |

The organisation analytics tab timing is measured by `tests/perf/org-analytics.perf.ts` against a seeded `PERF_DATABASE_URL` (see "Organisation analytics" in `docs/PERFORMANCE.md`); like the other perf files it is not part of the unit or integration suites.

## Flaky tests

- In December 2026 (pull request #140) the suites were run repeatedly in default and shuffled file order, under a fake clock at day boundaries and under heavy load, and each failure was traced to its cause: shared queues between files, a credential id collision, mock state leaking between tests, wall-clock bounds on CPU-heavy guards and Redis-backed limiter tests. One cause was a product bug: a webhook delivery pass could claim every due row instead of 25 (see [Background jobs](/architecture/background-jobs)). The conventions above came out of it.

- `tests/integration/daily-check-in-mobile.db.test.ts` used to fail at certain hours of the day. Pull request #127 anchored it on UTC days, so it passes at any hour.
- If a suite fails once and passes on a re-run, re-run it on its own before investigating, and treat a repeatable failure as real.
- In CI, Playwright retries a failed spec twice (`retries: 2`), and integration files never run in parallel (`fileParallelism: false`), which keeps shared-database suites apart.

## What CI runs

Two workflows run on every pull request and on pushes to `main`. Both use Node 22, pin every action to a commit SHA, and cancel superseded pull-request runs.

| Workflow | Job | Steps |
| --- | --- | --- |
| `.github/workflows/ci.yml` | `quality` | `npm ci`, the migration-order check (pull requests only), `npx prisma validate`, `npm run lint`, `npx next typegen && npx tsc --noEmit`, `npm run test:unit`, `npm run build`, `npm audit --omit=dev --audit-level=high` |
| `.github/workflows/ci.yml` | `migration-integrity` | Postgres 16 service, then `npm run db:deploy`, `npm run db:verify` |
| `.github/workflows/quality.yml` (Quality gate) | `verify` | Postgres 16 and Redis 7 services, then `npm audit --omit=dev`, `db:deploy`, `db:verify`, a drift check (`prisma migrate diff ... --exit-code`), lint, typecheck, unit, coverage, integration, `production:check -- --allow-insecure-test-mode`, build, `docker build`, a check that the image's server reference manifest holds the build-only salt and that a canary runtime key appears in no layer, a standalone-container smoke test started with the deployment hardening flags (`/api/health`, `require('sharp')`, and the runtime user cannot write the application files), a migration-image build and smoke test (no development packages, `prisma migrate status`), then `test:e2e:production` |

`.github/workflows/codeql.yml` (CodeQL, JavaScript and TypeScript, on pull requests, pushes to `main` and weekly) and `.github/workflows/secret-scan.yml` (gitleaks over a pull request's commits, failing on any finding; allowlist `.gitleaks.toml` read from the base branch) run beside them ([CI/CD](/deploy/ci-cd)). `.github/workflows/publish-images.yml` runs only after a successful Quality gate on a push to `main` (see [Deployment](/reference/deployment)).

Coverage thresholds in `vitest.coverage.config.mts` are a ratchet (statements 43, branches 38, functions 49, lines 46). Raise them as coverage grows. Never lower them to make a change pass.

## Before you open a PR

```bash
npm run lint
npx next typegen && npx tsc --noEmit
npm run test:unit
TEST_DATABASE_URL=... npm run test:integration
npm run build
npm run test:e2e:production        # security, headers, auth, tickets, public flows
```

For schema or production-config changes, also run `npm run db:status`, `npm run db:verify` and `npm run production:check`. Write any test reports to `test-reports/`, which is git-ignored.

## Further reading

- [docs/TESTING.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/TESTING.md)
- [docs/PERFORMANCE.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/PERFORMANCE.md)
- [Workflow](/start/workflow) and [Local setup](/start/local-setup)
- [Mobile API](/api/mobile-api) for the contract test
- [Security checklist](/reference/security-checklist)
