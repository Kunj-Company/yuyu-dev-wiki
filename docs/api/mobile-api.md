# Mobile API

`/api/mobile/v1` is the user-authenticated REST API behind the Yuyu Android and iOS apps. Callers are ordinary Yuyu users, not machine clients. Their permissions are resolved exactly as on the website, and every mutation calls the same `lib/core/*` function as the matching Server Action, so tenancy, role checks, capacity transactions, rate limits, emails, webhooks and audit behave identically. The contract is pinned by an OpenAPI 3.1 spec, JSON fixtures and a contract test that fails on any drift.

## Key files

| Path | Role |
| --- | --- |
| `app/api/mobile/v1/**/route.ts` | Route handlers, one per path |
| `app/api/mobile/v1/[...path]/route.ts` | Catch-all returning the JSON `NOT_FOUND` envelope for unknown paths |
| `lib/mobile/route.ts` | `mobileRoute` (public or optional auth) and `authedMobileRoute` (bearer required, per-user limit) |
| `lib/mobile/eventRoute.ts` | `eventRoute`: an authed route scoped to one visible event, with an optional permission predicate |
| `lib/mobile/judging.ts` | `judgingRoute` for judge-only routes |
| `lib/mobile/http.ts` | Envelope (`mobileOk`, `mobileError`), error codes and statuses, `classifyActionError`, the bounded JSON reader `readJsonBody` |
| `lib/mobile/schemas.ts` | Strict Zod response schemas |
| `lib/mobile/dto.ts` | DTO builders and envelope schemas used by the contract test |
| `lib/mobile/tokens.ts` | Token prefixes, TTLs, hashing, shape checks |
| `lib/mobileAuth.ts` | `issueMobileSession`, `refreshMobileSession`, `requireMobileUser`, `optionalMobileUser`, `revokeMobileSession` |
| `lib/mobile/organiser.ts` | `resolveEventContext` and `EventPermissions` |
| `lib/rateLimitIdentity.ts` | Gives a well-formed access token its own proxy rate-limit bucket, keyed by the token's digest |
| `lib/sameOriginGuard.ts`, `lib/boundedBody.ts` | Origin, content-type and body-size rules of the reused web routes (`POST /api/feedback`, `POST /api/check-in/station`) |
| `docs/mobile-api.openapi.yaml` | OpenAPI 3.1 contract |
| `docs/mobile-api-fixtures/*.json` | Example responses, validated by the contract test |
| `tests/unit/mobile-api-contract.test.ts` | Spec, fixtures, Zod schemas and routes must agree |

## Base URL and conventions

- Base URL: the instance origin (`NEXT_PUBLIC_BASE_URL`) plus `/api/mobile/v1`. The OpenAPI `servers` entry uses `{baseUrl}`, defaulting to `https://yuyu.example`.
- JSON in and out. Every response carries `Cache-Control: no-store`.
- Success envelope: `{ "ok": true, "data": ... }`.
- Failure envelope: `{ "ok": false, "error": { "code", "message", "fieldErrors"? } }`. `message` is the website's UI-safe text, so apps can show it as is.
- Timestamps are ISO-8601 UTC. Event times include an IANA `timezone`.
- Image and link URLs are absolute. Uploaded images are public derivatives served from `/api/uploads/...`.
- Never log or persist access tokens, refresh tokens, ticket tokens or station PINs.
- Request bodies are read with a size limit (`readJsonBody` in `lib/mobile/http.ts`): 256 KiB by default, 128 KiB on `POST /rsvp`, 16 KiB on `POST /auth/login` and `/auth/google`, and 4 KiB on `POST /auth/refresh`. A larger body, declared or streamed, is refused with `400 INVALID_REQUEST` ("Request is too large.") before it is parsed. The mobile routes answer in the envelope, so they never send `413`. Only the reused web routes below do.
- The mobile routes need no `Origin` header and no cookies. Bearer-authenticated handlers are not covered by the same-origin guard of the cookie routes (`docs/SECURITY.md`).
- Query values are refused with a plain-text `400` by the proxy when they contain a NUL byte, and so are paths containing a control character. The body is `Bad request.`, not the envelope.

## Contract versions

`info.version` in `docs/mobile-api.openapi.yaml` is **1.12.0**. Every bump so far is additive, so a client written for 1.0.0 still works against a newer server. The history is at the top of the OpenAPI file:

