# Architecture overview

Yuyu is one Next.js 16 App Router application (React 19, TypeScript) backed by PostgreSQL through Prisma 6, with Redis for distributed rate limits, the email send budget and live check-in, a private S3-compatible bucket for files, and SMTP for email. The same process serves the public site, the organiser dashboard, the super-admin area, the machine API (`/api/v1`), the mobile API (`/api/mobile/v1`) and the background email and webhook workers. There is no separate worker container. This page explains how a request travels through that process and where each concern lives, so you know which layer to change.

## Key files

| Path | Role |
| --- | --- |
| `proxy.ts` | Next.js 16 proxy (the old "middleware"): path decoding and refusals, page methods, Server Action origin check, rate limits, CSP nonce, framing, isolation and cache headers |
| `instrumentation.ts` | Node.js startup: validates the environment, installs ops-alert forwarding, starts the outbox and webhook workers, warns about a super-admin without an authenticator; `onRequestError` reports failures |
| `next.config.ts` | Standalone output, Server Action origins and body limit, proxy body limit, security headers, image optimisation off, MDX tracing |
| `app/` | Pages, layouts, route handlers (`app/api/**/route.ts`) |
| `app/actions/` | Server Actions for authenticated dashboard and account mutations |
| `lib/core/` | Mutation cores shared by Server Actions and `/api/mobile/v1` |
| `lib/auth.ts`, `lib/webSession.ts`, `lib/permissions.ts`, `lib/eventAccess.ts` | Session, server-side session records, organisation roles, per-event grants |
| `lib/validators.ts` | Zod schemas for boundary inputs |
| `lib/rateLimit.ts`, `lib/actionRateLimit.ts` | Redis-backed rate-limit buckets |
| `lib/clientIp.ts` | The client address from the trusted proxy header and `TRUSTED_PROXY_HOPS` |
| `lib/rateLimitIdentity.ts` | Verified per-user, per-station or per-mobile-token identity for the proxy's buckets |
| `lib/sameOriginGuard.ts`, `lib/boundedBody.ts` | Same-origin JSON check and bounded body reads for cookie-authenticated route handlers |
| `lib/outbox.ts`, `lib/outboxWorker.ts` | Email queue and the one-minute workers |
| `lib/env.ts` | `runtimeEnvironmentProblems`, `validateRuntimeEnvironment` and `enforceRuntimeEnvironment` (called at startup) |
| `lib/opsAlerts.ts` | Redacted operational alerts sent to the configured webhook |

## How it works

### Runtime topology

```mermaid
flowchart LR
  B["Browser"] --> P["proxy.ts"]
  M["Mobile apps"] --> P
  X["Machine API clients and AI assistants (MCP)"] --> P
  P --> RSC["Server Components and Server Actions"]
  P --> RH["Route handlers /api"]
  RSC --> CORE["lib/core"]
  RH --> CORE
  CORE --> PG[("PostgreSQL")]
  P --> R[("Redis")]
  RH --> S3[("Private S3")]
  W["Email worker (per process)"] --> PG
  W --> R
  W --> SMTP["SMTP"]
  WW["Webhook worker (per process)"] --> PG
  WW --> WH["Webhook receivers"]
```

Every replica runs the same image and starts its own workers. Database row claims make that safe, and the per-minute email allowance is shared through Redis (see [Background jobs](/architecture/background-jobs)). Production needs a shared `REDIS_URL` so rate limits, the send rate and live ticket updates span replicas.

### Startup (`instrumentation.ts`)

On the Node.js runtime, `register()` runs once per process:

1. `enforceRuntimeEnvironment()` from `lib/env.ts` checks configuration and, in production, logs every problem in one message and exits with status 1 when any is found (Next.js would otherwise cache the failed `register()` and answer 500 on every route). In production that includes HTTPS `AUTH_URL`/`NEXT_PUBLIC_BASE_URL`, a verified TLS PostgreSQL URL (`sslmode=require&sslaccept=strict` for a remote database), `rediss://`, `TRUSTED_PROXY_IP_HEADER`, and secret strength through `scripts/production-secret-rules.mjs` (no published, placeholder, predictable or duplicate secrets).
2. `installOpsAlertForwarding()`, then `announceRelaxedTransport()` (logs when production runs with transport checks relaxed) and an "Instance started" alert from `lib/opsAlerts.ts`.
3. `startOutboxWorker()` from `lib/outboxWorker.ts`, which starts the email timer and a separate webhook timer.
4. `warnIfSuperAdminHasNoAuthenticator()` from `lib/superAdminPosture.ts` (production only; never blocks start-up).

