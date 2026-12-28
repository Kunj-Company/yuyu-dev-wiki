# Extend the machine or mobile API

## Goal

Add an endpoint to one of Yuyu's two HTTP APIs without weakening tenant isolation or breaking the published contract.

| | Machine API `/api/v1` | Mobile API `/api/mobile/v1` |
| --- | --- | --- |
| Caller | Tenant-bound API client (bearer credential, not a user) | Signed-in user via mobile session tokens |
| Authorisation | Explicit scopes (`lib/api/v1/scopes.ts`) | The user's own org role and event grants, re-checked by `lib/core/*` |
| Wrapper | `handleMachineApiRequest` (`lib/api/v1/handler.ts`) | `authedMobileRoute` / `eventRoute` / `mobileRoute` (`lib/mobile/route.ts`, `lib/mobile/eventRoute.ts`) |
| DTOs | `lib/api/v1/schemas.ts` | `lib/mobile/schemas.ts` |
| Contract | `docs/API.md`, `docs/api-v1.openapi.yaml` (version `1.3.0`), `docs/api-v1-fixtures/` | `docs/MOBILE_API.md`, `docs/mobile-api.openapi.yaml` (version `1.6.0`, with its history in `info.description`), `docs/mobile-api-fixtures/` |
| Rate limits | Per client `"apiRead"` (reads) or `"apiWrite"` (every other method) in the handler, plus `"apiMutation"` inside the core for writes, under the proxy's `"global"` | Proxy `"globalVerified"` per access-token digest under the per-address `"verifiedIp"` ceiling, then the per-user `"mobileApi"` in the route |
| Contract tests | `tests/unit/api-v1-contract.test.ts`, `tests/unit/api-contracts.test.ts`, `tests/unit/api-handler.test.ts`, `tests/integration/api-v1*.db.test.ts` | `tests/unit/mobile-api-contract.test.ts`, `tests/unit/mobile-dto.test.ts`, `tests/integration/mobile-api.db.test.ts` |

## Before you start

