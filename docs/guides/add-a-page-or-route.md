# Add a page or route

## Goal

Add one of these with the right access checks:

- a **dashboard page** under `app/dashboard/[orgSlug]/...`
- a **public page** under `app/[orgSlug]/[eventSlug]/...`
- a **super-admin page** under `app/super-admin/...`
- a **route handler** (`route.ts`) under `app/api/...`

In Yuyu, pages and handlers resolve access on the server from the current database state. A URL is never proof of access, and UI visibility is never authorisation.

## Before you start

- Read [Architecture overview](/architecture/overview) (request lifecycle, `proxy.ts`) and [Permissions](/architecture/permissions).
- Read the relevant guide in `node_modules/next/dist/docs/` before using Next.js routing, caching or metadata APIs. This is Next.js 16 and `AGENTS.md` warns that it differs from older versions.
- Use Server Components by default. Add `"use client"` only for browser state, effects, event handlers or browser APIs.
- If the page mutates data, add a Server Action as well ([Add a Server Action](/guides/add-a-server-action)).

### What `proxy.ts` already does for a new page

`proxy.ts` runs for every request except `/_next/static/`, `/_next/image` and `favicon.ico`. Route handlers under `/api/` go through it too, through their own matcher entry (`/api/:path*`), but skip the page-only steps below. The exclusions are anchored, so an organisation slug such as `apidays` is still a page. For a page, without any code in your route:

- **Path checks.** Decisions are made on the path after one percent-decode and lower-casing. A path that can't be decoded or contains a control character, or a query parameter that contains a NUL byte, gets `400`.
- **Methods.** Any method other than `GET`, `HEAD`, `POST` and `OPTIONS` gets `405` with `Allow: GET, HEAD, POST, OPTIONS`.
- **Server Action origin.** In production a page `POST` whose `Origin` is neither the `NEXT_PUBLIC_BASE_URL` origin nor a host in `ALLOWED_ACTION_ORIGINS` on the same scheme gets `403` (`isAllowedActionOrigin`).
- **Rate limits.** Anonymous page renders use the per-address `page` bucket (240 a minute) and router prefetches `pagePrefetch` (1,200). A verified session or unlocked station uses `pageVerified` (1,200 per identity) under the per-address `verifiedIp` ceiling. Public files are not counted, and page buckets count in process when Redis is unavailable.
- **Headers.** A per-request CSP nonce with `connect-src 'self'` (browser code can only call this origin), `X-Frame-Options: DENY` and `frame-ancestors 'none'` (except `/embed/*`), `Cross-Origin-Opener-Policy: same-origin` (not on `/embed/*`), and `Cross-Origin-Resource-Policy: same-origin` (not on `/embed/*`, public files or share images, which stay loadable from anywhere). `next.config.ts` also sends `X-Frame-Options: DENY` on every path except `/embed/*`, so the frame protection holds even if the proxy did not run.

These are pinned by `tests/unit/proxy-matcher.test.ts`, `proxy-methods.test.ts`, `proxy-action-origin.test.ts`, `proxy-control-characters.test.ts`, `proxy-headers.test.ts`, `proxy-page-limit.test.ts` and `next-config-headers.test.ts`.

## Steps

### 1. Dashboard page

**Pick the guard.** `lib/dashboardGuards.ts` wraps the `lib/permissions.ts` checks in React `cache()`:

| Guard | Allows |
| --- | --- |
| `guardOrgDashboard(orgSlug)` | Members, or event/series collaborators |
| `guardOrgPermission(orgSlug, permission)` | A membership holding the organisation permission (or one of several), custom roles included |
| `guardEventDashboard(orgSlug, eventId)` | The event belongs to the organisation and the viewer may open its dashboard (a `JUDGE`-only grant counts) |
| `guardEventPermission(orgSlug, eventId, permission)` | Organisation permissions that cover the grant (`events.manage`, or `guests.manage` for the guest grants), or that exact `EventPermission` grant |
| `guardSeriesDashboard(orgSlug, seriesId)` | Same as event dashboard, for a series |
| `guardWebhookEndpoint(orgSlug, endpointId)` | `webhooks.manage`, endpoint belongs to the organisation |