`onRequestError` forwards render, route, action and proxy failures to the alert webhook. It reports the route pattern (`context.routePath`, for example `/ticket/[token]`), never the raw request path, because paths can carry bearer tokens. Client-disconnect noise is dropped, and so is PostgreSQL's refusal of a NUL character (`isNulCharacterDatabaseError` in `lib/nulCharacterDatabase.ts`, matched on the error object, never on log text): inputs are validated with `@/lib/zod`, which refuses NUL, and a refusal that still escapes a route handler wrapped by `withApiMonitoring` or the mobile API answers 400 / `INVALID_REQUEST`.

### Request lifecycle

```text
Browser / API client
        |
        v
proxy.ts: decode path, refuse bad paths and methods, check action origin,
          rate-limit buckets, CSP nonce, Cache-Control, framing and isolation headers
        |
        +--> Server Component page  -> guards (lib/dashboardGuards.ts) -> loaders
        |
        +--> Server Action (app/actions/*) -> lib/core/* or inline logic
        |          auth -> rate limit -> Zod -> permission -> transaction -> audit -> revalidate
        |
        +--> Route handler (app/api/**)
                   machine API wrapper / mobile wrapper / public handler
                   -> origin and body checks -> rate limit -> validation -> lib/core/* or domain service -> DTO
```

### What `proxy.ts` does

The matcher runs the proxy for `/api/*`, `/search`, any request with a `next-action` header, and every other path except real static assets. Its exclusions are anchored to a path boundary (`api/`, `_next/static/`, `_next/image`, `favicon.ico`), so an organisation slug such as `apidays` is still a page. Router prefetches are not exempt. Then, in order:

1. **Decode the path.** The pathname is percent-decoded once and lower-cased, and every later decision uses that form, so no spelling of a path skips its rule. An undecodable path, a decoded path with a control character, or a query parameter with a NUL byte gets `400`.
2. **Methods.** A page answers `405` with `Allow: GET, HEAD, POST, OPTIONS` to any other method. Route handlers answer unknown methods themselves.
3. **Server Action origin.** In production a page `POST` whose `Origin` is neither the `NEXT_PUBLIC_BASE_URL` origin nor a host in `ALLOWED_ACTION_ORIGINS` on the same scheme gets `403`. A request without `Origin` is left to Next's own check.
4. **Rate limits.** A request that carries a verifiable session cookie, an unlocked station proof, or (on `/api/mobile/v1/*`) a well-formed access token gets its own per-identity bucket under a per-address `verifiedIp` ceiling (`lib/rateLimitIdentity.ts`). Forged or unverifiable credentials stay on the per-address buckets.
   - Server Actions (`POST` with `next-action`): `action`, or `actionVerified` for a verified identity.
   - Page reads (`GET`/`HEAD`, not a public file): `page` (240 a minute per address), `pageVerified` for a verified identity, `pagePrefetch` for router prefetches. Page buckets count in process when Redis is unavailable instead of failing closed.
   - `/discover` (not prefetches), `/search` and `GET /api/search`: `search`.
   - Every `/api/*` path except `/api/health`: `global`, or `globalVerified` for a verified identity, so liveness never depends on Redis.
   - Mutating `/api/auth/*` requests and `POST` to the mobile sign-in endpoints: `auth`. `GET` session polling does not.
   - Non-`GET` `/api/uploads`: `upload`.
   - `POST /api/rsvp` is not counted here: the route applies `rsvpIp` and `rsvpEmail` itself.
   - Calendar addresses (`/:org/calendar.ics`, `/:org/:event/schedule.ics`, `/:org/:event/event.ics`, `/:org/i/:id/event.ics`, `/cal/:token.ics`): matched by `calendarFeedRewrite` (`lib/calendarPaths.ts`), limited per address with `calendarFeed`, and rewritten to their route handlers under `/api/calendar/` ([Calendar feeds](/features/calendar-feeds)).
