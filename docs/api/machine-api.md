# Machine API

`/api/v1` is Yuyu's tenant-bound, machine-to-machine REST API. Every API client belongs to exactly one organisation, holds explicit scopes, and authenticates with a bearer credential. It offers reads (events, series, the published programme, teams, feedback totals, registrations with optional personal data, and a check-in change feed) and, since roadmap item 7.1, a small set of writes that run through the same `lib/core` mutations as the dashboard. It is an application contract with explicit DTOs, not a generic database API. For user-authenticated access (the mobile apps), see [Mobile API](/api/mobile-api). For push notifications, see [Webhooks](/api/webhooks). AI assistants reach the same reads and writes through the [MCP server](/api/mcp).

## Key files

| Path | Role |
| --- | --- |
| `app/api/v1/**/route.ts` | Thin route handlers, one per path (table under [Endpoints](#endpoints)) |
| `lib/api/v1/handler.ts` | `handleMachineApiRequest`: authenticate, check scope, rate limit, then run the operation |
| `lib/api/v1/writes.ts` | `handleMachineApiWrite` (bounded body, `Idempotency-Key`) and one function per write, each calling a core with an API-client actor |
| `lib/api/v1/idempotency.ts`, `idempotencyKey.ts` | `performIdempotentWrite` and `runIdempotentWrite` over `ApiIdempotencyKey`; key parsing and request fingerprints |
| `lib/api/v1/writeResults.ts` | `WRITE_ERROR_STATUS`, `classifyCoreFailure` (core refusal to API error), `BUSY_RETRY_AFTER_SECONDS` |
| `lib/api/v1/limiter.ts` | `machineApiLimiterFor`: which bucket a request counts against |
| `lib/api/v1/clientKey.ts` | `apiClientRateLimitKey`: the hashed per-client rate-limit subject, shared by the route and the core |
| `lib/api/v1/credentialSecret.ts` | Token format, generation, parsing, SHA-256 digest |
| `lib/api/v1/credentials.ts` | `authenticateApiCredential`, throttled `touchApiCredential` |
| `lib/api/v1/scopes.ts` | `API_SCOPES`, `API_SCOPE_DESCRIPTIONS`, `API_WRITE_SCOPES`, `API_PERSONAL_DATA_SCOPES` |
| `lib/api/v1/schemas.ts` | Strict query, body and response schemas, `API_ERROR_CODES` |
| `lib/api/v1/events.ts`, `series.ts`, `programme.ts`, `teams.ts`, `feedback.ts`, `registrations.ts`, `checkIns.ts`, `registrationCounts.ts` | Tenant-scoped readers with explicit selects |
| `lib/api/v1/registrationDto.ts`, `feedbackSummary.ts`, `checkInFeed.ts` | Pure helpers: include scopes, display names and answers; feedback totals; feed positions |
| `lib/api/v1/pagination.ts` | Opaque cursors: keyset, display order and feed |
| `lib/api/v1/errors.ts` | `apiError`, `apiErrorBody` and the default message per code |
| `lib/core/actor.ts` | `CoreActor`: the user and API-client actors the core mutations accept ([Mutation cores](/architecture/mutation-cores#actors-people-and-api-clients)) |
| `lib/apiMonitor.ts` | `withApiMonitoring`, which turns an unhandled exception on `/api/v1/` into `INTERNAL_ERROR` |
| `app/actions/api-clients.ts` | Owner-only Server Actions for clients, scopes and credentials |
| `components/api-clients/ApiDeveloperReference.tsx` | The reference shown on the API access page, including the current limits (`MACHINE_API_LIMITS` in `lib/rateLimit.ts`) |
| `docs/api-v1.openapi.yaml`, `docs/api-v1-fixtures/` | The machine-readable contract (version 1.3.0) and example responses |

## Base URL and conventions

- Base URL: the instance origin plus `/api/v1`, for example `https://yuyu.example/api/v1`.
- JSON responses. Every response, including errors, carries `Cache-Control: no-store`.
- Timestamps are ISO-8601 UTC strings. Event times come with an IANA `timezone`.
- Unknown query parameters are rejected with `400 INVALID_REQUEST`, because the query schemas are `.strict()`. This also means a caller-supplied organisation id is refused, not ignored.
- The proxy answers a few malformed requests before the API sees them, with a plain-text `400 Bad request.` rather than the JSON error: a query value containing a NUL byte, and a path containing a control character or one that cannot be percent-decoded.
- Route handlers answer `405` to methods they do not export.
- The API is bearer-only. It reads no cookies, so the same-origin guard of the website's cookie routes does not apply, and server-side callers send no `Origin` header.
- The contract is `docs/api-v1.openapi.yaml`. `tests/unit/api-v1-contract.test.ts` checks the fixtures against the spec and the routes' Zod schemas, that the spec lists exactly the implemented routes and methods, that every write (and nothing else) asks for an `Idempotency-Key`, and that every error code is documented. Versions so far: 1.1.0 added the reads without personal data and two `Event` fields, 1.2.0 the reads with personal data, 1.3.0 the writes.

## Authentication

### Getting a credential

1. An organisation **owner** opens `/dashboard/:orgSlug/settings/api`. The page and the Server Actions need the catalogue permission `api.manage`, which is owner-only and cannot be given to a custom role (`canManageApiAccess`), and the actions also require a recent sign-in (`hasRecentAuthentication`).
2. Create a client with a name, scopes and a first credential (optionally with an expiry in the future). The raw token is shown **once**.
3. Only the SHA-256 digest of the secret part is stored (`ApiCredential.secretHash`).

Token format (`lib/api/v1/credentialSecret.ts`):

```text
yuyu_v1_<credentialId>.<secret>
```

`credentialId` is `cr` followed by 32 hex characters. `secret` is 32 random bytes in base64url (43 characters). The parser accepts only `/^yuyu_v1_([a-z0-9]+)\.([A-Za-z0-9_-]{43})$/`.

### Header

```http
GET /api/v1/events HTTP/1.1
Host: yuyu.example
Authorization: Bearer yuyu_v1_cr0123456789abcdef0123456789abcdef.<43-character secret>
```

The scheme name is case-insensitive. Invalid, unknown, expired, revoked and disabled credentials all get the same `401 INVALID_CREDENTIAL` with `WWW-Authenticate: Bearer realm="Yuyu API"`.

A well-formed credential whose id exists but whose secret is wrong (a mistyped, truncated or leaked value) gets the same `401`. Each one counts against the credential's `apiCredentialFailure` bucket (`lib/api/v1/credentials.ts`), and the first in each hour is audited as `API_CREDENTIAL_AUTH_FAILED` with the organisation, the credential and its client id only (never the presented value or the caller's address); the action is listed on the super-admin Security page. The right secret is never refused because of earlier failures: the id travels inside the token, so a lockout would let anyone holding an old or partial token shut a working client out. Malformed values and unknown ids are refused before any lookup and are not counted. The same applies to API credentials presented to [`POST /api/mcp`](/api/mcp).

### Rotation

Rotation needs no downtime. Create a second credential on the same client, deploy it to the consumer, verify it, then revoke the old one. Disabling the client (`ApiClientStatus.DISABLED`) rejects all of its credentials immediately. Store credentials in a secrets manager, never in URLs, source control, logs or analytics.

## Scopes

Scopes are stored as plain strings on `ApiClientScope`, so a new scope needs no migration, and a stored value the running release does not know grants nothing. The settings page lists them in `API_SCOPES` order with the one-line description from `API_SCOPE_DESCRIPTIONS`.

| Scope | Grants | Personal data |
| --- | --- | --- |
| `events:read` | One-off event metadata for the client's organisation, in every status | No |
| `participants:read` | The minimal confirmed-participant roster of one event | Yes |
| `participants:attendance:read` | With `participants:read` or `registrations:read`: attendance filters and fields | Yes |
| `series:read` | Recurring series and their dates | No |
| `programme:read` | Published sessions and speakers, as on the event website | Yes (published speaker profiles) |
| `teams:read` | Team names, status and size, no member details | Yes (team names can identify people) |
| `feedback:read` | Feedback totals per question, never written answers | No |
| `registrations:read` | Registrations in every status, with display names | Yes |
| `participants:contact:read` | With `registrations:read`: `include=contact` (email, a child's parent) | Yes |
| `participants:answers:read` | The registration questions, and with `registrations:read` `include=answers` | Yes |
| `checkins:read` | The check-in change feed | Yes |
| `mcp:use` | Connecting an AI assistant to `POST /api/mcp`. Grants no `/api/v1` route and no data by itself ([MCP server](/api/mcp)) | No |
| `email_templates:read` | MCP only: read email templates and drafts, check a template. No `/api/v1` route | No |
| `registrations:write` | Register people for an event | Changes data |
| `registrations:manage` | Approve, decline, promote from the waitlist and cancel registrations | Changes data |
| `checkins:write` | Check registrations in and undo check-ins | Changes data |
| `events:write` | Create draft events and edit drafts | Changes data |
| `events:publish` | Publish an event | Changes data |
| `email_templates:write` | MCP only: save an email template draft for review. Never changes the emails Yuyu sends | Changes data |

- The "Personal data" column is `API_PERSONAL_DATA_SCOPES`. Each of those scopes is listed as a disclosure in the personal data registry (`lib/personalData/registry.ts`), and `tests/unit/personal-data-registry.test.ts` keeps the two lists in step.
- `API_WRITE_SCOPES` lists the six write scopes. Each one is checked twice: by the write route and again by the core mutation for an API-client actor (`missingScope` and `actorMayAct` in `lib/core/actor.ts`).
- `participants:attendance:read` does not grant roster access by itself. Filtering by attendance discloses who has checked in, so it needs the scope even when no timestamp is returned (`requestsParticipantAttendance`).
- No scope returns a ticket, check-in, certificate, pass or other link token, and none will.

## Endpoints

Built from `app/api/v1/**/route.ts`.

### Reads

| Method | Path | Scope | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/v1/events?limit=&cursor=` | `events:read` | The organisation's one-off events, newest created first |
| `GET` | `/api/v1/events/:eventId` | `events:read` | One event. Missing and cross-organisation ids get the same `404` |
| `GET` | `/api/v1/events/:eventId/participants?limit=&cursor=&attendance=&include=` | `participants:read` (plus `participants:attendance:read` for attendance) | Confirmed participants, newest first |
| `GET` | `/api/v1/series?limit=&cursor=` | `series:read` | Recurring series, newest first, every status |
| `GET` | `/api/v1/series/:seriesId` | `series:read` | One series |
| `GET` | `/api/v1/series/:seriesId/dates?limit=&cursor=&from=&to=` | `series:read` | A series' dates, earliest first. `from` is inclusive, `to` exclusive, both on the start time |
| `GET` | `/api/v1/events/:eventId/sessions?limit=&cursor=` | `programme:read` | Published sessions, by start time then id |
| `GET` | `/api/v1/events/:eventId/speakers?limit=&cursor=` | `programme:read` | Published speakers, in the organiser's order |
| `GET` | `/api/v1/events/:eventId/teams?limit=&cursor=&status=` | `teams:read` | Teams of a team-registration event, newest first. An individual event answers an empty list |
| `GET` | `/api/v1/events/:eventId/feedback` | `feedback:read` | Feedback totals per question |
| `GET` | `/api/v1/events/:eventId/registrations?limit=&cursor=&status=&include=` | `registrations:read` (plus one scope per `include` part) | Registrations in every status, newest first |
| `GET` | `/api/v1/events/:eventId/registrations/:registrationId?include=` | `registrations:read` | One registration |
| `GET` | `/api/v1/events/:eventId/registration-fields` | `participants:answers:read` | The event's registration questions, in form order |
| `GET` | `/api/v1/events/:eventId/check-ins?limit=&cursor=` or `?since=` | `checkins:read` | Check-in changes since a cursor |

### Event fields

Field lists come from `eventDtoSchema` in `lib/api/v1/schemas.ts`. The values are illustrative.

```json
{
  "data": {
    "id": "cmevent123",
    "title": "Community Meetup",
    "slug": "community-meetup",
    "description": "",
    "tags": ["meetup"],
    "coverImageUrl": null,
    "startDateTime": "2030-01-01T17:00:00.000Z",
    "endDateTime": "2030-01-01T19:00:00.000Z",
    "timezone": "Europe/London",
    "location": "Town Hall",
    "mapLinkUrl": null,
    "isOnline": false,
    "capacity": 120,
    "status": "PUBLISHED",
    "privacyType": "PUBLIC",
    "registrationMode": "INDIVIDUAL",
    "eventGroup": null,
    "createdAt": "2029-12-01T09:00:00.000Z"
  }
}
```

`status` is `DRAFT`, `PUBLISHED`, `HIDDEN` or `CANCELLED`. `privacyType` is `PUBLIC`, `HIDDEN_LINK`, `APPROVAL_REQUIRED` or `INVITE_ONLY`. `registrationMode` is `INDIVIDUAL` or `TEAM` ([Teams](/features/teams)). `eventGroup` is `null` or `{ "id", "role" }` with role `MAIN_ENTRY` or `ACTIVITY` ([Event groups](/features/event-groups)). A grouped event takes registrations only through its group's pass, so clients should not offer registration for it, and registration writes refuse it with `PASS_REQUIRED`.

### Participants

Only `CONFIRMED` RSVPs are returned. Crew tickets, event-group pass registrations and walk-in admissions are confirmed registrations, so they appear like any other. `displayName` is the account name, else the guest name, else `Participant`. With `include=attendance`, `checkedInAt` is added, and for an event with separate check-in for each day ([Per-day check-in](/features/daily-check-in)) it is the earliest check-in on any day and `dayCheckIns: [{ "date": "YYYY-MM-DD", "checkedInAt" }]` lists each day, oldest first.

| Parameter | Values | Default |
| --- | --- | --- |
| `limit` | 1 to 100 | 50 |
| `cursor` | Opaque string from `pagination.nextCursor`, up to 1024 characters | none |
| `attendance` | `all`, `checked_in`, `not_checked_in` | `all` |
| `include` | `attendance` | none |

### Series, programme, teams and feedback

- **Series** carry title, slug, description, the RRULE line they were made from (`recurrenceRule`, for display; the dates are authoritative), `durationMinutes`, time zone, capacity, status and privacy. Dates carry their id, start and end. Series invitations, schedule items and registrations are not returned.
- **Sessions and speakers** are returned only once set to **Published**, whatever the event's own status, with the fields the event website shows. A session has its track, planned times, its own `delayMinutes`, and the effective start and end the public programme shows (lateness carried from earlier sessions in the track, computed over published sessions only). `descriptionHtml` and `bioHtml` are the stored, sanitised HTML; clients sanitise them again before rendering. Speakers are paged with a display-order cursor (`encodeOrderCursor`).
- **Teams** have id, name, status (`CONFIRMED`, `WAITLISTED`, `PENDING_APPROVAL`, `REJECTED`; `status` filters), `memberCount`, `lookingForMembers` and creation time. Members, the leader, join and management links, answers and submissions are never returned; who is in a team is read with `registrations:read` (`teamId`).
- **Feedback** answers `hasForm`, `isOpen`, `responseCount`, `lastResponseAt` and one entry per current question in form order with `answered`. Choice questions get a count per option, and an answer matching no option (for example after an option was renamed) is counted as `Other` (`OTHER_CHOICE_LABEL`), never copied. Number questions, and single choices on a numeric scale, get `numeric` (average, lowest, highest). Who responded and written answers are never returned.

### Registrations

Registrations of a one-off event in every status (`CONFIRMED`, `WAITLISTED`, `PENDING_APPROVAL`, `REJECTED`; `status` filters), newest first. A cancelled or removed registration no longer exists, so it is not listed (the check-in feed reports removals). Each has `id`, `status`, `displayName`, `registeredAt`, `teamId`, `isCrew`, `isWalkIn`, `isChild` and `guardianRegistrationId` (the parent's registration, null once that is removed).

`include` is a comma-separated list of optional parts, each at most once, each needing its own scope (`REGISTRATION_INCLUDE_SCOPES`). Asking without the scope is `403 INSUFFICIENT_SCOPE`.

| `include` | Scope | Adds |
| --- | --- | --- |
| `attendance` | `participants:attendance:read` | `checkedInAt`, and `dayCheckIns` for per-day events |
| `contact` | `participants:contact:read` | `contact: { email, guardianName, guardianEmail }`. The email of an anonymised (deleted) person is null |
| `answers` | `participants:answers:read` | `answers` by question key: strings, a list of strings for several choices, numbers and booleans. Unanswered questions are left out |

Never returned: the ticket, check-in or certificate link, the user id, the internal dedupe key, guardian consent, and the pass and booking behind an event-group registration. `registration-fields` lists `key` (what `answers` are keyed by), `label`, `type`, `required`, `options`, `allowOther` and `helpText`.

### Check-in change feed

`GET /api/v1/events/:eventId/check-ins` (`listApiCheckInChanges` in `lib/api/v1/checkIns.ts`) reads two sources in one ordered query: the door log (`CheckInEvent`), and removed registrations (`RsvpStatusChange` rows with no new status). Each change has `id`, `type` (`CHECKED_IN`, `CHECK_IN_UNDONE`, `REGISTRATION_REMOVED`), `registrationId`, `day` (per-day events, else null), `source` (`online`, `offline-sync`, `venue-station`, `mobile-scan`, `mobile-manual`, `api`; more may be added; null for a removal), `occurredAt` (the scan time) and `recordedAt`.

- **Order.** Changes are ordered by `CheckInEvent.recordedAt` (migration `20270207200100_check_in_recorded_at`: the start of the writing transaction, in UTC), then id. Rows written before that column existed fall back to `occurredAt`.
- **Settling.** A change is handed out only once it is `FEED_SETTLE_SECONDS` (60) old (`lib/api/v1/checkInFeed.ts`). A transaction can commit after one that started later, so holding changes back means a client that follows the cursor never misses one. Writing transactions are capped well below this.
- **Cursor.** Unlike the collections, `pagination.nextCursor` is always set and moves up to the settling horizon even on an empty page. Clients store it and send it back, and keep going while `hasMore` is true. Without a cursor the feed starts at the beginning, or at `since`. `cursor` and `since` together are `400`.
- Who scanned, names and tokens are never read.

## Writes

Each write is a thin route over `handleMachineApiWrite` (`lib/api/v1/writes.ts`), which calls the shared core mutation with an **API-client actor** (`apiClientActor` in `lib/core/actor.ts`): the same function the dashboard and the mobile API call for a person, so capacity, waitlist, approval, duplicate, event-group, draft and status rules are identical.

| Write | Scope | Core | Body |
| --- | --- | --- | --- |
| `POST /api/v1/events/:eventId/registrations` | `registrations:write` | `addManualRsvpForActor` | `email`, `name`, optional `answers` (by question key, at most 200) and `notify` |
| `POST …/registrations/:registrationId/approve` | `registrations:manage` | `approveRsvpForActor` | optional `notify`, `onlyThisPerson` |
| `POST …/registrations/:registrationId/reject` | `registrations:manage` | `rejectRsvpForActor` | optional `notify`, `onlyThisPerson` |
| `POST …/registrations/:registrationId/promote` | `registrations:manage` | `promoteFromWaitlistForActor` | optional `notify`, `onlyThisPerson` |
| `POST …/registrations/:registrationId/cancel` | `registrations:manage` | `cancelRegistrationForActor` | optional `withChildren` |
| `POST …/registrations/:registrationId/check-in` | `checkins:write` | `checkInByRsvpIdForActor` | optional `day` (`YYYY-MM-DD`, per-day events) and `force` |
| `POST …/registrations/:registrationId/undo-check-in` | `checkins:write` | `undoCheckInForActor` | optional `day` |
| `POST /api/v1/events` | `events:write` | `createEventForActor` | `title`, `description` (plain text), `startDateTime`, `endDateTime`, `timezone`, optional `location`, `isOnline`, `mapLinkUrl`, `capacity`, `privacyType`, `tags`, `registrationClosesAt` |
| `PATCH /api/v1/events/:eventId` | `events:write` | `updateEventForActor` | Any of the create fields, at least one |
| `POST /api/v1/events/:eventId/publish` | `events:publish` | `publishEventForActor` | Empty or `{}` |

Before a key is claimed, `handleMachineApiWrite` refuses a query string, a missing or malformed `Idempotency-Key`, a body over 64 KB (`MAX_WRITE_BODY_BYTES`, `413`), an unreadable body and a body that is not a JSON object. Bodies are strict. Times are ISO instants with `Z` or an offset, or wall-clock `YYYY-MM-DDTHH:mm` read in the event's `timezone`.

- **Registering** is an organiser's own add from Guests: it may add someone to a draft or closed event, a full event waitlists them, an approval event leaves them pending, the same address twice is `ALREADY_REGISTERED`, and answers are checked against the event's questions. The answer is `201 { id, status, notified }`.
- **Approve, decline, promote and cancel** act on the person's whole family (a parent and the children registered with them) unless `onlyThisPerson`. A parent's cancellation needs `withChildren` (`HAS_CHILDREN`). Cancelling is the guest's own cancellation on their behalf: the place goes to the waitlist, declined and checked-in registrations stay, crew tickets and sponsor staff passes are refused. Team members are refused with `TEAM_MEMBER`.
- **Event groups:** every registration write on a grouped event is refused with `PASS_REQUIRED`. Check-in works as for any event.
- **Check-in** records source `api` and the client (`CheckInEvent.actorApiClientId`, migration `20270208040000_api_client_actor`, which also adds `api` to the allowed sources of `CheckInEvent` and `RsvpDayCheckIn`). A registration that is not confirmed needs `force` (`NEEDS_FORCE`). The event's door-operations card counts these as **Machine API**.
- **Events** are created and edited as drafts only: an event that is no longer a draft is refused with `DRAFT_ONLY`, checked again under the event row lock. Cover images, venue coordinates, team and children settings, the page logo and tagline are left as they are. The plain-text description becomes the page's about HTML (`descriptionToAboutHtml`). Publishing sets `Event.status` and releases the event website in one transaction, and never emails followers. The answer is the full `Event`.
- **Answers** carry ids, statuses and times only: never a ticket, check-in, certificate or pass code, and never a person's name or email. A stored idempotent answer therefore holds no personal data.

### Emails a write may send

A registration, approval, decline or promotion emails the guest only with `notify: true` (off by default). It is the email the organiser's own change sends, with the ticket link where it has one, and it goes to the guest, never to the client. `reserveActorNotification` takes one email from the client's `apiConfirmationEmail` allowance (200 in 24 hours) **before** anything changes, so concurrent requests cannot overshoot, and gives it back when nothing was sent. Past the cap the change is refused with `429 CONFIRMATION_EMAIL_LIMIT` and nothing changes. A person's change always sends its email, as before.

### Idempotency

Every write needs an `Idempotency-Key` header: 1 to 255 visible ASCII characters (`/^[\x21-\x7E]{1,255}$/`), a new random value for each change.

```mermaid
flowchart TD
  A["Write with key K"] --> B{"Claim: INSERT (client, digest of K)"}
  B -- "inserted" --> C["Run the core mutation"]
  C --> D{"Status 2xx to 4xx, not 429?"}
  D -- "yes" --> E["Store status and body for 24 hours"]
  D -- "no" --> F["Release the claim"]
  B -- "conflict" --> G{"Same request fingerprint?"}
  G -- "no" --> H["422 IDEMPOTENCY_KEY_REUSED"]
  G -- "yes, finished" --> I["Replay the stored answer"]
  G -- "yes, still running" --> J["409 IDEMPOTENCY_KEY_IN_USE"]
```

- The claim is an `INSERT … ON CONFLICT DO NOTHING` on the unique `(apiClientId, keyHash)` index of `ApiIdempotencyKey` (migration `20270209070000_api_idempotency_keys`), so concurrent claims race safely.
- The fingerprint is `writeRequestDigest(method, pathname, body)`: SHA-256 over the method, path and canonical JSON (keys sorted), so key order and spacing do not matter.
- A replay carries `Idempotent-Replayed: true`; a key still in use answers `Retry-After: 1`.
- The route's scope and rate limit are checked before the key, also on a replay.
- A claim still unfinished after five minutes (`IDEMPOTENCY_STALE_AFTER_MS`) is treated as abandoned, and an expired one is removed; either way a retry runs.
- `429`, `503 BUSY` and server errors are not stored, so a retry with the same key runs again once allowed. If storing the answer fails after the change committed, the claim is released and a retry relies on the core's own duplicate and status rules.
- Keys are per client. Only digests of the key and the request are stored, with the answer. Rows are deleted by the retention step of the email pass (`purgeExpiredOperationalData` in `lib/retention.ts`, [Background jobs](/architecture/background-jobs#retention)) once `expiresAt` passes, and with their API client.
- The MCP write tools use the same store through `performIdempotentWrite` ([MCP server](/api/mcp#idempotency)).

### Errors

Every error has one shape, with an optional `fieldErrors` object on writes:

```json
{ "error": { "code": "RESOURCE_NOT_FOUND", "message": "The requested resource was not found." } }
```

| Code | Status | When |
| --- | --- | --- |
| `INVALID_REQUEST` | 400 (413 for a write body over 64 KB) | Bad or unknown query parameter, bad id, malformed cursor, invalid write body (see `fieldErrors`), missing `Idempotency-Key`, a query string on a write |
| `INVALID_CREDENTIAL` | 401 | Missing, malformed, unknown, expired, revoked or disabled credential |
| `INSUFFICIENT_SCOPE` | 403 | The client lacks the route's scope or an `include` part's scope |
| `RESOURCE_NOT_FOUND` | 404 | Unknown id, or an id belonging to another organisation |
| `CONFLICT` | 409 | A write that is not possible in the current state; the core's UI-safe reason is in `message` |
| `ALREADY_REGISTERED`, `PASS_REQUIRED`, `NEEDS_FORCE`, `HAS_CHILDREN`, `TEAM_MEMBER`, `DRAFT_ONLY` | 409 | Write refusals described above |
| `IDEMPOTENCY_KEY_IN_USE` | 409 | A request with this key is still running, with `Retry-After: 1` |
| `IDEMPOTENCY_KEY_REUSED` | 422 | The key was used for a different request |
| `RATE_LIMITED` | 429 | With `Retry-After` |
| `CONFIRMATION_EMAIL_LIMIT` | 429 | The client's email cap is reached; `Retry-After` gives the seconds until the window ends |
| `BUSY` | 503 | The change raced another one; nothing was saved. Retry the same request with the same key after `Retry-After` (1 second) |
| `INTERNAL_ERROR` | 500 | Unhandled exception (`withApiMonitoring`) |

Core refusals are turned into API errors by `classifyCoreFailure`: a few core codes pass through, and missing resources always answer the generic `404`, so another organisation's id looks exactly like a missing one.

## Pagination

Collections use opaque keyset cursors over `(createdAt desc, id desc)` (speakers use a display-order cursor, sessions their start time). Send `nextCursor` back unchanged as `cursor`. `null` means the collection is complete. A malformed cursor, or one from another collection, is `400 INVALID_REQUEST`. The check-in feed's cursor works differently (above). Do not build or parse cursors in clients, because the format may change.

## Rate limits

| Layer | Limit | Applies to |
| --- | --- | --- |
| Proxy `global` bucket (`proxy.ts`) | 300 requests per minute | Client address. Every `/api/*` path except `/api/health`. Returns the `/api/v1` error shape |
| `apiRead` (`handleMachineApiRequest`) | 600 per minute | Every `GET` and `HEAD` |
| `apiWrite` (`handleMachineApiRequest`) | 60 per minute | Every other method, whatever the route asks for (`machineApiLimiterFor`), so a write can never be counted in the read bucket |
| `apiMutation` (`isActorRateLimited` in `lib/core/actor.ts`) | 60 per minute | Each core mutation an API client runs, checked again inside `lib/core` |
| `apiConfirmationEmail` | 200 per 24 hours | Guest emails asked for with `notify` |

The per-client buckets are keyed by `apiClientRateLimitKey`: `api-client:` plus the first 32 hex characters of the SHA-256 of the API client id. Extra credentials on one client therefore do not multiply capacity, and the Redis keys (`ratelimit:<bucket>:<subject>`) never hold the raw id. MCP requests count against the same `apiRead` and `apiWrite` buckets. The limiter is Redis-backed and in production fails closed when Redis is unavailable. The API access page shows the read, write and email limits (`MACHINE_API_LIMITS`).

The client address for the proxy bucket is read only from the header a trusted proxy wrote (`lib/clientIp.ts`): `TRUSTED_PROXY_IP_HEADER` names it, and for `X-Forwarded-For` the entry `TRUSTED_PROXY_HOPS` places from the right is used. See [Configuration](/reference/configuration).

## Audit

| What | Audited as |
| --- | --- |
| Client and credential management | `API_CLIENT_CREATED`, `API_CLIENT_SCOPES_CHANGED`, `API_CREDENTIAL_CREATED`, `API_CREDENTIAL_REVOKED`, `API_CLIENT_DISABLED`, `API_CLIENT_ENABLED`, without secrets |
| Every write | The core's own action (the same one the dashboard records, for example `CHECK_IN_RECORDED` and `CHECK_IN_UNDONE`), with `AuditEvent.actorApiClientId` set and `actorUserId` null (`actorAuditFields`) |
| Reads | Not audited per request. `lastUsedAt` is updated at most once an hour, in `after()` |
| A wrong secret for an existing credential | `API_CREDENTIAL_AUTH_FAILED`, the first in each hour per credential (`apiCredentialFailure`, ids only) |

Writes also fire the same organisation webhooks as the dashboard, after commit, and mark the registration for its event's [integration syncs](/features/integrations).

## Invariants

- **The organisation comes from the credential only.** Every reader filters by `organisationId` from `ApiAuthContext`. For writes, `resolveActorOrganisation` looks an organisation up only within the client's own, so another tenant's slug answers like an unknown one. Cross-tenant ids return the same `404` as missing ids.
- **Writes go through `lib/core`.** A write route never reimplements a rule. The core checks the write scope again for an API-client actor and audits it as `actorApiClientId`, never as a user.
- **Explicit selects and strict DTOs.** Prisma rows are never serialised directly. Every response passes through a `.strict()` Zod schema, so an accidental field fails loudly.
- **No bearer values, and no personal data in write answers.** Reads with personal data sit behind their own scopes; write answers carry ids, statuses and times only.
- **Credentials are stored as digests and compared in constant time** (`crypto.timingSafeEqual` in `authenticateApiCredential`). Idempotency keys and request fingerprints are stored as digests too.
- **Usage tracking must not affect authentication.** `touchApiCredential` runs in `after()`, and its errors are swallowed.
- **Operational endpoints are separate.** `/api/health/db` and `/api/internal/outbox` use their own bearer secrets, not API credentials.

Not in the contract: written feedback, registration and check-in for recurring-series dates, and any ticket or certificate link.

## Making changes

To add an endpoint, follow [Extend the APIs](/guides/extend-the-apis). In outline:

1. If the endpoint needs a new capability, add a scope at the end of `API_SCOPES` with a line in `API_SCOPE_DESCRIPTIONS`. A scope that returns personal data also goes in `API_PERSONAL_DATA_SCOPES` and the registry; a write scope in `API_WRITE_SCOPES`.
2. Add strict schemas to `lib/api/v1/schemas.ts`.
3. Add a tenant-scoped reader with an explicit `select` (reads), or a function in `lib/api/v1/writes.ts` that calls a `...ForActor` core (writes).
4. Create `app/api/v1/.../route.ts`, wrapped in `withApiMonitoring` and `handleMachineApiRequest` (or `handleMachineApiWrite`).
5. Update `docs/api-v1.openapi.yaml` (raise `info.version` and add a paragraph), add a fixture, extend the suites below, and update `docs/API.md`.

## Testing

| File | Covers |
| --- | --- |
| `tests/unit/api-handler.test.ts` | Generic 401, exact scope checks, client-derived rate subject across rotation |
| `tests/unit/api-credentials.test.ts` | Token generation and authentication |
| `tests/unit/api-contracts.test.ts`, `api-registrations.test.ts`, `api-feedback-summary.test.ts` | Cursors, strict DTOs, rejected organisation ids, include scopes, answers, feedback totals |
| `tests/unit/api-v1-contract.test.ts` | The OpenAPI spec against the routes, fixtures and Zod schemas |
| `tests/unit/api-v1-writes.test.ts` | Write schemas, error mapping, key format and fingerprints |
| `tests/unit/api-client-actions.test.ts` | Owner-only Server Actions |
| `tests/integration/api-v1.db.test.ts`, `api-v1-reads.db.test.ts`, `api-v1-reads-people.db.test.ts` | Tenant isolation, pagination, every read's DTO and scopes, the check-in feed |
| `tests/integration/api-v1-writes.db.test.ts` | Every write against PostgreSQL: core rules, audit as the client, idempotency under concurrency, the email cap |
| `tests/integration/core-api-actor.db.test.ts` | The cores with an API-client actor |
| `tests/e2e/api-v1.spec.ts`, `tests/e2e/api-access-scopes.spec.ts` | End to end against a running server; scopes on the settings page, and writes once per key without ticket links |

```bash
npx vitest run tests/unit/api-handler.test.ts tests/unit/api-contracts.test.ts tests/unit/api-v1-contract.test.ts tests/unit/api-v1-writes.test.ts
TEST_DATABASE_URL="postgresql://yuyu:yuyu_dev@localhost:5432/yuyu_test" npm run test:integration -- tests/integration/api-v1-writes.db.test.ts
```

## Further reading

- [docs/API.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/API.md) and [docs/api-v1.openapi.yaml](https://github.com/twilighty-abhi/yuyu/blob/main/docs/api-v1.openapi.yaml)
- [MCP server](/api/mcp)
- [Mutation cores](/architecture/mutation-cores)
- [Permissions](/architecture/permissions)
- [Webhooks](/api/webhooks)
- [Extend the APIs](/guides/extend-the-apis)