Unknown and foreign event, series and endpoint ids become `notFound()`. An unknown organisation or a missing membership redirects to `/dashboard`, and a membership without the permission redirects to `/dashboard/:orgSlug` (`requireOrgPermission` in `lib/permissions.ts`).

**Put the guard in a layout if the segment has a `loading.tsx`.** A `loading.tsx` is a Suspense boundary around its page but not its own layout. Once its fallback streams, the status is a fixed 200, so a `notFound()` inside the page becomes a "200 with not-found UI". Real example, `app/dashboard/[orgSlug]/event/[eventId]/check-in/layout.tsx`:

```tsx
import { EventPermission } from "@prisma/client";
import { guardEventPermission } from "@/lib/dashboardGuards";

export default async function CheckInGuardLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ orgSlug: string; eventId: string }>;
}) {
  const { orgSlug, eventId } = await params;
  await guardEventPermission(orgSlug, eventId, EventPermission.CHECK_IN);
  return children;
}
```

**Keep the page's own check as well** (defence in depth). The check-in page still calls `requireOrgDashboardAccess(orgSlug)` and scopes the event query with `organisationId: organisation.id`. The webhook endpoint page calls `requireOrgPermission(orgSlug, "webhooks.manage")` and then `getWebhookEndpointDetail(organisation.id, endpointId)`, returning `notFound()` when that is null.

**Register the boundary.** `tests/unit/dashboard-loading-boundaries.test.ts` pins every `loading.tsx` under `app/`, the layout and guard that protect it, and the files it wraps. If you add a `loading.tsx`, or a page or layout under one, add an entry:

```ts
"app/dashboard/[orgSlug]/event/[eventId]/check-in": { guardLayout: "app/dashboard/[orgSlug]/event/[eventId]/check-in/layout.tsx", guard: /await guardEventPermission\(orgSlug, eventId, EventPermission\.CHECK_IN\)/, wraps: ["page.tsx"] },
```

The loading component itself is small:

```tsx
import { PageLoader } from "@/components/brand/DotLoader";

export default function Loading() {
  return <PageLoader label="Loading webhook endpoint" />;
}
```

::: danger
Do not add a root `app/loading.tsx`. It makes public pages stream a 200 before `notFound()`/`redirect()` run (`docs/DEVELOPMENT.md`).
:::

Many event dashboard features are tabs on `/dashboard/:orgSlug/event/:eventId` (`?tab=` and `?sub=`), not separate routes; see `docs/ROUTES.md`. Consider a tab before adding a segment. The tab bar navigates to `?tab=` and the server renders only the open tab's panel (an unknown `?tab=` opens Overview), so a new tab loads its own data rather than adding to every visit.

**Attendee data on organisation-wide pages.** The dashboard home and the organisation overview list every event of the viewer's organisations, but names and numbers follow the event dashboard rule per event: build the scope with `buildAttendeeScope` and filter with its helpers (`seesEventRegistrations`, `seesEventCheckIns`, `registrationRsvpWhere`, `checkInRsvpWhere`) from `lib/dashboardAttendeeScope.ts`. A plain `MEMBER` without a grant sees events without names or counts.

### 2. Public event page

Public pages resolve the organisation and event, then ask `resolvePublicEventAccess` (`lib/publicEventAccess.ts`). It checks publication, website release, invite-only lists and preview rights. Excerpt from `app/[orgSlug]/[eventSlug]/schedule/page.tsx`:

```tsx
export const metadata: Metadata = { title: "Event programme" };

export default async function EventSchedulePage({ params }: { params: Promise<{ orgSlug: string; eventSlug: string }> }) {
  const { orgSlug, eventSlug } = await params;
  const org = await prisma.organisation.findUnique({ where: { slug: orgSlug } });
  if (!org) notFound();
  const event = await prisma.event.findUnique({ where: { organisationId_slug: { organisationId: org.id, slug: eventSlug } }, /* include … */ });
  if (!event) notFound();
  const access = await resolvePublicEventAccess({ organisationId: org.id, eventId: event.id, status: event.status, privacyType: event.privacyType, websiteReleased: event.page?.isPublished ?? false });
  if (!access.allowed) notFound();
  // ...
}
```

Rules:

- Pass `websiteReleased: event.page?.isPublished`. Publication is `Event.status = PUBLISHED` **and** `EventPage.isPublished` together.
- Hidden, unreleased and uninvited all answer the same `notFound()`, so a page never confirms that a hidden event exists.
- Filter child content by `visibility: ContentVisibility.PUBLISHED`, as the programme query does.
- Pages that carry a capability in the URL (`/ticket/:token`, `/team/…`, `/:orgSlug/:eventSlug/team/:joinToken`, `/submit/…`, `/attend/…`, `/crew/…`, `/display/…`, `/proposal/…`, `/speaker/…`, `/follow/confirm/…`, everything under `/pass/`), the unlocked door station (`/:orgSlug/:eventSlug/check-in`), and the signed-in and token areas (`/dashboard`, `/account`, `/super-admin`, `/super-admin-mfa`, `/join`, `/reset-password`, `/verify-email`, `/login`) get `private, no-store` from `isNoStorePage` in `proxy.ts`, as does any request that carries the session cookie. If you add a new capability-link route, extend that function, and add a `Referrer-Policy: no-referrer` entry for it in `headers()` in `next.config.ts` so the token never leaves the page in a `Referer` header.

### 3. New top-level route or fixed child route

Organisation pages live at `/:orgSlug`, so a new first-level folder under `app/` would collide with an organisation that already uses that slug, and a static route's child paths fall through to `app/[orgSlug]/[eventSlug]`. Add every new first-level folder to `APP_ROUTE_SEGMENTS` in `lib/reservedSlugs.ts`. `tests/unit/reserved-slugs.test.ts` reads `app/` and fails until you do. `createOrganisation` and the form's availability check refuse reserved slugs; organisations that already hold one keep it.

A fixed child route under `/:orgSlug/` (like `/:orgSlug/g/:groupSlug` for event groups and `/:orgSlug/i/:instanceId` for series occurrences) shadows an event slug of the same name, so add it to `RESERVED_EVENT_SLUGS` in `lib/slug.ts`. The event form refuses it, and generated slugs get a numeric suffix.

### 4. Super-admin page

Every `app/super-admin/**/page.tsx` must call the guard itself, because layout checks don't re-run on client navigation. From `app/super-admin/settings/page.tsx`:

```tsx
import { requireSuperAdminMfa } from "@/lib/permissions";
// ...
  await requireSuperAdminMfa();
```

`tests/unit/super-admin-page-guards.test.ts` fails if any super-admin page leaves it out. The step-up proof is bound to the user, the session version and the sign-in, so signing out or "Sign out everywhere" ends it. Super-admin insights stay read-only and capped, and never load secrets, tokens, answers or message bodies. See [Super admin](/features/super-admin).

### 5. Route handler

Use a route handler for public or token-based endpoints, file downloads and APIs. Dashboard mutations should be Server Actions instead.

**Public, token-based**: validate the token shape first, then rate-limit per IP, then look it up. Return the same response for "unknown" and "malformed". From `app/api/ticket/[token]/status/route.ts`:

```ts
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ token: string }> }) {
  const token = parseTicketToken((await context.params).token);
  if (!token) return emptyTicketResponse(404);
  if (!(await checkRateLimitById("ticketStatus", `ip:${getClientIpFromHeaders(request.headers)}`))) {
    return emptyTicketResponse(429);
  }
  const ticket = await findTicketCheckIn(token);
  if (!ticket) return emptyTicketResponse(404);
  return Response.json(toTicketCheckInState(ticket), { headers: TICKET_STATE_BASE_HEADERS });
}
```