5. **API responses** get `X-Frame-Options: DENY` and return early.
6. **Pages** get a fresh nonce and a Content Security Policy with `'nonce-…' 'strict-dynamic'`, `connect-src 'self'` and `frame-ancestors 'none'`, except on `/embed/:org/:event`, whose `frame-ancestors` come from `ALLOWED_EMBED_ORIGINS`. Pages other than the embed also get `X-Frame-Options: DENY`, `Cross-Origin-Opener-Policy: same-origin` and, except public files and share images, `Cross-Origin-Resource-Policy: same-origin`.
7. **Caching.** Capability pages (`/ticket/*`, `/team/*`, `/submit/*`, `/attend/*`, `/crew/*`, `/display/*`, `/proposal/*`, `/speaker/*`, `/follow/confirm/*`, team join links, everything under `/pass/`), the unlocked venue station page (`/:org/:event/check-in`), signed-in areas, invitation, reset and verification pages, and any request carrying the session cookie get `private, no-cache, no-store`. `/sw.js` is never cached. Other pages get `no-transform`. Public files and share images keep their own cache headers.

The 429 body shape depends on the surface: `{ error: "…" }` for the web, `{ error: { code: "RATE_LIMITED", message } }` for `/api/v1`, a JSON-RPC error (`-32029`) for `/api/mcp`, the `{ ok: false, error: { code, message } }` envelope for `/api/mobile/`, and plain text for pages. All carry `Retry-After: 60` and `no-store`.

`next.config.ts` adds what the proxy cannot: a baseline `X-Frame-Options: DENY` on every path except `/embed/*`, `Referrer-Policy: no-referrer` on capability pages and on everything under `/api/ticket/:token/`, `images: { unoptimized: true }` (so `/_next/image` is off), a 7 MB proxy body limit and the 6 MB Server Action body limit.

### Client address

Every per-address limit reads the client address through `lib/clientIp.ts`. With `TRUSTED_PROXY_IP_HEADER=x-forwarded-for`, it takes the entry `TRUSTED_PROXY_HOPS` places from the right (1 to 10, default 1), the part a trusted proxy wrote. Addresses are normalised (port, brackets and zone removed, one IPv6 spelling, IPv4-mapped IPv6 as IPv4), and `rateLimitAddress` keys IPv6 clients by their /64. A missing header is `unknown`. A short chain, or anything that is not an address, shares one `invalid` identity. See [Configuration](/reference/configuration).

### Route handlers that take cookies

Public JSON route handlers read their body through `lib/boundedBody.ts` and refuse a declared or streamed body over the route's limit with `413` before rate limiting and session work (`POST /api/rsvp` 256 KiB, `/api/check-in/station` 16 KiB, `/api/feedback` 128 KiB, and the mobile API's JSON reader). Route handlers that a browser cookie can authorise (`/api/rsvp`, `/api/check-in/station`, `/api/feedback`, `/api/feedback/certificate/claim`) also call `refuseCrossSiteJsonMutation` from `lib/sameOriginGuard.ts`: a present `Sec-Fetch-Site` other than `same-origin`, or an `Origin` other than the configured public origin, is refused, and the body must be `application/json` (`415`). Native clients that send no `Origin` are unaffected.

`/api/client-errors` (browser crash reports) works differently: it answers every refusal with an empty `204`, so the endpoint never says why. It requires `isSameOriginMutation` plus its own same-page check, refuses a declared `Content-Length` over 4 KiB before its `clientError` rate limit, and reads the body with `readBoundedText` (stopping at 4 KiB) after it. `POST /api/visits` (the cookieless page visit beacon) follows the same pattern with a 2 KiB cap and its `pageView` rate limit (120 a minute per address), and also answers every request, counted or not, with the same empty `204`; its body names exactly one target, an event (`e`) or an event group page (`g`). `POST /api/form-events` (registration form steps, question keys only) does the same with a 1 KiB cap and its `formEvent` rate limit (60 a minute per address); its body names an event (`e`) or an event group (`g`). See [Analytics](/features/analytics). An inventory test in `tests/unit/same-origin-guard.test.ts` fails when a new state-changing route handler has no recorded decision.

### Analytics data

