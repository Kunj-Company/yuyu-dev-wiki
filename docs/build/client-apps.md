# Build a client app

How to write a new client for the [mobile API](/api/mobile-api): a native app, a desktop tool or a kiosk that signs people in and acts as them. The API is the same one the Android and iOS apps use. This page is the client developer's view: the sign-in and token flow, the endpoints to start with, the error model, offline behaviour, and how to use the OpenAPI file and fixtures to generate and test code. For the endpoint tables and server internals, see [Mobile API](/api/mobile-api).

If you only need to read events or rosters for one organisation from a server, you want the [machine API](/api/machine-api) instead. See [Ways to build on Yuyu](/build/overview).

## The contract

| File in the Yuyu repository | Use |
| --- | --- |
| `docs/mobile-api.openapi.yaml` | OpenAPI 3.1. Authoritative for paths, bodies and response schemas. `info.version` is `1.12.0`, with the version history at the top of the file, and the server is `{baseUrl}` |
| `docs/mobile-api-fixtures/*.json` | One example response per shape, all with the real envelope |
| `docs/MOBILE_API.md` | Prose companion: per-endpoint behaviour, refusals, app links |
| `tests/unit/mobile-api-contract.test.ts` | Fails if the spec, fixtures, server schemas and routes disagree, so the spec and fixtures are a reliable source of truth |

Every response is JSON with `Cache-Control: no-store`. Success is `{ "ok": true, "data": ... }`. Failure is `{ "ok": false, "error": { "code", "message", "fieldErrors"? } }`. Timestamps are ISO-8601 UTC, event times carry an IANA `timezone`, and image and link URLs are absolute.

Closed objects: spec schemas set `additionalProperties: false`, because the server never returns more than it documents. The API's compatibility rule is that changes inside v1 are additive, so **decode leniently in production and strictly in tests**. A client that rejects unknown fields at runtime breaks the first time the server adds one.

## Point the client at an instance

There is no central Yuyu service. Each instance is self-hosted, and the user types its address. Normalise it (add `https://` when missing) and call the public configuration endpoint before showing a sign-in screen:

```bash
curl -sS https://yuyu.example/api/mobile/v1/auth/config
```

```json
{ "ok": true, "data": { "instanceName": "Yuyu", "googleSignIn": { "enabled": true, "webClientId": "123.apps.googleusercontent.com" }, "signupEnabled": true, "baseUrl": "https://yuyu.example" } }
```

(Values are illustrative. The fields are the `AuthConfig` schema.) Use `googleSignIn.enabled` to decide whether to show the Google button, and `signupEnabled` to decide whether to offer account creation. The mobile API has no registration endpoint, so a new account is created on the website. `instanceName` is hard-coded to `"Yuyu"` in `app/api/mobile/v1/auth/config/route.ts`, even when a super-admin has given the instance its own name under **Super admin → Settings → Branding and home page**, so do not treat it as a reliable display name.

Both official apps accept plain `http` only for local development hosts and require HTTPS for everything else. Do the same. See [Android and iOS apps](/build/mobile-apps).

## Sign-in and tokens

| Token | Format | Lifetime | Where it goes |
| --- | --- | --- | --- |
| Access | `yma_` plus 43 base64url characters | 15 minutes | `Authorization: Bearer yma_...` on every authenticated request |
| Refresh | `ymr_` plus 43 base64url characters | 60 days, rotated on every use | Only in the body of `POST /auth/refresh` |
| Session | | Ends 180 days after sign-in, however often it is refreshed | Both expiries in a `Session` never pass that point. Then the person signs in again |

The server stores only SHA-256 digests. Treat both tokens as secrets: keep them in the platform's secure store (Keychain on iOS, an encrypted store on Android), never in logs, analytics or plain preferences.

### Password sign-in

```bash
curl -sS -X POST https://yuyu.example/api/mobile/v1/auth/login \
  -H 'Content-Type: application/json' \
  -d '{ "email": "ada@example.org", "password": "...", "deviceName": "Kiosk 1" }'
```

Body fields (from the OpenAPI file): `email` (max 254), `password` (max 128), optional `totp` (an authenticator code or a recovery code, max 32), optional `deviceName` (max 120) and optional `platform`, whose only allowed values are `android` and `ios`. A client that is neither should omit `platform`. The response is a `Session`: `accessToken`, `accessTokenExpiresAt`, `refreshToken`, `refreshTokenExpiresAt` and a `user` (`id`, `name`, `email`, `imageUrl`, `emailVerified`, `mfaEnabled`). See `docs/mobile-api-fixtures/session.json`.