**State-changing, called from a browser**: a route handler that acts on a browser cookie (the session, the door-station proof) or is meant only for the app's own pages has none of the Server Action origin checks. Refuse a cross-site request with `refuseCrossSiteJsonMutation(request)` (`lib/sameOriginGuard.ts`) before reading the body. It answers `403` when `Sec-Fetch-Site` is present and not `same-origin`, or when `Origin` differs from the configured public origin (`NEXT_PUBLIC_BASE_URL`, else `AUTH_URL`; never a forwarded header), and `415` unless the body is declared `application/json`. Requests with neither header (the mobile apps, curl) pass. Outside production an `Origin` whose host equals the request's own `Host` also passes, which is why testing from a LAN address works. Then read the body with `readBoundedJson(request, maxBytes)` (`lib/boundedBody.ts`), which refuses a declared `Content-Length` over the cap without reading and stops a chunked body as soon as it passes the cap. From `app/api/rsvp/route.ts`:

```ts
const MAX_RSVP_BODY_BYTES = 256 * 1024;

export const POST = withApiMonitoring("POST /api/rsvp", async (request: Request) => {
  const refused = refuseCrossSiteJsonMutation(request);
  if (refused) return refused;

  // Read at most the cap, before the rate-limit counters and the session lookup.
  const read = await readBoundedJson(request, MAX_RSVP_BODY_BYTES);
  if ("tooLarge" in read) {
    return NextResponse.json({ ok: false, error: "Registration request is too large." }, { status: 413, headers: { "Cache-Control": "no-store" } });
  }
  if (!("value" in read)) {
    return NextResponse.json({ ok: false, error: "Invalid JSON." }, { status: 400 });
  }
  // ...
```

Current caps: `POST /api/rsvp` 256 KiB, `/api/check-in/station` 16 KiB, `/api/feedback` 128 KiB, `/api/client-errors` 4 KiB, `/api/visits` 2 KiB, and the mobile API's `readJsonBody` (256 KiB by default). `/api/client-errors` and `/api/visits` use only `isSameOriginMutation`, because they always answer an empty `204`.

**Record a decision for every state-changing handler.** The "inventory of state-changing route handlers" in `tests/unit/same-origin-guard.test.ts` finds every `route.ts` that exports `POST`, `PUT`, `PATCH` or `DELETE` and fails until the file is in its `DECISIONS` map: `"guarded"` (must call `refuseCrossSiteJsonMutation(request)`), `"same-origin"` (`isSameOriginMutation(request)`), `"authjs"` (the Auth.js handlers) or `"bearer-secret"` (`bearerSecretMatches(...)`, no session or `next/headers`). Handlers under `app/api/mobile/v1/` are exempt, but the same test fails if any of them imports `@/lib/auth` or `next/headers`.

**Authenticated, session-based**: call `auth()`, resolve access through the same core the matching dashboard view uses, audit exports, and give every denial the same empty response. From `app/api/exports/events/[eventId]/teams/route.ts`:

```ts
export async function GET(request: Request, context: RouteContext) {
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId) return exportNotFound();
  const { eventId } = await context.params;
  if (!eventId || eventId.length > 128) return exportNotFound();
  // ...
  const ctx = await resolveOrganiserEvent(userId, event.organisation.slug, event.id);
  if (!ctx) return exportNotFound();
  await recordAuditEvent({ action: "TEAM_LIST_EXPORTED", actorUserId: userId, /* … */ });
```