Organiser analytics are read models over rows Yuyu already keeps (registrations, check-in history, attendance replies, feedback, broadcasts), scoped to an event, group or organisation the caller has already resolved, and they return counts and times only. Three sources are captured for analytics alone:

- **Page visits**: daily totals per event page and per event group page (`EventPageDailyStat`, `EventTrafficSource`, `EventGroupPageDailyStat`, `EventGroupTrafficSource`), added to Redis by `POST /api/visits`, short-link redirects and new registrations or bookings, then moved into PostgreSQL by the scheduler.
- **Registration form use**: daily totals per event and per question key (`EventFormDailyStat`, `EventFormFieldDailyStat`), from `POST /api/form-events` and tracked `POST /api/rsvp` requests, flushed the same way; an event group's form is counted per group in `EventGroupFormDailyStat` and `EventGroupFormFieldDailyStat`, from `POST /api/form-events` with a group id and tracked group bookings.
- **Registration status history**: `RsvpStatusChange`, written by a database trigger on `RSVP`.

None of them stores a name, email, answer, cookie or client address. See [Analytics](/features/analytics) and [Background jobs](/architecture/background-jobs).

### Layers

| Layer | Lives in | Responsibility |
| --- | --- | --- |
| Edge of the app | `proxy.ts`, `next.config.ts` | Path and method refusals, action origin check, per-address and per-identity rate limits, CSP, headers, Server Action origin allowlist (`ALLOWED_ACTION_ORIGINS`), body limits |
| Pages and layouts | `app/**/page.tsx`, `layout.tsx` | Server Components; access guards; call loaders in `lib/` |
| Server Actions | `app/actions/*.ts` | Read the Auth.js session and call a core, or run the mutation inline with the same steps |
| Route handlers | `app/api/**/route.ts` | Public JSON endpoints (RSVP, feedback, search), exports, tickets, uploads, machine and mobile APIs, health, scheduler |
| Mutation cores | `lib/core/*.ts` | Business rules shared by web and mobile: validation, permission, rate limit, transaction, audit, webhook emission |
| Domain services | `lib/*.ts` | Capacity (`lib/rsvpCapacity.ts`, `lib/rsvpCore.ts`, `lib/eventPlaces.ts`), check-in commit (`lib/checkInMutations.ts`), email, storage, webhooks |
| Data | `prisma/schema.prisma`, `prisma/migrations/` | Constraints and triggers as the final integrity layer; the `rsvp_status_history` trigger records every registration status change for analytics |

The mobile API reuses the cores ([Mutation cores](/architecture/mutation-cores)). The machine API resolves the tenant from the `ApiClient` credential, calls explicit readers that map rows through DTOs, and runs its writes through the same cores with an API-client actor ([Machine API](/api/machine-api)). The MCP server wraps those same readers and writes as tools ([MCP server](/api/mcp)).

### Rendering model

- Server Components by default; `"use client"` only for browser state, effects, handlers or browser APIs.
- The root layout calls `await connection()` so Next.js waits for a real request and can attach the proxy's nonce to framework scripts. As a result, application pages are dynamically rendered. `robots.txt` is static.
- There is deliberately no root `app/loading.tsx`. A Suspense boundary at the root would stream a 200 before `notFound()` or `redirect()` run, which would break real 404s and the short-link 307.
- A dashboard `loading.tsx` may only sit below a layout that has already awaited the page's access check (`lib/dashboardGuards.ts`). See [Permissions](/architecture/permissions#dashboard-guards).

## Invariants