| Version | Adds | What a client should do |
| --- | --- | --- |
| 1.0.0 | The contract described on this page | |
| 1.1.0 | Per-day check-in for multi-day events (`docs/DAILY_CHECK_IN.md`): an optional `day` on check-in requests, and per-day fields on responses (`dailyCheckIn`, `checkInDays`, `checkInDay`, `firstCheckedInAt`, `dayCheckIns`, roster `rosterDay`, `timezone`, `checkInDayStartMinute`, sync `completedMutationIds`) | Offer a day picker when `event.dailyCheckIn` is true. Older clients check people in for today |
| 1.2.0 | `notAtMainEntryToday: true` on check-in results and previews at an event-group activity whose pass has no main-entry check-in today | Show it as a note. It never blocks entry |
| 1.3.0 | `event.eventGroup` (`EventGroupLink`: `title`, absolute `url`, `entry` of `registration`, `walk_in` or `both`) on the public event, for an event in a published event group | Link to the group page. `registrationOpen` stays `false` and `POST /rsvp` still answers `PASS_REQUIRED` |
| 1.4.0 | `ticketTokenHash` and `passScanCodeHash` (SHA-256 of the raw value, lowercase hex) on offline roster rows. The raw `ticketToken` and `passScanCode` there are deprecated | Hash each parsed scan and match the hashes. Store only the hashes. The raw fields are removed after the Android release that matches hashes |
| 1.5.0 | An optional `Idempotency-Key` request header on `POST …/broadcasts` | Send a new key per message, and the same key when retrying it |
| 1.6.0 | An optional `deviceToken` (`ykd_…`) on every `Session`, and an optional `X-Yuyu-Device-Token` request header on `POST /auth/login` | Store the token per account and send it on password sign-in. See [Known-device token](#known-device-token-1-6-0) |
| 1.7.0 | Add walk-in for individual events outside an event group: `GET` and `POST …/check-in/walk-ins` ([On-the-spot registration](/features/walk-ins)) | Offer **Add walk-in** when the `GET` answers `available: true`; offer the over-capacity choice only when `canOverride` is true |
| 1.8.0 | The personal agenda: `GET /me/registrations/:rsvpId/agenda`, and `PUT`/`DELETE` `/me/registrations/:rsvpId/agenda/:sessionId` ([Personal agenda](/features/personal-agenda)) | Offer stars on the programme when the agenda answers `open: true`. New paths only |
| 1.9.0 | Check-in lists and room mode: `GET …/check-in/lists`, `POST …/check-in/lists/:listId` with `/undo`, `/lookup` and `/guests`, `POST …/check-in/rooms/:trackId`, and the error code `NO_SESSION` ([Session check-in](/features/session-check-in)) | Offer lists and rooms at the desk. Show `NO_SESSION`'s message, which names the next session |
| 1.10.0 | Push notifications in the apps: `GET`/`POST /me/push-devices`, `PATCH`/`DELETE /me/push-devices/{deviceId}` ([Push notifications](/features/push-notifications#the-yuyu-apps-mobile-api-1-10-0)) | Register the FCM or APNs token after every sign-in and whenever the platform issues a new one; open `data.url` (Android) or `url` (iOS) on tap |
| 1.11.0 | Reserved for pulled notifications | |
| 1.12.0 | The check-in code: `scanCode` on `Registration`, on the `POST /rsvp` result and on `myRsvp` of a public event; `scanCodeHash` on offline roster rows, where `passScanCodeHash` is now always present and the deprecated raw `ticketToken` holds the check-in code; `rawInput` accepts a check-in code or a ticket token ([Tickets & check-in](/features/tickets-and-check-in#ticket-token-and-check-in-code)) | Draw `scanCode` as the ticket's QR instead of `ticketToken`, and match offline scans against all three roster hashes. An app that matches roster hashes keeps working unchanged |

Event groups also added, without a version entry of their own, the error codes `PASS_REQUIRED` and `NOT_REGISTERED`, an optional `passScanCode` on roster rows and an optional roster flag `isGrouped`. Clients must ignore fields they do not know and fall back to the HTTP status for unknown codes.

Behaviour also changed without a version bump in the December 2026 security release, because no field changed shape: guest registrations no longer return a ticket, invite-only feedback needs the bearer, refresh-token reuse is detected for the whole life of a session, sessions end 180 days after sign-in, and the door station answers 401 for a station that is off or unknown. Each is described below. The server's `CHANGELOG.md` ("Upgrade notes", item 13) lists them for app developers.

## Authentication

| Token | Prefix | Lifetime | Notes |
| --- | --- | --- | --- |
| Access | `yma_` + 43 base64url characters | 15 minutes (`ACCESS_TOKEN_TTL_MS`) | Sent as `Authorization: Bearer yma_…` |
| Refresh | `ymr_` + 43 base64url characters | 60 days (`REFRESH_TOKEN_TTL_MS`) | Rotates on every refresh |
| Session | | 180 days after sign-in (`MOBILE_SESSION_MAX_LIFETIME_MS`) | However often it is refreshed. Returned expiries never pass this point |

Sessions are `MobileSession` rows that store only SHA-256 digests of the tokens. Each session is bound to the user's `sessionVersion`. A password change or reset, enabling or disabling MFA, or "sign out everywhere" bumps it, which invalidates mobile and web sessions together. Once a session reaches its 180-day limit, refresh answers `UNAUTHENTICATED` and the app must sign in again.

```mermaid
sequenceDiagram
  participant App
  participant API as /api/mobile/v1
  participant DB as MobileSession
  App->>API: POST /auth/login with email, password, optional totp
  API->>DB: store digests and sessionVersion
  API-->>App: Session with yma_ and ymr_ tokens
  App->>API: Bearer yma_ on each request
  API-->>App: 401 UNAUTHENTICATED once expired
  App->>API: POST /auth/refresh with ymr_
  API->>DB: rotate both tokens
  API-->>App: new Session
```

Refresh reuse (`refreshMobileSession` in `lib/mobileAuth.ts`):

- If a refresh succeeded but the response was lost, retrying with the token that the latest rotation replaced, within 30 seconds of that rotation (`REFRESH_REUSE_GRACE_MS`), gets a plain `UNAUTHENTICATED` without revoking anything, audited as `MOBILE_REFRESH_TOKEN_RETRY_REFUSED`. The app should then use the newest tokens it holds, or sign in again.
- Every replaced refresh-token digest is kept for the life of the session in `MobileRefreshTokenHistory`, written in the same transaction as the rotation. Presenting any of them outside that 30-second window revokes the whole session and is audited as `MOBILE_REFRESH_TOKEN_REUSED`.
- Two requests that race with the same refresh token cannot both rotate it: the update matches on the presented digest, so one wins and the other gets `UNAUTHENTICATED`. A client must therefore send one refresh at a time.
- Every refresh failure (unknown, expired, revoked, reused, version-stale, past the 180-day limit) is the same `UNAUTHENTICATED`. Client rule: on `401`, refresh once, then sign out only if the refresh itself is refused.

Retention (`lib/retention.ts`) drops the history of revoked and expired sessions, and history rows rotated away longer ago than a refresh token lives (60 days). A replay of such an old token is then refused as unknown, without revoking the session.

Sign-in sources:

- `POST /auth/login` uses the same credential verifier as web sign-in (`verifyPasswordCredentials` in `lib/credentialsAuth.ts`). `totp` accepts an authenticator code or a recovery code. A bad credential or malformed body gets `INVALID_REQUEST` with "Email or password is incorrect.". `MFA_REQUIRED` is returned only after a correct password. Sign-in limits and second-factor lockouts both answer `RATE_LIMITED`: after 5 wrong codes in a row the account waits 1 minute, doubling up to 15 minutes, and the answer carries that wait in `Retry-After` with the message "Too many incorrect codes. Try again in N minutes." (`lib/mfaLockout.ts`).
- An account with a pending deletion ([Account deletion](/features/account-deletion)) gets `INVALID_REQUEST` with an explanation pointing to the Keep my account email, only after a correct password and second factor. `issueMobileSession` also refuses it, so no sign-in path, Google included, issues a session while the deletion is pending.
- `POST /auth/google` takes `{ idToken }`. The token's signature is checked against Google's JWKS, along with the issuer, expiry and `email_verified`. `aud` must be the web client id or one of `GOOGLE_MOBILE_CLIENT_IDS`, and when it is the web client id, `azp` must be one of those mobile ids. **`GOOGLE_MOBILE_CLIENT_IDS` is required:** while it is unset the endpoint answers `FORBIDDEN` and `GET /auth/config` reports Google sign-in as disabled. The linking policy is the web's (`lib/googleSignIn.ts`): a Google identity links only to the account whose email equals the token's verified email, never to an existing password account whose email is unverified, and a first link to an account that has a password, or that is linked to another Google identity, also needs an address Google is authoritative for (`@gmail.com`, `@googlemail.com`, or a Workspace `hd` equal to the email's domain). Otherwise the answer is `FORBIDDEN` and the person signs in with their password. New links are audited as `GOOGLE_ACCOUNT_LINKED`.
- Each Google ID token signs in once. A digest of its `jti` is recorded in Redis (`googleIdTokenUse`, 70 minutes) and a reused token gets the same `401 UNAUTHENTICATED` as one that fails verification; without Redis in production the exchange is refused. An attempt that issues no session gives the token back. The route also applies the per-address `auth` sign-in limit itself, as well as the proxy. Apps should ask the platform for a new ID token on every attempt (the released Android app does, through Credential Manager). No nonce is required, and tokens without one are accepted. No contract shape changed; the OpenAPI `401` description now says "or was already used".

### Known-device token (1.6.0)

Password sign-in is limited per client address, per account and address, and per account across all addresses (see [Rate limits](#rate-limits-and-pagination)). Browsers that signed in before skip only the account-wide limit with a known-device cookie; the apps do the same with `deviceToken`:

- Every `Session` (password sign-in, Google sign-in, refresh) carries a fresh `deviceToken` (`ykd_…`, opaque, 180 days). The server signs it with `AUTH_SECRET` in its own HMAC domain, and it names a fingerprint of the account's normalised email (never the email), the user id and the user's current `sessionVersion` (`mobileDeviceToken` in `lib/knownDevice.ts`). Without a usable signing secret the session is returned without it.
- Store it in the app's encrypted storage, one per account. Replace it whenever a new one arrives, keep it across sign-out, and delete it when the account is removed from the app.
- On `POST /auth/login`, send the stored token for the email being signed in as `X-Yuyu-Device-Token`. When it is genuine, unexpired, issued for that email, the user id still owns the email and the `sessionVersion` is current, the attempt skips only the account-wide key (`signInAccount`); the per-address keys and every credential, verification and MFA check still apply (`lib/credentialsAuth.ts`). Anything else is ignored, never an error.
- A password change, password reset, turning MFA on or off, or "sign out everywhere" retires every earlier token. Signing out one device or revoking one session does not.
- It grants no access on its own and is never logged. It is a header rather than a body field so that a server before 1.6.0 ignores it instead of refusing an unknown field in the strict login body.

Only access-token and refresh-token failures share the generic `401`. The sign-in endpoints answer with their own codes, and an app should show their message rather than refresh or sign out.

Session fixture (`docs/mobile-api-fixtures/session.json`):

```json
{
  "ok": true,
  "data": {
    "accessToken": "yma_EXAMPLEaccessTokenEXAMPLEaccessTokenEXAMPL",
    "accessTokenExpiresAt": "2030-05-01T09:15:00.000Z",
    "refreshToken": "ymr_EXAMPLErefreshTokenEXAMPLErefreshTokenEXAM",
    "refreshTokenExpiresAt": "2030-06-30T09:00:00.000Z",
    "user": {
      "id": "cluser0000000000000000001",
      "name": "Ada Organiser",
      "email": "ada@example.test",
      "imageUrl": "https://yuyu.example/api/uploads/users/cluser0000000000000000001/profile-images/avatar.webp",
      "emailVerified": true,
      "mfaEnabled": false
    },
    "deviceToken": "ykd_EXAMPLEdeviceTokenPayloadEXAMPLE.EXAMPLEsignatureEXAMPLE"
  }
}
```

## Endpoints

Paths are relative to `/api/mobile/v1`. `…` stands for `/orgs/:orgSlug/events/:eventId`. "Auth" means `authedMobileRoute`. "Optional" means a valid bearer identifies the attendee, while an invalid one is `401`. Permission names refer to `EventPermissions`. Every mutation is re-checked by the shared core.

### Auth and me

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `POST` | `/auth/login` | none | Email, password and optional TOTP, returns a `Session` |
| `POST` | `/auth/google` | none | Google ID token, returns a `Session` |
| `POST` | `/auth/refresh` | none | Rotate tokens, returns a `Session` |
| `POST` | `/auth/logout` | Auth | Revoke this session |
| `POST` | `/auth/logout-all` | Auth | Bump `sessionVersion`, signing out all web and mobile sessions |
| `GET` | `/auth/config` | none | Instance name, Google config, sign-up enabled, base URL |
| `GET` | `/me` | Auth | User, organisations, collaborations, judging events |
| `PATCH` | `/me` | Auth | Update the display name |
| `GET` | `/me/registrations` | Auth | Upcoming, past and certificates (first 50 of each) |
| `GET` | `/me/registrations/:rsvpId/team` | Auth | The caller's team for one of their own RSVPs |
| `GET` | `/me/following` | Auth | Organisations the caller follows (`slug`, `name`, `logoUrl`, `followingSince`): follows tied to the account and those made with its verified address ([Follow an organisation](/features/followers)) |
| `PUT`, `DELETE` | `/me/following/:orgSlug` | Auth | Follow (`following`, or `confirmation_sent` for an unverified account) and unfollow. Idempotent, `NOT_FOUND` for an unknown organisation, `follow` rate limit shared with the website |
| `GET` | `/me/registrations/:rsvpId/agenda` | Auth | The caller's agenda for one of their own registrations: `{ open, sessions }`, each session with `clashesWith` (1.8.0) |
| `PUT`, `DELETE` | `/me/registrations/:rsvpId/agenda/:sessionId` | Auth | Star or unstar a published session; answers the updated agenda. Starring on a closed agenda is `CONFLICT`; unstarring always works. `agenda` rate limit (1.8.0) |
| `POST` | `/me/registrations/:rsvpId/cancel` | Auth | Cancel one of the caller's own RSVPs. A parent's registration with children registered on the web answers `CONFLICT` naming them: the app can't confirm the whole family. Crew tickets and sponsor staff passes are refused like on the web |
| `GET` | `/me/push-devices` | Auth | Which app channels are on, the categories, and the account's devices (`thisApp` marks this session's phone). Never an endpoint or token (1.10.0) |
| `POST` | `/me/push-devices` | Auth | Register this phone: `platform` (`android` or `ios`), `token`, optional `deviceName`. Idempotent; `409 CONFLICT` when the channel is off. `pushDevice` limit (1.10.0) |
| `PATCH`, `DELETE` | `/me/push-devices/:deviceId` | Auth | Set the categories a device turned off, or remove it. Another account's device is `NOT_FOUND` (1.10.0) |

`GET /me` lists only the grants the app can act on: the web-only grants (`JUDGE`, `MANAGE_VOLUNTEERS`, `MANAGE_SPONSORS`, `REVIEW_PROPOSALS` and `MANAGE_SPEAKERS`) are left out of `collaborations`, and a grant made only of them opens no organiser route (`lib/mobile/permissions.ts`).

### Public

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/public/discover?cursor=&limit=` | none | Listed upcoming events, `limit` 1 to 50 (default 20). Also subject to the per-IP `search` bucket (60 per minute) |
| `GET` | `/public/search?q=` | none | Same predicate and 48-result cap as `GET /api/search`. Also subject to the per-IP `search` bucket (60 per minute) |
| `GET` | `/public/short/:code` | none | Resolve an event short link to `{ orgSlug, eventSlug }`. An event group's code is `NOT_FOUND` |
| `GET` | `/public/events/:orgSlug/:eventSlug` | Optional | Public event, registration form, programme, speakers |
| `GET` | `/public/events/:orgSlug/:eventSlug/feedback` | Optional | Open feedback form definition. Follows the event page's audience rule, so an invite-only event needs the invited user's bearer, and anything the caller may not see is `NOT_FOUND` |
| `POST` | `/rsvp` | Optional | Register (same service and limits as `POST /api/rsvp`). Always solo on team events. A guest (no bearer) always gets `rsvpId: ""` and `ticketToken: null`: see [Guest registrations](#guest-registrations). A signed-in result carries `scanCode` beside `ticketToken` when confirmed (1.12.0) |

In `/public/discover`, `/public/search` and `/public/events/...`, an online event's `location` is `""` (`withoutMeetingLink` in `lib/mobile/publicEvents.ts`). Its stored location is the meeting link, which only a confirmed guest gets, on the ticket page ([Online meeting links](/features/tickets-and-check-in#online-meeting-links)). Show "Online event" for it. `/me/registrations` gives it only for a `CONFIRMED` registration (`""` for an online event otherwise, `locationForRegistration` in `lib/onlineJoinLink.ts`), as does a group pass page; the organiser routes keep the stored value.

### Organiser

| Method | Path | Permission | Purpose |
| --- | --- | --- | --- |
| `GET` | `/orgs/:orgSlug/events?filter=upcoming\|past\|all` | Member or collaborator | Events with `counts` and `myPermissions` (up to 200) |
| `GET` | `…` | Visible event | Event detail, counts, permissions |
| `GET` | `…/guests` | `manageRegistrations` or `checkIn` | Paged guest list (`limit` 1 to 100, default 50) |
| `POST` | `…/guests` | Registration managers (core) | Add a guest manually, returns `201` |
| `GET` | `…/guests/:rsvpId` | `manageRegistrations` or `checkIn` | Guest with answers |
| `DELETE` | `…/guests/:rsvpId` | Registration managers (core) | Remove, returns `{ undoId }` (five-minute undo) |
| `POST` | `…/guests/restore` | Registration managers (core) | Undo a removal |
| `POST` | `…/guests/:rsvpId/approve`, `/reject`, `/promote`, `/reaccept` | Registration managers (core) | Status changes. A team member is refused with `TEAM_MEMBER`. A guest in a family moves with the whole family, only when there are places for all of them (`CONFLICT` otherwise) |
| `GET` | `…/teams` | `canManageRegistrationsFor` | Paged teams with counts |
| `POST` | `…/teams/:teamId/approve`, `/reject`, `/promote` | `canManageRegistrationsFor` | Whole-team status change |
| `POST` | `…/check-in/preview` | `CHECK_IN` (core) | Look up a ticket or RSVP without committing |
| `POST` | `…/check-in` | `CHECK_IN` (core) | Check in by `rawInput` or `rsvpId`. `NEEDS_FORCE` allows an override |
| `POST` | `…/check-in/undo` | `CHECK_IN` (core) | Undo a check-in |
| `GET` | `…/check-in/lookup?q=` | `CHECK_IN` (core) | Name, email or team search, `q` 2 to 200 characters (up to 12 rows) |
| `GET` | `…/check-in/stats` | `checkIn` | Confirmed, checked in, ten most recent |
| `GET` | `…/check-in/roster` | `CHECK_IN` (core) | Offline roster with `scanCodeHash` (1.12.0), `ticketTokenHash` and `passScanCodeHash` (1.4.0), plus the deprecated raw `ticketToken` (the check-in code since 1.12.0) and `passScanCode` |
| `GET` | `…/check-in/walk-ins` | `checkIn` | Whether this person can add walk-ins here, the Ask at the door questions, places taken, `capacity`, `full`, `canOverride` (1.7.0) |
| `POST` | `…/check-in/walk-ins` | `checkIn`, and registration management to override (core, under the `Event` row lock) | Register, confirm and check in a walk-in (`name`, optional `email`, `answers`, `overrideCapacity`, `day`); `201`. Never returns the ticket token (1.7.0) |
| `POST` | `…/check-in/sync` | `CHECK_IN` (core) | Upload 1 to 500 offline check-ins. Each item that needs a write is charged to the caller's `checkinSync` allowance (300 a minute), and items over it come back in `failed` to retry later |
| `GET` | `…/check-in/lists` | `checkIn` (core) | Open check-in lists (organisers' own, then session lists by live start) with collected and eligible counts, and each room's current and next session (1.9.0). `search` rate limit |
| `POST` | `…/check-in/lists/:listId` | `checkIn` (core) | Check a guest in to one list by `rawInput` or `rsvpId`, with the web list desk's rules (entry first, waitlist `NEEDS_FORCE`, archived lists `CONFLICT`). A repeat answers `alreadyCheckedIn: true` (1.9.0) |
| `POST` | `…/check-in/lists/:listId/undo` | `checkIn` (core) | Undo a list check-in (1.9.0) |
| `GET` | `…/check-in/lists/:listId/lookup?q=`, `…/check-in/lists/:listId/guests?filter=&q=&cursor=` | `checkIn` (core) | Search (up to 12 rows) and the paged list roster, 100 a page (1.9.0) |
| `POST` | `…/check-in/rooms/:trackId` | `checkIn` (core) | Room mode: the server picks the session open in that room now from its own clock and the live programme. Nothing open is `NO_SESSION` (1.9.0) |
| `GET` | `…/broadcasts/meta` | `sendEmails` | Templates, designs, placeholders, last 20 sends |
| `POST` | `…/broadcasts/count`, `/preview`, `/test` | Admin (core) | Audience count, rendered preview, test to own inbox |
| `POST` | `…/broadcasts` | Admin (core) | Queue a broadcast, returns `201`. Optional `Idempotency-Key` header (1.5.0) |
| `GET` | `…/schedule` | Any organiser of the event | Programme with delays and effective times |
| `POST` | `…/schedule/sessions/:sessionId/delay` | `PUBLISH_AND_SCHEDULE` or admin | Set a delay of 0 to 1440 minutes |
| `POST` | `…/feedback/state` | Admin (core) | Open or close the feedback form |
| `POST` | `…/registration/state` | Admin (core) | Close or reopen sign-ups |

"Registration managers (core)" means the shared RSVP cores decide, using `canManageRegistrationsFor` (organisation `events.manage` or `guests.manage`, or the event's `MANAGE_REGISTRATIONS` grant). The `manageRegistrations` flag returned to the app follows only the organisation permissions in this contract version, so the app hides those controls from grant holders. "Admin (core)" means the core requires the matching organisation permission (`guests.email` for broadcasts, `events.manage` for feedback, `events.publish` for the registration window), which owners, admins and [custom roles](/features/custom-roles) can hold. The grants `JUDGE`, `REVIEW_PROPOSALS`, `MANAGE_SPEAKERS`, `MANAGE_SPONSORS` and `MANAGE_VOLUNTEERS` are web-only: `GET /me` leaves them out of collaborations, and a grant made only of them opens no organiser route.

### Judging

All judging routes use `judgingRoute` (`resolveJudgeContext`: organisation `events.manage`, or the event's `JUDGE` grant). An event without submissions switched on is `NOT_FOUND`.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `…/judging/submissions?filter=&q=&cursor=` | Projects this judge may score, 25 per page |
| `GET` | `…/judging/next` | Server-picked next project |
| `GET` | `…/judging/criteria` | Rubric and judging status |
| `GET` | `…/judging/submissions/:submissionId` | Detail with the caller's own scores only |
| `PUT` | `…/judging/submissions/:submissionId/scores` | Save draft scores and comment |
| `POST` | `…/judging/submissions/:submissionId/review` | Submit the review |

### Reused web endpoints

These existing web endpoints are reused and keep their own response formats, not the envelope: `GET /api/ticket/:token/status`, `GET /api/ticket/:token/events` (SSE), `POST /api/feedback`, `GET /api/feedback/certificate/:token` and `POST /api/check-in/station`.

The two `POST`s are cookie routes for the website, so they are guarded against cross-site browser requests (`lib/sameOriginGuard.ts`) and read bounded bodies (`lib/boundedBody.ts`). What a native client must send:

| Rule | Answer when broken |
| --- | --- |
| `Content-Type: application/json` (parameters such as `charset` are allowed) | `415` |
| No `Origin` and no `Sec-Fetch-Site` header, which native HTTP clients do not send. A request with `Sec-Fetch-Site` other than `same-origin`, or an `Origin` other than the instance's own, is treated as cross-site | `403` |
| A body of at most 128 KiB (`/api/feedback`) or 16 KiB (`/api/check-in/station`), declared or streamed | `413` |

These answers are `{ "ok": false, "error": "<message>" }`. Other behaviour an app depends on:

- **Feedback.** Send the bearer token on `POST /api/feedback`, as on the form endpoint. It opens an invite-only event's form, and on a certificate form it returns the certificate token for the signed-in user's own confirmed registration (or `"certificateNotice": "checked-in-only"` with a null token when the form gives certificates only to guests who checked in). Without the bearer, an invite-only event gets the same `400` as an event without an open form, and a typed `email` never returns a token: every address gets the same answer, and a matching registration's own address is emailed a signed link to claim the certificate (at most 3 a day per mailbox and event, `certificateMail`, and none while a link sent in the last day is still unclaimed). Too many submissions answer `429` "Too many attempts. Try again shortly." (the `feedback` bucket, 8 a minute per client address and per typed email), without `Retry-After`. Older builds that post without the bearer keep working for public events.
- **Door station.** An unknown event, a station that is off or has expired, and a draft, offline or cancelled event all answer exactly like a wrong PIN, with `401`, which apps already treat as access lost. `429` answers carry `Retry-After: 60`. Station search needs a name or one whole email address. Keep a separate cookie jar per station.
- **Live ticket.** Everything under `/api/ticket/:token/` is sent with `Referrer-Policy: no-referrer`. At most 4 live streams per ticket are kept (a new one replaces the oldest) and 200 per client address (`429` beyond that), so fall back to the status route and back off.

### Guest registrations

`POST /rsvp` without a bearer is the guest flow. Since the December 2026 security release a guest's answer never contains the registration id or the ticket, which go only to the email address:

```json
{ "ok": true, "data": { "rsvpId": "", "status": "CONFIRMED", "ticketToken": null } }
```

A new address, an address already registered for the event (any letter case) and an address that belongs to an account all get the same answer, with the status a new registration would get. No second registration is made. A registered address is emailed its ticket again, and an account's address gets a "sign in to register" email, at most once per address and event every 15 minutes (`registrationNotice`). So a client must not read a guest's `CONFIRMED` as "you have a ticket": show a neutral "Check your email" message naming the address, and never store the empty `rsvpId`. Signed-in callers are unchanged: they get their own `rsvpId` and, when `CONFIRMED`, their ticket. One who is already registered, by account or by the account's email, gets `CONFLICT`.

Every `POST /rsvp`, signed in or not, counts against `rsvpIp` (100 a minute per client address). A request with a guest email also counts against `rsvpEmail` (10 a minute per mailbox, ignoring `+tags` and Gmail dots) and `rsvpIpDaily` (1,000 a day per client address), and is refused while the mailbox's longer caps are full: `rsvpEmailHourly` (60 an hour) and `rsvpEmailDaily` (120 a day), counted only when a sign-up queues an email to the address. `RATE_LIMITED` carries `Retry-After`: 60 for the per-address minute limit, the time left in the day for the daily one, and a fixed 900 for every mailbox refusal (minute, hour or day), which share one message. An event in an event group answers `PASS_REQUIRED`, and a teams-only event `TEAM_REQUIRED`.

Registering children is **web only**: the route takes no `children` option and ignores any `children` or `guardianConsent` field, so it always registers one person. Web-only refusals such as `HAS_CHILDREN` reach the app as `CONFLICT` with their message, so the error-code list does not grow.

### Example: guest list

`GET …/guests` (`docs/mobile-api-fixtures/guests.json`):

```json
{
  "ok": true,
  "data": {
    "guests": [
      { "rsvpId": "clrsvp000000000000000011", "displayName": "Grace Guest", "email": "grace@example.test", "status": "CONFIRMED", "checkedInAt": "2030-05-10T17:04:00.000Z", "registeredAt": "2030-04-10T10:00:00.000Z", "isGuest": true, "teamName": "Byte Club" },
      { "rsvpId": "clrsvp000000000000000012", "displayName": "Linus Member", "email": "linus@example.test", "status": "PENDING_APPROVAL", "checkedInAt": null, "registeredAt": "2030-04-09T10:00:00.000Z", "isGuest": false }
    ],
    "nextCursor": "eyJ2IjoxLCJ0aW1lc3RhbXAiOiIyMDMwLTA0LTA5VDEwOjAwOjAwLjAwMFoiLCJpZCI6ImNscnN2cDAwMDAwMDAwMDAwMDAwMDEyIn0"
  }
}
```

### Example: check-in

```http
POST /api/mobile/v1/orgs/acme/events/clevent0001/check-in HTTP/1.1
Authorization: Bearer yma_…
Content-Type: application/json

{ "rawInput": "<QR payload, ticket URL or typed code>", "force": false }
```

The body must contain exactly one of `rawInput` and `rsvpId`. Check-in by `rawInput` is recorded with source `mobile-scan`, and by `rsvpId` with `mobile-manual`. Both commit through `commitCheckInProjection`, so the live ticket updates exactly as for web check-ins. The preview response (`check-in-preview.json`) shows the override gate:

```json
{
  "ok": true,
  "data": {
    "rsvpId": "clrsvp000000000000000013",
    "displayName": "Wait Listed",
    "email": "wait@example.test",
    "status": "WAITLISTED",
    "alreadyCheckedIn": false,
    "checkedInAt": null,
    "checkInDetails": [{ "label": "T-shirt size", "value": "M" }],
    "registrationDetails": [{ "label": "T-shirt size", "value": "M" }, { "label": "Company", "value": "Example Ltd" }],
    "teamName": "Byte Club",
    "gate": { "ok": false, "reason": "Guest is on the waitlist — use “Override” to check in at the door.", "needsForce": true }
  }
}
```

A valid event-group pass that has no registration at this event answers `NOT_REGISTERED` (409). Passes from other groups or organisations get the unknown-ticket answer.

### Offline roster and sync

`GET …/check-in/roster` returns confirmed, waitlisted and pending guests. A registration can be scanned by three different codes, and each row carries the SHA-256 of each exact raw value (UTF-8), as lowercase hex: `scanCodeHash` (1.12.0; the registration's check-in code, which its QR holds), `ticketTokenHash` (1.4.0; the ticket token, which QR codes issued before 1.12.0 hold) and `passScanCodeHash` (1.4.0; the event-group pass QR, and since 1.12.0 always present: for an ordinary registration it repeats `scanCodeHash`). Parse a scan exactly as for `rawInput`, hash the result and compare it with all three hashes, and store only the hashes. The raw `ticketToken` and `passScanCode` are still sent for older apps but are deprecated. Since 1.12.0 the raw `ticketToken` holds the registration's check-in code, never the ticket token, which opens and cancels a ticket and which a door volunteer's device does not need; the field keeps its name and stays a required string. The web offline desk receives only the hashes. An app that matches by hash finds older QR codes through `ticketTokenHash` and new ones because a check-in code has the pass-code shape and its hash is in `passScanCodeHash`. An app that matches the raw `ticketToken` finds new QR codes offline; for an older QR it needs a connection, where `rawInput` accepts both. A roster downloaded before the server's upgrade must be downloaded again before new QR codes match offline. `isGrouped: true` on the roster means a pass-shaped code that matches no row should be checked online.

`POST …/check-in/sync` takes 1 to 500 items of `{ rsvpId, checkedInAt, force?, clientMutationId?, day? }`. The server generates a `clientMutationId` when the app sends none. Items already checked in (for their day) are answered from one read without a write. Every item that needs a write is charged to the caller's `checkinSync` allowance (300 a minute per user, kept apart from live scans so a backlog never refuses them). Items beyond it come back in `failed` with "Too many check-ins to sync at once. The rest will sync in a minute." and nothing is written for them, so keep them queued and send them again later. A `checkedInAt` earlier than 24 hours before the start, or later than the earlier of five minutes from now and one hour after the end, fails as outside the operating window. An item scanned before the latest undo of the same registration (and day, on per-day events) is not applied: it comes back in `failed` with "This check-in was undone after it was scanned offline, so it wasn't applied. Check the guest in again if they are here." and is left out of `completedMutationIds`, so the app keeps it queued with the reason. The scan time is the device clock's `checkedInAt`. No contract change.

### Broadcast idempotency (1.5.0)

`POST …/broadcasts` accepts an optional `Idempotency-Key` header: 8 to 100 characters of `A-Z`, `a-z`, `0-9`, `-` and `_`. Make a new key for each message the organiser sends and reuse it when retrying that send. A retry with the same key and message returns `201` with the broadcast already queued (the same `broadcastId`) instead of emailing the audience again. The same key with a different message is `409 CONFLICT`, and a malformed key is `400 INVALID_REQUEST`. Without the header every request queues a new broadcast. A key belongs to one event and one sender (unique on `eventId`, `createdByUserId` and `idempotencyKey`, migration `20270103000600_broadcast_idempotency`). A matching replay is answered before the `broadcast` rate limit, so a retry is not charged against the 10 sends an hour.

A broadcast sent from the app goes through the same core as the web (`sendEventBroadcastForUser`), so it also gets per-broadcast delivery counts and campaign tags on its event page and programme links (see [Email and broadcasts](/features/email-and-broadcasts)). The contract is unchanged: the broadcast DTOs in `lib/mobile/schemas.ts` carry `recipientCount` only, and delivery counts and email reach are not in the mobile API (Yuyu's `docs/FUTURE_PHASES.md` lists them).

## Errors

From `MOBILE_ERROR_STATUS` in `lib/mobile/http.ts`:

| Code | Status | Meaning |
| --- | --- | --- |
| `INVALID_REQUEST` | 400 | Validation failure, possibly with `fieldErrors` |
| `UNAUTHENTICATED` | 401 | Missing, expired, revoked or version-stale token. Sets `WWW-Authenticate: Bearer realm="Yuyu mobile"` |
| `MFA_REQUIRED` | 401 | Sign-in only |
| `EMAIL_VERIFICATION_REQUIRED` | 403 | Sign-in only |
| `FORBIDDEN` | 403 | Visible event, missing permission |
| `NOT_FOUND` | 404 | Unknown path, or anything outside what the caller can see (including other organisations) |
| `NOT_VISIBLE` | 404 | A project this judge may not score. Treat it like `NOT_FOUND` |
| `CONFLICT` | 409 | State conflict (default for unclassified core refusals) |
| `NEEDS_FORCE` | 409 | Check-in override available. Retry with `force: true` |
| `TEAM_REQUIRED` | 409 | `POST /rsvp` on a teams-only event |
| `PASS_REQUIRED` | 409 | `POST /rsvp` on an event in an event group, which registers only through the group's web page. When the group is published the message ends with its address |
| `NOT_REGISTERED` | 409 | Check-in scan or preview of a valid event-group pass that is not registered for this event |
| `TEAM_MEMBER` | 409 | Individual change on a team member |
| `TEAM_INCOMPLETE` | 409 | Team below minimum size |
| `CAPACITY_FULL` | 409 | No free unit |
| `JUDGING_CLOSED` | 409 | Judging not `OPEN` |
| `INCOMPLETE_SCORES` | 409 | Review submitted before every criterion is scored |
| `NO_SESSION` | 409 | Room-mode check-in with no session open in the room; the message names the next session (1.9.0) |
| `RATE_LIMITED` | 429 | With `Retry-After`: 60 by default, or the actual wait (a second-factor lockout, a registration limit) |
| `INTERNAL_ERROR` | 500 | Unexpected exception, logged by category only |

```json
{ "ok": false, "error": { "code": "INVALID_REQUEST", "message": "Invalid input.", "fieldErrors": { "name": ["Name is required"] } } }
```

Core functions return UI-safe messages. `classifyActionError` maps them to codes, passing explicit codes (`TEAM_*`, `PASS_REQUIRED`, `NOT_REGISTERED`, `CAPACITY_FULL`, judging codes) through unchanged. Older apps see newer codes as unknown codes with the usual HTTP status.

Validation refusals added in the December 2026 security release, all `INVALID_REQUEST`: an out-of-range list cursor (instead of a server error), and a profile name (`PATCH /me`) containing control characters or `<` and `>` ("Enter a valid name"). The guest-list search (`GET …/guests?q=`) treats `%`, `_` and `\` literally. A NUL character anywhere in a request body is `INVALID_REQUEST` with a field error ("Contains a character that is not allowed. Remove it and try again."), never a server error.

## Rate limits and pagination

| Layer | Limit |
| --- | --- |
| Proxy, no well-formed access token | `global`: 300 per minute per client address, on every `/api/*` path except `/api/health`, returned in the mobile envelope |
| Proxy, well-formed `yma_` access token | `globalVerified`: 600 per minute per token, keyed by the token's digest (`lib/rateLimitIdentity.ts`), under a `verifiedIp` ceiling of 3,000 per minute per client address. The token is not verified at this point, so a made-up one gains a bucket and nothing else. This keeps one venue network from throttling every door device |
| Proxy `auth` (per address) | 10 per minute on `POST /auth/login` and `POST /auth/google` |
| Password sign-in (`checkSignInRateLimit`) | Shared with the web: `signInAccountClient`, 10 per 10 minutes per account and client address (IPv6 per /48), then `signInAccount`, 600 per hour per account across all addresses. A valid `X-Yuyu-Device-Token` (1.6.0) skips only `signInAccount` |
| `mobileAuth` (per address) | 30 per minute on `POST /auth/refresh` |
| `mobileApi` (per user) | 300 authenticated requests per minute, keyed by a hash of the user id |
| Operation buckets | Each core keeps its website limit (`checkinUser`, `checkinSync`, `rsvpIp`, `rsvpEmail`, `broadcast`, `search`, `action`, `pushDevice`…) |

Every per-address limit reads the client address from the trusted proxy header only (`lib/clientIp.ts`, `TRUSTED_PROXY_IP_HEADER` and `TRUSTED_PROXY_HOPS`) and groups IPv6 clients by /64. In production these limits fail closed: while Redis is unavailable, limited requests are refused rather than allowed.

Collections that return `nextCursor` use opaque cursors. Send the value back unchanged, and treat `null` as the end of the collection. `/me/registrations` returns only the first page of each section.

## Contract and tests

The OpenAPI file, the fixtures, the server Zod schemas and the route tree must agree. `tests/unit/mobile-api-contract.test.ts` checks that:

- every fixture file is listed and validates against both its OpenAPI component (with Ajv, JSON Schema 2020-12) and the matching Zod envelope from `lib/mobile/dto.ts`
- every `$ref` resolves and every operation has a default error response
- the spec documents **exactly** the implemented routes and methods. It walks `app/api/mobile/v1` and reads `export const GET|POST|PATCH|PUT|DELETE`, skipping the catch-all
- every mobile error code is documented

| File | Covers |
| --- | --- |
| `tests/unit/mobile-api-contract.test.ts` | Contract drift |
| `tests/unit/mobile-tokens.test.ts`, `mobile-auth.test.ts` | Token hashing, rotation, reuse revocation, Google ID tokens |
| `tests/unit/mobile-http.test.ts`, `mobile-catch-all.test.ts` | Envelope, code mapping, JSON 404 |
| `tests/unit/mobile-dto.test.ts`, `mobile-teams-judging-dto.test.ts` | Forbidden-field regressions in DTOs |
| `tests/unit/mobile-app-links.test.ts` | `assetlinks.json` and `apple-app-site-association` |
| `tests/unit/mobile-google-availability.test.ts`, `mobile-event-group-link.test.ts` | Google sign-in off without `GOOGLE_MOBILE_CLIENT_IDS`, the 1.3.0 event-group link |
| `tests/unit/rate-limit-identity.test.ts`, `sign-in-rate-limit.test.ts` | Per-token proxy buckets, the shared sign-in limits |
| `tests/integration/mobile-api.db.test.ts`, `mobile-teams-judging.db.test.ts` | Sign-in, refresh, cross-tenant `NOT_FOUND`, `CHECK_IN`-only collaborators, ticket-token ownership |
| `tests/integration/mobile-refresh-reuse.db.test.ts` | Reuse of any rotated-away refresh token, the 30-second window, concurrent refreshes, the 180-day limit, retention |
| `tests/integration/daily-check-in-mobile.db.test.ts`, `broadcast-idempotency.db.test.ts` | Per-day check-in over the mobile API, broadcast `Idempotency-Key` |

```bash
npx vitest run tests/unit/mobile-api-contract.test.ts tests/unit/mobile-*.test.ts
TEST_DATABASE_URL="postgresql://yuyu:yuyu_dev@localhost:5432/yuyu_test" npm run test:integration -- tests/integration/mobile-api.db.test.ts
```

## Invariants

- **Every mutation goes through the shared core.** Never reimplement a rule in a mobile route. Call the `lib/core/*` function the Server Action uses. See [Mutation cores](/architecture/mutation-cores).
- **Invisible means `NOT_FOUND`.** `eventRoute` returns `NOT_FOUND` for events the caller cannot see on the dashboard, and `FORBIDDEN` only for a visible event without the permission.
- **Responses are strict DTOs.** Build responses through `lib/mobile/dto.ts` and `lib/mobile/schemas.ts`. Never return password or token hashes, MFA material or other people's ticket tokens. Ticket tokens go only to their owner. `CHECK_IN` holders receive, through the roster, hashes of the scannable codes (`scanCodeHash`, `ticketTokenHash`, `passScanCodeHash`: SHA-256 of the scanned value, which is not a credential) and, deprecated, the raw check-in code and pass code, never a ticket token. A registration's `scanCode` (1.12.0) is what its owner's app draws as the QR. A guest registration's answer never carries a ticket or a registration id.
- **Spec, fixtures and routes change together.** The contract test fails otherwise.
- **Changes are additive within v1.** Add optional fields and new codes rather than changing existing ones, because older apps stay in the wild.

## Making changes

To add an endpoint, follow [Extend the APIs](/guides/extend-the-apis):

1. Write or reuse the core function in `lib/core/`.
2. Add the response schema to `lib/mobile/schemas.ts` and a DTO builder to `lib/mobile/dto.ts`.
3. Create the route under `app/api/mobile/v1/` using `mobileRoute`, `authedMobileRoute`, `eventRoute` or `judgingRoute`. Parse bodies with `parseJsonBody` and map failures with `mobileActionError`.
4. Add the path and component to `docs/mobile-api.openapi.yaml`, add a fixture to `docs/mobile-api-fixtures/`, and register it in the `fixtures` list in the contract test. Additions that apps can see have so far each bumped the minor `info.version` and added a line to the version history at the top of the file.
5. Update `docs/MOBILE_API.md` and run the contract test.

## Further reading

- [docs/MOBILE_API.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/MOBILE_API.md), including app links (`/.well-known/assetlinks.json`, `/.well-known/apple-app-site-association`)
- [OpenAPI spec](https://github.com/twilighty-abhi/yuyu/blob/main/docs/mobile-api.openapi.yaml)
- [Auth and sessions](/architecture/auth-and-sessions)
- [Permissions](/architecture/permissions)
- [Tickets and check-in](/features/tickets-and-check-in)
- [Hackathon judging](/features/hackathon-judging)