Sign-in errors to handle:

| Code | Status | What to do |
| --- | --- | --- |
| `INVALID_REQUEST` | 400 | Show "Email or password is incorrect." (the server's message). It does not say which part was wrong |
| `MFA_REQUIRED` | 401 | Returned only after a correct password. Ask for the TOTP code and send the same request again with `totp` |
| `EMAIL_VERIFICATION_REQUIRED` | 403 | The person must verify their email on the website first |
| `RATE_LIMITED` | 429 | Show the message and honour `Retry-After`. Sign-in is limited to 10 requests a minute per client address, 10 per 10 minutes per account and address, and 600 an hour per account across all addresses. After 5 wrong two-step codes in a row the account waits 1 minute, doubling up to 15, and `Retry-After` carries that wait. |

### Google sign-in

1. Read `GET /auth/config`. Show the button only when `googleSignIn.enabled` is true.
2. Ask Google's sign-in SDK for an **ID token** whose audience is `googleSignIn.webClientId`.
3. `POST /auth/google` with `{ "idToken": "...", "deviceName"?, "platform"? }`. The response is a `Session`.

The server verifies the signature against Google's keys, the issuer, expiry and `email_verified`, and checks the audience: the web client id, or one of the ids in `GOOGLE_MOBILE_CLIENT_IDS`. A token issued for the web client id must also name one of the listed ids in `azp`. **Mobile Google sign-in is off until the operator sets `GOOGLE_MOBILE_CLIENT_IDS`**: until then `/auth/config` reports it disabled and `/auth/google` answers `403`. For your own client this means the instance operator has to add your Google OAuth client id to that list, and the Google Cloud project must contain a client for your app. Each ID token is accepted once: ask the SDK for a new token on every attempt, because a reused one gets the same `401` as a token that fails verification. A `403` means Google sign-in is not configured, account creation is disabled, or linking was refused. Linking is refused when an existing password account has an unverified email, and when the person already has a password, or a different Google identity, and the address is not one Google is authoritative for (`@gmail.com`, `@googlemail.com`, or a Workspace domain that matches the email). Show the message and offer password sign-in. The Android README describes the operator side in "Setting up a Yuyu server for the app".

### Refresh, rotation and sign-out

When any request returns `401 UNAUTHENTICATED`, refresh once, retry the request once, and sign out only if the refresh itself is rejected.

```bash
curl -sS -X POST https://yuyu.example/api/mobile/v1/auth/refresh \
  -H 'Content-Type: application/json' \
  -d '{ "refreshToken": "ymr_..." }'
```

Rules that come from the server:

- **Refresh tokens rotate.** Save the new `Session` before doing anything else.
- **Refresh in one place at a time.** Replaying the token the latest rotation replaced, within 30 seconds of that rotation (for example after a lost response), returns a plain `401` and revokes nothing (the server audits it as `MOBILE_REFRESH_TOKEN_RETRY_REFUSED`). Replaying **any** rotated-away token outside that window, even one from weeks ago, **revokes the whole session**, because the server keeps every replaced digest for the life of the session. Two refreshes racing with the same token cannot both win. Share one in-flight refresh between parallel requests, and across processes if your app has more than one (a background sync worker, for example).
- **Only a definite rejection signs the user out.** Both official clients treat only a `401` from `/auth/refresh` as the end of the session. Offline errors, timeouts, `429` and `5xx` keep the session and surface as errors.
- `UNAUTHENTICATED` covers a missing, expired, revoked or version-stale token. It cannot be told apart, by design.
- Refresh is limited to 30 requests per minute per client address, and authenticated traffic to 300 per minute per user. At the proxy, a request carrying a well-formed access token is counted per token rather than per address, so many door devices on one venue network do not throttle each other.
- A session ends 180 days after sign-in. Refresh then answers `401` like any other refused token, so ask the person to sign in again.

### Device sessions

Each sign-in creates a `MobileSession` row on the server holding the digests, `deviceName`, `platform` (informational only), timestamps and revocation state. What a client can do with it:

| Call | Effect |
| --- | --- |
| `POST /auth/logout` | Revokes this device's session |
| `POST /auth/logout-all` | Bumps the user's `sessionVersion`, signing out every web and mobile session. It can return `429` |

There is no endpoint that lists or revokes other individual devices. A password change or reset, enabling or disabling MFA, and "sign out everywhere" also bump `sessionVersion`, so any of them ends your session with `UNAUTHENTICATED`. Send a useful `deviceName` so that support staff can recognise it. See [Auth and sessions](/architecture/auth-and-sessions).

### A client with single-flight refresh

A minimal TypeScript client (Node 20 or a browser) showing the envelope handling and the refresh rule. Replace the in-memory store with secure storage.

```ts
type Session = { accessToken: string; accessTokenExpiresAt: string; refreshToken: string; refreshTokenExpiresAt: string; user: { id: string; name: string | null; email: string } };
type Envelope<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string; fieldErrors?: Record<string, string[]> } };
type Store = { load(): Session | null; save(session: Session | null): void };

export class MobileApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly fieldErrors?: Record<string, string[]>, readonly retryAfter?: number) { super(message); }
}

export class YuyuClient {
  private refreshing: Promise<Session> | null = null;
  constructor(private origin: string, private store: Store) {}

  async call<T>(path: string, opts: { method?: string; body?: unknown; auth?: boolean } = {}, retried = false): Promise<T> {
    const session = this.store.load();
    const headers: Record<string, string> = { Accept: "application/json" };
    if (opts.body !== undefined) headers["Content-Type"] = "application/json";
    if (opts.auth !== false && session) headers.Authorization = `Bearer ${session.accessToken}`;
    const res = await fetch(new URL(`/api/mobile/v1${path}`, this.origin), {
      method: opts.method ?? "GET",
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
    const json = (await res.json()) as Envelope<T>;
    if (json.ok) return json.data;
    if (res.status === 401 && json.error.code === "UNAUTHENTICATED" && opts.auth !== false && session && !retried) {
      await this.refresh();
      return this.call<T>(path, opts, true);
    }
    const retryAfter = Number(res.headers.get("retry-after")) || undefined;
    throw new MobileApiError(res.status, json.error.code, json.error.message, json.error.fieldErrors, retryAfter);
  }

  async signIn(email: string, password: string, totp?: string): Promise<Session> {
    const session = await this.call<Session>("/auth/login", { method: "POST", auth: false, body: { email, password, totp, deviceName: "My client" } });
    this.store.save(session);
    return session;
  }

  private refresh(): Promise<Session> {
    this.refreshing ??= this.doRefresh().finally(() => { this.refreshing = null; });
    return this.refreshing;
  }

  private async doRefresh(): Promise<Session> {
    const current = this.store.load();
    if (!current) throw new MobileApiError(401, "UNAUTHENTICATED", "Signed out");
    try {
      const next = await this.call<Session>("/auth/refresh", { method: "POST", auth: false, body: { refreshToken: current.refreshToken } });
      this.store.save(next); // persist the rotated tokens first
      return next;
    } catch (error) {
      if (error instanceof MobileApiError && error.status === 401) this.store.save(null); // definite rejection: sign out
      throw error;
    }
  }
}
```

## Key endpoints for a first client

Paths are relative to `/api/mobile/v1`. The complete list with permissions is in [Mobile API](/api/mobile-api#endpoints).

| Job | Calls |
| --- | --- |
| Sign in | `GET /auth/config`, `POST /auth/login` or `/auth/google`, `POST /auth/refresh`, `POST /auth/logout` |
| Who am I | `GET /me` returns the user, organisations with roles, event collaborations with their permissions, and judging events. `PATCH /me` changes the display name |
| Browse events | `GET /public/discover?limit=&cursor=` (limit 1 to 50), `GET /public/search?q=`, `GET /public/short/:code`, `GET /public/events/:orgSlug/:eventSlug` (an optional bearer personalises it) |
| Register | `POST /rsvp` (optional bearer). Always solo on team events. A guest (no bearer) gets `rsvpId: ""` and `ticketToken: null` whatever the status, because the ticket is only emailed: show "Check your email", not a ticket. An event in an event group answers `PASS_REQUIRED`: open `event.eventGroup.url` (1.3.0) in a browser |
| My tickets | `GET /me/registrations` (first 50 upcoming, past and certificates), `POST /me/registrations/:rsvpId/cancel`. Draw the registration's `scanCode` (1.12.0) as the ticket's QR, not `ticketToken`: the ticket token is the owner's ticket link, and a QR gets photographed |
| Live ticket | `GET /api/ticket/:token/status` and the server-sent events stream `GET /api/ticket/:token/events`. These are existing web routes with bare JSON bodies, not the envelope. At most 4 streams per ticket and 200 per client address stay open, so fall back to the status route on `429` |
| Feedback | `GET /public/events/:orgSlug/:eventSlug/feedback`, then `POST /api/feedback` (a web route), both **with the bearer** when signed in: an invite-only event's form needs it, and only the signed-in person's own confirmed registration gets a certificate token in the answer. Send `Content-Type: application/json` and no `Origin` header |
| Organiser | `GET /orgs/:orgSlug/events`, then guests, check-in, schedule and broadcast routes under `/orgs/:orgSlug/events/:eventId/...`. What a person may do is in `myPermissions` |
| Judging | The `judging/*` routes under the event, for judges |

Fixtures for these shapes: `session.json`, `me.json`, `registrations.json`, `public-event.json`, `public-event-grouped.json`, `org-events.json`, `org-event-detail.json`, `guests.json`, `check-in-preview.json`, `check-in-daily.json`, `check-in-main-entry-note.json`, `check-in-stats-daily.json`, `lookup-daily.json`, `schedule.json`, `broadcasts-meta.json`, `registration-state.json` and the team and judging files.

::: tip Permissions only hide controls
`myPermissions` and `EventPermissions` tell a client which buttons to show. The server re-checks every mutation. Handle `FORBIDDEN` (a visible event without the permission) and `NOT_FOUND` (anything outside what the caller can see, including other organisations) gracefully, and never treat a hidden control as security.
:::

## Error model

The status and `error.code` come from `MOBILE_ERROR_STATUS` in `lib/mobile/http.ts`. The full table is in [Mobile API](/api/mobile-api#errors). Client rules:

| Situation | Behaviour |
| --- | --- |
| Any failure | Show `error.message`. It is the website's UI-safe text |
| `INVALID_REQUEST` with `fieldErrors` | Map each key to its form field |
| `UNAUTHENTICATED` | Refresh once, retry once, then sign out |
| `NOT_FOUND`, `NOT_VISIBLE` | Treat as "no longer available". Never reveal whether it exists |
| `NEEDS_FORCE` | Show the reason, and retry the same check-in with `force: true` only after an explicit override |
| `CONFLICT`, `CAPACITY_FULL`, `TEAM_*`, `JUDGING_CLOSED`, `INCOMPLETE_SCORES` | State conflicts. Refresh the screen's data |
| `PASS_REQUIRED` | The event registers only through its event group. Send the person to the group page on the web |
| `NOT_REGISTERED` | A valid event-group pass that is not registered for this event. Tell the door volunteer, do not retry |
| `RATE_LIMITED` | Wait for `Retry-After`. It is 60 seconds by default, and the real wait for a second-factor lockout or a registration limit |
| An unknown code | Fall back to the HTTP status. New codes are added within v1, and older clients see them as unknown |
| Bad JSON from a proxy or a `5xx` without an envelope | Treat as a network error, not as a session end. The proxy itself answers a plain-text `400 Bad request.` to a query value with a NUL byte |
| Body too large | The mobile routes answer `400 INVALID_REQUEST` ("Request is too large.") above their limit: 256 KiB by default, 128 KiB for `POST /rsvp`, 16 KiB for sign-in, 4 KiB for refresh. The reused web routes answer `413` |

Unknown paths under `/api/mobile/v1` return a JSON `NOT_FOUND` envelope, so a path typo does not look like a network failure.

## Offline and idempotency

Only one creation call takes an idempotency key, and the rest are not generically retry-safe. Design around that:

- **Reads can be cached.** Responses are `no-store` for shared caches, so the cache is your client's own. The Android app, for example, caches the signed-in user's own tickets in Room.
- **Check-in is the offline workflow.** `GET /orgs/:orgSlug/events/:eventId/check-in/roster` (for people with `CHECK_IN`) returns confirmed, waitlisted and pending guests. Match scans against `scanCodeHash` (1.12.0), `ticketTokenHash` and `passScanCodeHash` (1.4.0): parse the scanned code as the server does for `rawInput`, take the SHA-256 of the exact value (UTF-8) as lowercase hex, and compare. Store only the hashes. The raw `ticketToken` (since 1.12.0 the check-in code, never the ticket token) and `passScanCode` in the roster are deprecated and will be removed, so do not build on them. Download the roster again after a server upgrade to 1.12.0, or new QR codes will not match offline. Store the roster encrypted, and delete it after the event. Queue scans while offline and upload them with `POST .../check-in/sync`: 1 to 500 entries of `{ rsvpId, checkedInAt, force?, clientMutationId?, day? }`.
- **What sync guarantees.** The server checks each entry. `syncedIds` were recorded, `alreadyCheckedInIds` were already checked in (so retrying a batch after a lost response is safe), and `failed` carries a per-entry `error`. On events with per-day check-in the answer also lists `completedMutationIds`, and `failed` entries carry `clientMutationId` and `day`, so the queue can be cleared per entry. An entry scanned before the latest undo of the same registration (and day) is not applied: it comes back in `failed` and is left out of `completedMutationIds`, so keep it queued and show its reason. A repeated entry inside one batch fails. A `checkedInAt` outside the window from 24 hours before the start to the earlier of five minutes from now and one hour after the end also fails. `clientMutationId` (8 to 128 characters) is optional, and the server makes one up when it is missing. Each entry that needs a write is charged to the caller's own sync allowance of 300 a minute, separate from live scans. Entries over it come back in `failed` with "Too many check-ins to sync at once. The rest will sync in a minute.", so keep them queued and send them again later.
- **Broadcasts take an `Idempotency-Key` (1.5.0).** Make one key per message the organiser sends (8 to 100 characters of letters, digits, `-` and `_`), and send the same key when retrying that request. A retry with the same key and message returns the broadcast already queued instead of emailing everyone twice, and the same key with a different message is `409 CONFLICT`. An older server ignores the header.
- **Everything else.** Registration, approvals and similar calls are protected by server rules (one registration per person per event, status checks, capacity transactions), not by a request key. After an ambiguous failure, read the resource before you repeat a write. A guest registration cannot be read back, because the answer has no registration id: the person checks their email.
- **Do not put tokens in logs.** Access and refresh tokens, ticket tokens and station PINs must never be logged or persisted unencrypted.

## Upgrading a client written for contract 1.0.0

Every change since 1.0.0 is additive or keeps the old response shape, so an old client keeps working. These are the changes a client should make. The first three are the ones the server's `CHANGELOG.md` upgrade notes ask of the Android app:

| Change | Why |
| --- | --- |
| Show "Check your email" after a guest registration, and never store an empty `rsvpId` | Guests no longer receive a ticket or registration id in the answer |
| Send the bearer on the feedback form and on `POST /api/feedback` | Invite-only events now require it, and certificates come back at once only for the signed-in person's own registration |
| Match offline scans against `scanCodeHash`, `ticketTokenHash` and `passScanCodeHash` | The raw roster fields are deprecated, and since 1.12.0 the raw `ticketToken` holds the check-in code, so matching it no longer finds QR codes that hold the ticket token |
| Draw `Registration.scanCode` as the ticket's QR (1.12.0) | A QR drawn from `ticketToken` still checks in, but it contains the ticket link |
| Send an `Idempotency-Key` on broadcasts | A retried send no longer emails the audience twice |
| Store the session's `deviceToken` per account and send it as `X-Yuyu-Device-Token` on password sign-in (1.6.0) | Attempts on the account from many other addresses can then no longer pause its owner's sign-in in your app. Keep it across sign-out, replace it when a new one arrives, never log it |
| Keep exactly one refresh in flight, and treat a refused refresh as the end of the session | Reuse of any old refresh token now revokes the session, and sessions end 180 days after sign-in |
| Link `event.eventGroup.url`, show `notAtMainEntryToday`, and support `day` on per-day events | Event groups and per-day check-in (1.1.0 to 1.3.0) |
| Treat a door-station `401` for an unknown or switched-off station as access lost | The station now answers those exactly like a wrong PIN |

## Generate and test with the spec and fixtures

### Generate types or a client

OpenAPI 3.1 uses JSON Schema 2020-12 (for example `type: [string, "null"]`), and generator support for 3.1 varies, so pick a tool that supports it and review the output. For example, with `openapi-typescript`:

```bash
npx openapi-typescript docs/mobile-api.openapi.yaml -o mobile-api.d.ts
```

The spec describes envelopes as separate `...Response` schemas with `ok` as a constant, so generated types already contain the `{ ok: true, data }` shape. Wrap the error branch yourself with the `ErrorEnvelope` schema.

### Check your decoders against the fixtures

Both official clients copy the fixtures into their tests and decode each one strictly, so a server change fails the client build. The iOS repository does it with `scripts/sync-contract.sh` and `ContractTests`, and Android with `FixtureContractTest`. You can do the same in any language. In TypeScript, validate the fixtures against the spec with a standard validator, exactly as the server's contract test does:

```ts
// contract.test.ts (vitest): npm i -D ajv ajv-formats js-yaml
import { readFileSync } from "node:fs";
import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { load } from "js-yaml";
import { expect, it } from "vitest";

const spec = load(readFileSync("docs/mobile-api.openapi.yaml", "utf8")) as { components: object };
const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats(ajv);
ajv.addSchema({ $id: "openapi", components: spec.components });

it("session.json matches SessionResponse", () => {
  const value = JSON.parse(readFileSync("docs/mobile-api-fixtures/session.json", "utf8"));
  const check = ajv.compile({ $ref: "openapi#/components/schemas/SessionResponse" });
  expect(check(value) ? [] : check.errors).toEqual([]);
});
```

Then decode each fixture with your own models and assert the fields you use. To run against a live server, follow the Yuyu [local setup](/start/local-setup), or the iOS repository's `dev-server` stack, which starts Yuyu with PostgreSQL, Redis, MinIO and Mailpit and seeds demo accounts. See [Android and iOS apps](/build/mobile-apps).

### Keep your copy current

Copy `docs/mobile-api.openapi.yaml` and `docs/mobile-api-fixtures/` from the Yuyu repository when you upgrade. The existing app repositories show why: a copy lags the server until someone syncs it. On 23 December 2026 the iOS repository's copy still predated the team, judging, per-day and event-group additions, while the Android copy had just been brought up to the server's `1.5.0`. The version of the contract you build against is whatever your target instance runs, so keep the decoders lenient.

## Links into the app

If your client opens Yuyu links, the server serves `GET /.well-known/assetlinks.json` (package `com.twilighty.yuyu`, from `ANDROID_APP_SHA256_CERT_FINGERPRINTS`) and `GET /.well-known/apple-app-site-association` (from `APPLE_APP_IDS`, form `TEAMID.bundle.id`). Both are empty until configured. The paths to claim are exactly `/ticket/*`, `/*/*/feedback` and `/*/*` (`/:orgSlug/:eventSlug`). The iOS association lists its exclusions before these claims, because Apple's `*` also matches `/`: the bearer-link pages (`/pass/*`, `/speaker/*`, `/sponsor/*`, `/proposal/*`, `/my-data/*`, `/display/*`, `/follow/*`, `/email/*`, `/cal/*`, `/team/*`, `/submit/*`, `/attend/*`, `/crew/*`), the account, dashboard and sign-in pages, every path of four or more segments, and every three-segment path except `/*/*/feedback` stay in the browser (`lib/mobile/appLinks.ts`; `tests/unit/mobile-app-links.test.ts` walks `app/` and fails when any other route is claimed). Android manifest filters cannot express exclusions, so an Android client declares the three claimed shapes and hands any URL whose first segment is an excluded one (or whose second segment is `g`, `i` or `calendar.ics`) back to the browser; `docs/MOBILE_API.md` lists the segments. Event short links are deliberately not claimed. A fork with its own apps changes the package and bundle id in those variables. See `docs/MOBILE_API.md`, "App links".

## Checklist

- [ ] The instance address is normalised, `https` is enforced outside local development, and `/auth/config` is read first
- [ ] Tokens are stored only in secure storage and never logged
- [ ] One in-flight refresh at a time, and the rotated tokens are saved before anything else
- [ ] Only a rejected `/auth/refresh` signs the user out
- [ ] `error.message` is shown, `fieldErrors` mapped, and unknown codes fall back to the status
- [ ] Production decoders ignore unknown fields. Tests decode every fixture strictly
- [ ] Offline check-in uses the roster hashes and `check-in/sync`, stores no raw ticket codes, and handles `alreadyCheckedInIds`, `failed` and, on per-day events, `completedMutationIds`
- [ ] A guest registration shows "Check your email", not a ticket
- [ ] The bearer is sent on the feedback form and `POST /api/feedback`, and web routes get `Content-Type: application/json` and no `Origin`
- [ ] Broadcast sends carry one `Idempotency-Key` per message
- [ ] No permission decisions are made only on the client

## Further reading

- [Mobile API](/api/mobile-api) and [Auth and sessions](/architecture/auth-and-sessions)
- [Android and iOS apps](/build/mobile-apps)
- [Extend the APIs](/guides/extend-the-apis) if the client needs an endpoint that does not exist
- [docs/MOBILE_API.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/MOBILE_API.md)
- [docs/mobile-api.openapi.yaml](https://github.com/twilighty-abhi/yuyu/blob/main/docs/mobile-api.openapi.yaml)