- **Authorisation is server-side.** Every page, action and route handler resolves the organisation from the slug or credential and checks access itself. Hidden UI is never authorisation.
- **Shared behaviour lives in `lib/core/`.** Do not fork a rule into one surface. `AGENTS.md` makes this a project rule.
- **The proxy runs for every page and classifies the decoded path.** Don't add matcher exclusions or rules that compare the raw path. `tests/unit/proxy-matcher.test.ts` pins the matcher.
- **Liveness stays dependency-free.** `/api/health` is excluded from the proxy's Redis-backed limit and returns only `ok` and `time`. `/api/health/db` (bearer `HEALTHCHECK_SECRET`) and `POST /api/internal/outbox` (bearer `CRON_SECRET`) answer a generic 404 to a wrong bearer.
- **Production rate limits fail closed.** If Redis is unavailable, `checkRateLimitById` returns "limited" in production (`lib/rateLimit.ts`, covered by `tests/unit/rate-limit-redis-outage.test.ts`). Only the page buckets opt out, with `memoryWhenUnavailable`.
- **A verified identity only chooses a bucket.** `lib/rateLimitIdentity.ts` never authorises anything, and every identity bucket sits under the per-address `verifiedIp` ceiling.
- **Never log paths or bearer values in alerts.** `instrumentation.ts` sends route patterns, and `lib/opsAlerts.ts` redacts text.
- **No root loading boundary.** Enforced by `tests/unit/dashboard-loading-boundaries.test.ts`.
- **In-process singletons go on `globalThis`.** Next.js can load a module more than once per process (Server Action and route-handler bundles). Examples under `Symbol.for(...)` keys: the ticket check-in emitter, the ticket stream registry, the ops-alert state, the local send budget, the pooled email transport scope, the image-work slots, the orphan-upload sweep state, the branding, hosting-credit and legal-page caches, the page visit and registration form counter stores, and the pending webhook emits. The workers use plain `globalThis.__yuyuOutboxWorker` and `globalThis.__yuyuWebhookPass` properties.

## Making changes

- **A new rate-limited public route:** add a bucket to the `limits` table in `lib/rateLimit.ts` if none fits, then either add a path rule in `proxy.ts` (per address, comparing the decoded `pathname`) or call `checkRateLimitById` inside the handler (custom key). Add a case to `tests/unit/proxy-rate-limits.test.ts` or `tests/unit/proxy-headers.test.ts` if you touch the proxy.
- **A new route handler that changes state:** read the body with `readBoundedJson`, call `refuseCrossSiteJsonMutation` if a cookie can authorise it, and record the decision in the inventory in `tests/unit/same-origin-guard.test.ts`.
- **A new no-store capability page:** extend `isNoStorePage` in `proxy.ts` and add a `Referrer-Policy: no-referrer` entry to `headers()` in `next.config.ts`. `tests/unit/next-config-headers.test.ts` covers the headers.
- **A new top-level route:** add its first segment to `lib/reservedSlugs.ts`, or `tests/unit/reserved-slugs.test.ts` fails, so no organisation can take the slug.
- **A new mutation:** follow [Add a Server Action](/guides/add-a-server-action). If the mobile app needs it too, write it as a core.
- **A new page:** follow [Add a page or route](/guides/add-a-page-or-route).

## Testing

| What | File |
| --- | --- |
| Proxy matcher, methods, decoding and origin | `tests/unit/proxy-matcher.test.ts`, `tests/unit/proxy-methods.test.ts`, `tests/unit/proxy-control-characters.test.ts`, `tests/unit/proxy-action-origin.test.ts` |
| Proxy limits and headers | `tests/unit/proxy-rate-limits.test.ts`, `tests/unit/proxy-page-limit.test.ts`, `tests/unit/proxy-headers.test.ts`, `tests/unit/next-config-headers.test.ts` |
| Client address and identities | `tests/unit/client-ip.test.ts`, `tests/unit/rate-limit-address.test.ts`, `tests/unit/rate-limit-identity.test.ts` |
| Route handler guards | `tests/unit/same-origin-guard.test.ts`, `tests/unit/bounded-body.test.ts` |
| Startup error reporting | `tests/unit/instrumentation-request-error.test.ts`, `tests/unit/ops-alerts.test.ts` |
| Loading boundaries | `tests/unit/dashboard-loading-boundaries.test.ts` |
| Environment validation | `tests/unit/env.test.ts` |

```bash
npm run test:unit
npm run build
npm run test:e2e:production   # headers, auth and public flows against the standalone build
```

## Further reading

- [ARCHITECTURE.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/ARCHITECTURE.md), [ROUTES.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/ROUTES.md), [SECURITY.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/SECURITY.md), [CONFIGURATION.md, "Client address behind proxies"](https://github.com/twilighty-abhi/yuyu/blob/main/docs/CONFIGURATION.md#client-address-behind-proxies)
- [Mutation cores](/architecture/mutation-cores), [Permissions](/architecture/permissions), [Background jobs](/architecture/background-jobs), [Frontend](/architecture/frontend)
- [Deployment](/reference/deployment), [Configuration](/reference/configuration)