**Rate limits.** `proxy.ts` applies the per-address `"global"` bucket (300 a minute) to every `/api` path except `/api/health`. A request with a verified session, an unlocked station or a well-formed mobile access token is limited per identity instead (`"globalVerified"`, under the per-address `"verifiedIp"` ceiling; `lib/rateLimitIdentity.ts`). The proxy also applies `"search"` to `/api/search`, `"auth"` to non-`GET` `/api/auth` requests and mobile sign-in, and `"upload"` to non-`GET` `/api/uploads`. It no longer counts `POST /api/rsvp`, which applies the sign-up limits itself (`registrationRateLimit`: `rsvpIp`, `rsvpEmail`, `rsvpIpDaily`, and the mailbox's `rsvpEmailHourly` and `rsvpEmailDaily`).

Add a handler-level `checkRateLimitById(bucket, key)` for anything that is expensive or guessable. If no existing `Bucket` in `lib/rateLimit.ts` fits, add one to both the `Bucket` union and the `limits` record. Key per-address limits with `getClientIpFromHeaders(request.headers)` and never parse forwarding headers yourself: `lib/clientIp.ts` reads only the header named by `TRUSTED_PROXY_IP_HEADER` (for `X-Forwarded-For`, the entry `TRUSTED_PROXY_HOPS` places from the right), normalises the address, groups IPv6 by its /64 (`rateLimitAddress`), and gives a missing or malformed value one shared `unknown` or `invalid` identity. Key email or account limits with a hashed subject (`rateLimitSubject`), never the raw value. In production a limit fails closed when Redis is unavailable, unless the call passes `{ memoryWhenUnavailable: true }` (only the page buckets do).

**Monitoring.** Public APIs such as `app/api/search/route.ts` wrap the handler in `withApiMonitoring("GET /api/search", ...)` from `lib/apiMonitor.ts`. The machine and mobile APIs have their own wrappers; see [Extend the APIs](/guides/extend-the-apis).

### 6. Document the route

Add the route to the matching table in `docs/ROUTES.md` (public pages, dashboard, super-admin, APIs or mutation endpoints). If users will see it, update or add the help article in `content/help/` and run the help-content test.

## Checklist

- [ ] Server Component unless browser APIs are needed
- [ ] Dashboard: guard from `lib/dashboardGuards.ts` in the layout beside any `loading.tsx`, plus the page's own check
- [ ] New `loading.tsx` registered in `tests/unit/dashboard-loading-boundaries.test.ts`
- [ ] Public: `resolvePublicEventAccess` with `websiteReleased`; hidden and unknown give the same `notFound()`
- [ ] Super-admin: page calls `await requireSuperAdminMfa()` itself
- [ ] New first-level folder in `APP_ROUTE_SEGMENTS` (`lib/reservedSlugs.ts`); new fixed child of `/:orgSlug/` in `RESERVED_EVENT_SLUGS` (`lib/slug.ts`)
- [ ] Route handler: input and token shape validated, rate-limited with `getClientIpFromHeaders` or a hashed subject, tenant-scoped queries, uniform denial responses
- [ ] State-changing handler: `refuseCrossSiteJsonMutation` and a `readBoundedJson` cap, and a decision recorded in `tests/unit/same-origin-guard.test.ts`
- [ ] Capability-link pages added to `isNoStorePage` in `proxy.ts` and given `Referrer-Policy: no-referrer` in `next.config.ts`
- [ ] Exports and other sensitive reads audited without PII in metadata
- [ ] `docs/ROUTES.md` and the help centre updated

## Verify

```bash
npx vitest run tests/unit/dashboard-loading-boundaries.test.ts tests/unit/super-admin-page-guards.test.ts
npx vitest run tests/unit/reserved-slugs.test.ts tests/unit/same-origin-guard.test.ts tests/unit/bounded-body.test.ts
npx vitest run tests/unit/help-content.test.ts      # if you touched content/help
npm run lint
npx next typegen && npx tsc --noEmit
npm run build
npm run test:e2e                 # routing, auth or public-flow changes
npm run test:e2e:production      # security headers, auth, tickets, public flows
```