- Read [Machine API](/api/machine-api) or [Mobile API](/api/mobile-api), and [Mutation cores](/architecture/mutation-cores).
- Mobile mutations **must** go through a `lib/core/*` function shared with the dashboard. Never reimplement a rule in the route. If the core doesn't exist yet, write it first ([Add a Server Action](/guides/add-a-server-action)).
- Machine API writes, like mobile mutations, **must** call a `lib/core/*` function, here its `...ForActor` form with an API-client actor ([Mutation cores](/architecture/mutation-cores#actors-people-and-api-clients)). The handler picks the bucket from the method (`machineApiLimiterFor`): any method other than `GET`/`HEAD` counts against `"apiWrite"`, whatever the route asks for.
- Anything you add to `/api/v1` can also be offered to AI assistants as an MCP tool ([MCP server](/api/mcp)); a tool wraps the same `lib/api/v1` function under the same scope.

## Machine API: steps

### 1. Choose or add a scope

```ts
// lib/api/v1/scopes.ts (excerpt)
export const API_SCOPES = [
  "events:read",
  "participants:read",
  "participants:attendance:read",
  // … series, programme, teams, feedback, registrations, contact, answers, check-ins, mcp:use …
  "registrations:write",
  "registrations:manage",
  "checkins:write",
  "events:write",
  "events:publish",
  "email_templates:write",
] as const;
```

Reuse a scope when the new endpoint exposes nothing beyond what that scope already grants. Otherwise add a new scope at the **end** of the list (the settings page keeps its order), with a line in `API_SCOPE_DESCRIPTIONS`. A scope whose responses hold personal data also goes in `API_PERSONAL_DATA_SCOPES` and as a disclosure in `lib/personalData/registry.ts` (`tests/unit/personal-data-registry.test.ts` checks both). A write scope also goes in `API_WRITE_SCOPES`. Scopes are stored as strings (`ApiClientScope.scope String`), so no migration is needed. The settings UI (`components/api-clients/ApiClientManagement.tsx`) renders every entry in `API_SCOPES`, and `app/actions/api-clients.ts` validates with `apiScopeSchema`. Document the scope in the "Scopes" table of `docs/API.md` and in `content/help/developers/api.mdx`.

### 2. Define strict DTOs and query schemas

In `lib/api/v1/schemas.ts`, every response and query schema is `.strict()`, so a caller-supplied `organisationId` or an accidental extra field fails:

```ts
export const collectionQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().min(1).max(1024).optional(),
}).strict();
```

### 3. Write the data function with an explicit `select`

Keep queries in `lib/api/v1/` (see `lib/api/v1/events.ts`). Always filter by the `organisationId` from the credential context, select only the fields the DTO needs, and parse the result through the DTO schema:

```ts
async function findEventRecord(organisationId: string, eventId: string) {
  return prisma.event.findFirst({
    where: { id: eventId, organisationId },
    select: eventSelect,
  });
}

export async function getApiEvent(organisationId: string, eventId: string) {
  const event = await findEventRecord(organisationId, eventId);
  return event ? eventResponseSchema.parse({ data: eventDto(event) }) : null;
}
```

Paginate with the versioned cursor helpers in `lib/api/v1/pagination.ts` (`encodeCursor`, `decodeCursor`).

Add fields to an existing DTO only as optional fields, present only where they apply, so existing clients keep working. For example, the participant DTO gained `dayCheckIns` (`[{ date, checkedInAt }]`), which appears only with attendance included and only for events with per-day check-in:

```ts
// lib/api/v1/schemas.ts, participantDtoSchema
/** Only with attendance included, and only for events with per-day check-in (docs/DAILY_CHECK_IN.md). */
dayCheckIns: z.array(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), checkedInAt: z.string().datetime() }).strict()).optional(),
```

### 4. Add the route

`app/api/v1/events/[eventId]/route.ts` is the template:

```ts
export const GET = withApiMonitoring(
  "GET /api/v1/events/:eventId",
  async (request: Request, routeContext: Context) =>
    handleMachineApiRequest(request, "events:read", async (context) => {
      const query = emptyQuerySchema.safeParse(
        Object.fromEntries(new URL(request.url).searchParams.entries()),
      );
      if (!query.success) return apiError("INVALID_REQUEST", 400);

      const params = await routeContext.params;
      const eventId = apiResourceIdSchema.safeParse(params.eventId);
      if (!eventId.success) return apiError("INVALID_REQUEST", 400);

      const response = await getApiEvent(context.organisationId, eventId.data);
      if (!response) return apiError("RESOURCE_NOT_FOUND", 404);
      return NextResponse.json(response, { headers: { "Cache-Control": "no-store" } });
    }),
);
```

`handleMachineApiRequest` authenticates the credential (`INVALID_CREDENTIAL`, 401), checks the scope (`INSUFFICIENT_SCOPE`, 403), applies the per-client `"apiRead"` limit (`RATE_LIMITED`, 429), and records last-use in `after()`. Use only the codes in `ApiErrorCode` (`lib/api/v1/errors.ts`). For a scope that only widens another, check it inside the operation, as the participants route does with `context.scopes.has("participants:attendance:read")`.

### 5. Writes: wrap a core and claim a key

A write route is `handleMachineApiWrite(request, "<write scope>", run)` from `lib/api/v1/writes.ts`. It authenticates, checks the scope and `"apiWrite"`, refuses a query string, reads at most 64 KB, requires an `Idempotency-Key`, and runs `run` at most once per client and key (`runIdempotentWrite`). Inside `run`:

1. Parse the body with a strict schema from `lib/api/v1/schemas.ts`; an invalid body becomes `INVALID_REQUEST` with `fieldErrors`.
2. Call the core's `...ForActor` function with `apiClientActor(context)`. The core checks the scope again (`missingScope`), resolves the organisation only within the client's own (`resolveActorOrganisation`), rate limits with `"apiMutation"`, audits with `actorApiClientId` and emits webhooks.
3. Map a refusal with `classifyCoreFailure` and answer ids, statuses and times only. Never return a token, a name or an email: the answer is stored with the key.

A core that may email the guest takes `notify` and calls `reserveActorNotification` before it changes anything. A new error code goes in `API_ERROR_CODES`, `WRITE_ERROR_STATUS`, the default messages in `lib/api/v1/errors.ts` and the spec's error enum.

### 6. Document and test

- Add the endpoint to `docs/api-v1.openapi.yaml` (raise `info.version` with a paragraph, add a fixture to `docs/api-v1-fixtures/`; `tests/unit/api-v1-contract.test.ts` fails on an undocumented route, a missing fixture, or a write without an `Idempotency-Key` parameter), to "Endpoints" in `docs/API.md` and to `docs/ROUTES.md`.
- Unit: extend `tests/unit/api-contracts.test.ts` so the new DTO rejects an extra field and the query rejects unknown parameters.
- Integration: extend `tests/integration/api-v1.db.test.ts` (or `api-v1-reads.db.test.ts`, `api-v1-writes.db.test.ts`) with a cross-tenant case ("never resolves an event through a different organisation"), a forbidden-fields check, and for a write a same-key replay and a concurrent retry.

## Mobile API: steps

### 1. Pick the route wrapper

| Wrapper | Use for |
| --- | --- |
| `mobileRoute(routeId, handler, { optionalAuth })` | Public routes; with `optionalAuth`, an invalid bearer gives `UNAUTHENTICATED` |
| `authedMobileRoute(routeId, handler)` | Signed-in routes; adds the per-user `"mobileApi"` rate limit |
| `eventRoute(routeId, requirement, handler)` | Organiser routes under `orgs/[orgSlug]/events/[eventId]`; unseen events are `NOT_FOUND`, a missing permission is `FORBIDDEN` |

All of them catch errors and answer `INTERNAL_ERROR` without details.

Mobile routes are bearer-authenticated and never read the web session. The inventory test in `tests/unit/same-origin-guard.test.ts` fails if a file under `app/api/mobile/v1/` imports `@/lib/auth` or `next/headers`, or doesn't import from `lib/mobile/route`, `lib/mobile/events`, `lib/mobile/judging` or `lib/mobile/http`. That is why these routes need no same-origin guard.

### 2. Write the route over a shared core

The feedback toggle (`app/api/mobile/v1/orgs/[orgSlug]/events/[eventId]/feedback/state/route.ts`) parses a strict body, calls the same core the dashboard uses, maps failures, and parses its response through a DTO:

```ts
const bodySchema = z.object({ open: z.boolean() }).strict();

export const POST = eventRoute("POST /api/mobile/v1/orgs/:orgSlug/events/:eventId/feedback/state", null, async (request, _params, { auth, event }) => {
  const body = await parseJsonBody(request, bodySchema);
  if ("response" in body) return body.response;
  // ... read current settings
  const result = await saveFeedbackSettingsForUser(auth.userId, {
    organisationSlug: event.organisation.slug,
    eventId: event.event.id,
    isOpen: body.data.open,
    // ...
  });
  if (!result.ok) return mobileActionError(result);
  return mobileOk(feedbackStateDtoSchema.parse({ open: body.data.open }));
});
```

Helpers in `lib/mobile/http.ts`: `parseJsonBody` and `parseQuery` (Zod-validated, `INVALID_REQUEST` with `fieldErrors`), `readJsonBody` (a bounded read through `readBoundedText` in `lib/boundedBody.ts`, 256 KiB by default, which stops reading as soon as a body passes the cap, also without `Content-Length`), `mobileOk` and `mobileError` (envelope plus `no-store`), and `mobileActionError`, which maps an `ActionResult` failure (including `code` values such as `TEAM_MEMBER`, `PASS_REQUIRED` or `NOT_REGISTERED`) to a mobile error.

Optional request headers follow the same rules as bodies. The broadcasts route reads `Idempotency-Key` (contract 1.5.0), validates it with the shared `broadcastIdempotencyKeySchema` from `lib/validators.ts`, answers `INVALID_REQUEST` for a malformed key, and passes it to the same core the dashboard composer uses. Without the header nothing changes.

::: warning
`classifyActionError` picks the mobile code from `needsForce`, from a pass-through `code`, or **by matching the core's message text**. For example, `/^Too many/` becomes `RATE_LIMITED`, `/permission/` becomes `FORBIDDEN`, `/not found\.?$/` becomes `NOT_FOUND`, and anything unmatched becomes `CONFLICT`. When a new core error should map to a specific code, word it to match, or set `code` on the `ActionResult` (`ActionErrorCode` in `app/actions/org.ts` plus `PASS_THROUGH_CODES` in `lib/mobile/http.ts`).
:::

A brand-new mobile error code touches five places: `MobileErrorCode`, `MOBILE_ERROR_STATUS` and `DEFAULT_MESSAGES` in `lib/mobile/http.ts`, `mobileErrorCodeSchema` in `lib/mobile/schemas.ts`, and the `ErrorEnvelope` code enum in `docs/mobile-api.openapi.yaml`. The contract test "documents every mobile error code" fails when the enum and the schema differ. `PASS_REQUIRED` and `NOT_REGISTERED` (both 409) were added this way.

The `requirement` argument of `eventRoute` takes a predicate over `EventPermissionsDto` (from `eventPermissionsFor` in `lib/mobile/permissions.ts`), for example `canSeeGuests`. Pass `null` when the core does the check itself, as above.

### 3. Add the DTO

Add a strict schema to `lib/mobile/schemas.ts`. For example:

```ts
export const feedbackStateDtoSchema = z.object({ open: z.boolean() }).strict();
```

Never include ticket tokens except for their owner, and never include tokens, PINs, emails or answers that the matching web view would not show. Prefer a hash where a client only needs to match a code: since contract 1.4.0 offline roster rows carry `ticketTokenHash` and `passScanCodeHash` (SHA-256, lowercase hex), since 1.12.0 also `scanCodeHash`, and the raw `ticketToken` and `passScanCode` are deprecated there. And keep what is shown to other people apart from what opens something: since 1.12.0 a registration carries `scanCode`, the value to draw as its QR, beside `ticketToken`, and the roster's raw `ticketToken` field holds the check-in code. Guest registrations through the mobile API answer `rsvpId: ""` and `ticketToken: null`, because the ticket goes only to the email.

### 4. Update the OpenAPI contract

In `docs/mobile-api.openapi.yaml`, add the path and method with a `default` error response, and add any new response component:

```yaml
  /api/mobile/v1/orgs/{orgSlug}/events/{eventId}/feedback/state:
    post:
      tags: [Day-of]
      summary: Open or close the feedback form (organisation admins)
      parameters: [{ $ref: "#/components/parameters/orgSlug" }, { $ref: "#/components/parameters/eventId" }]
      # requestBody …
      responses:
        "200": { description: OK, content: { application/json: { schema: { $ref: "#/components/schemas/FeedbackStateResponse" } } } }
        "403": { $ref: "#/components/responses/Error" }
        "404": { $ref: "#/components/responses/Error" }
        "409": { $ref: "#/components/responses/Error" }
        default: { $ref: "#/components/responses/Error" }
```

`tests/unit/mobile-api-contract.test.ts` enforces the following:

- **"documents exactly the implemented /api/mobile/v1 routes and methods"**: it walks `app/api/mobile/v1/**/route.ts`, reads `export const GET|POST|PATCH|PUT|DELETE`, and compares the result with the spec. An undocumented route fails.
- **"gives every operation a default error response"**.
- **"covers every fixture file"**: every JSON file in `docs/mobile-api-fixtures/` must appear in the test's `fixtures` list as `[file, OpenAPI component, Zod schema]`. Each fixture is validated against both the OpenAPI component and the route's Zod schema.
- **Parity**: components in the `parity` list must have exactly the same fields as their Zod schema.

For a substantial response, add a fixture file and its entry, and add the component and schema to `parity`:

```ts
["registration-state.json", "RegistrationStateResponse", dto.successEnvelope(dto.registrationStateDtoSchema)],
```

When an optional field only appears in some cases, add a second fixture for that case against the same component, as `public-event-grouped.json` (with `event.eventGroup`) and `check-in-daily.json` (with `checkInDay` and `firstCheckedInAt`) do.

### 5. Bump the contract version

Each contract change so far has raised `info.version` in `docs/mobile-api.openapi.yaml` and added a paragraph to `info.description` that says what the version adds and why earlier clients keep working. All of them have been additive minor versions:

| Version | Adds |
| --- | --- |
| 1.1.0 | Per-day check-in: optional `day` on check-in requests and per-day fields on responses |
| 1.2.0 | Optional `notAtMainEntryToday` on check-in results and previews at event-group activities |
| 1.3.0 | Optional `event.eventGroup` (`EventGroupLink`) on the public event |
| 1.4.0 | `ticketTokenHash` and `passScanCodeHash` on offline roster rows; raw codes deprecated there |
| 1.5.0 | Optional `Idempotency-Key` header on `POST …/broadcasts` |
| 1.6.0 | Optional `Session.deviceToken` and an optional `X-Yuyu-Device-Token` header on `POST /auth/login`. A header, not a body field, so a server rolled back below 1.6.0 ignores it instead of refusing an unknown field in the strict login body |
| 1.12.0 | `scanCode` beside `ticketToken` on a registration, and `scanCodeHash` on roster rows. The deprecated raw roster `ticketToken` keeps its name and type but now holds the check-in code, so earlier apps decode it as before. 1.11.0 is reserved for pulled notifications |

Follow the same pattern: keep new response fields optional and absent where they don't apply, accept new request fields and headers as optional, and when a field is replaced, deprecate it and keep sending it until the apps have moved (as 1.4.0 does for the raw roster codes). In `docs/MOBILE_API.md`, label the section with the version (for example "Roster token hashes (contract 1.4.0)"). The Android repository keeps its own copy of the contract in its `docs/`, which has to be brought up to date when the app adopts a new version.

### 6. Document and test

- Add the endpoint to `docs/MOBILE_API.md` under its section (Me, Public, Organiser, Judging), including its error codes.
- Unit: add forbidden-field cases to `tests/unit/mobile-dto.test.ts` for any DTO that sits near sensitive data.
- Integration: extend `tests/integration/mobile-api.db.test.ts` with cross-tenant `NOT_FOUND` and a caller who lacks the permission.

## Checklist

- [ ] Machine: scope chosen or added; documented in `docs/API.md` and the help centre
- [ ] Machine: every query filters by `context.organisationId`; explicit `select`; DTO parsed through a strict schema
- [ ] Machine: only `ApiErrorCode` codes; `Cache-Control: no-store`
- [ ] Machine writes: `handleMachineApiWrite` over a `...ForActor` core; answers without tokens or personal data; OpenAPI spec and fixture updated
- [ ] Mobile: correct wrapper; mutations go through `lib/core/*`; strict body and query schemas
- [ ] Mobile: strict DTO in `lib/mobile/schemas.ts`; no tokens, PINs, emails or answers beyond what the web shows
- [ ] Mobile: OpenAPI path with `default` error; fixture and `parity` entries where relevant
- [ ] Mobile: `info.version` raised with a history paragraph; changes additive; new error codes in all five places
- [ ] Mobile: route imports only `lib/mobile/*` plumbing, never `@/lib/auth` or `next/headers`
- [ ] `docs/MOBILE_API.md` / `docs/API.md` and `docs/ROUTES.md` updated
- [ ] Cross-tenant and forbidden-field tests added

## Verify

```bash
npx vitest run tests/unit/api-contracts.test.ts tests/unit/api-handler.test.ts tests/unit/api-v1-contract.test.ts tests/unit/api-v1-writes.test.ts
npx vitest run tests/unit/mobile-api-contract.test.ts tests/unit/mobile-dto.test.ts tests/unit/same-origin-guard.test.ts
npm run test:unit
npx next typegen && npx tsc --noEmit
TEST_DATABASE_URL="postgresql://yuyu:yuyu_dev@localhost:5432/yuyu_test" npm run test:integration
npm run build
```
