# Auth and sessions

Yuyu authenticates people with Auth.js v5 (`next-auth`). It supports email and password credentials and, when the super-admin has configured it, Google sign-in. A web session is an encrypted JWT cookie that counts only while its sign-in is recorded server-side in the `Session` table, so signing out really ends it. Every session is also bound to a per-user `sessionVersion` counter, so bumping the counter revokes every web and mobile session at once. On top of that sit optional TOTP MFA with recovery codes and a per-account lockout for wrong codes, a 10-minute "recent sign-in" requirement for sensitive changes, and a separate TOTP step-up for the super-admin area. The mobile apps use their own hashed bearer tokens but share the same credential verifier, sign-in limits and `sessionVersion`.

## Key files

| Path | Role |
| --- | --- |
| `lib/auth.ts` | `NextAuth(...)` config; exports `handlers`, `auth`, `signIn`, `signOut` |
| `app/api/auth/[...nextauth]/` | Auth.js route handlers |
| `lib/webSession.ts` | Server-side web sessions: `startWebSession`, `isWebSessionLive`, `endWebSession`, cookie attributes, idle and absolute lifetimes |
| `lib/sessionCookieName.ts` | The session cookie name (`__Host-` prefix on HTTPS); no server-only imports, so `proxy.ts` uses it too |
| `lib/knownDevice.ts` | Signed known-device cookie (browsers) and `deviceToken` (mobile apps) that exempt a device from the account-wide sign-in ceiling |
| `lib/authAdapter.ts` | Prisma adapter with a linking guard and token-free `linkAccount` |
| `lib/credentialsAuth.ts` | `verifyPasswordCredentials`, shared by web and mobile sign-in |
| `lib/actionRateLimit.ts` | `checkSignInRateLimit` (three sign-in keys), `isActionRateLimited` |
| `lib/googleSignIn.ts`, `lib/googleAuth.ts` | `evaluateGoogleSignIn`, `isGoogleAuthoritativeEmail`, mobile `verifyGoogleIdToken`, `completeGoogleSignIn` |
| `lib/mfa.ts` | TOTP seeds (AES-256-GCM under HKDF subkeys), `consumeMfaCode`, recovery codes |
| `lib/mfaLockout.ts` | `attemptSecondFactor`: per-account wrong-code counter and delays |
| `lib/reauth.ts` | `hasRecentAuthentication()` (10 minutes) |
| `lib/accountProof.ts` | `verifyAccountProof`: the current password or an authenticator code on top of a recent sign-in, for changing the email, turning on MFA and deleting the account |
| `lib/superAdminMfa.ts` | Signed super-admin step-up cookie |
| `lib/superAdminPosture.ts` | Warns when the `SUPER_ADMIN_EMAIL` account has no authenticator |
| `lib/permissions.ts` | `requireAuth`, `requireSuperAdmin`, `requireSuperAdminMfa` |
| `lib/passwordPolicy.ts` | `newPasswordSchema` |
| `lib/emailVerification.ts` | Inbox verification tokens (hashed, 1 hour); confirming needs the account password |
| `lib/authRedirect.ts` | `safeAuthRedirect`: only local paths after sign-in |
| `lib/mobileAuth.ts`, `lib/mobile/tokens.ts` | Mobile sessions: issue, refresh with reuse detection, require, revoke |
| `app/actions/auth.ts`, `password-reset.ts`, `security.ts`, `account.ts`, `super-admin-mfa.ts` | Sign-up, verification, reset, MFA, recovery codes, password change, step-up |
| `lib/core/accountSecurity.ts` | `revokeAllSessionsForUser`, shared with mobile "sign out everywhere" |

## How it works

### Auth.js configuration

`lib/auth.ts` passes an **async config function** to `NextAuth`. It runs on every Auth.js request and `auth()` call, so it reads Google SSO settings from the database (`loadGoogleSsoSettings`) at request time. Adding or removing Google in `/super-admin/settings` takes effect without a restart. Settings:

- `session: { strategy: "jwt", maxAge: WEB_SESSION_IDLE_SECONDS }` (14 days, renewed on use). The Credentials provider requires JWT sessions. OAuth accounts still persist through the adapter.
- `cookies.sessionToken` comes from `webSessionCookie()` (`lib/webSession.ts`). On an HTTPS `AUTH_URL` the cookie is `__Host-yuyu.session-token.v2`, with `Secure`, `HttpOnly`, `SameSite=Lax`, `Path=/` and no `Domain`, so neither plain HTTP nor a sibling host can set or replace it. Plain-HTTP development and CI servers keep the unprefixed `yuyu.session-token.v2`. On HTTPS an unprefixed cookie is ignored, and `events.signIn` deletes any leftover one.
- `pages: { signIn: "/login", error: "/login" }`, `trustHost: true`, and `logger.error = logAuthError` (no exception payloads in logs).

### Server-side web sessions

Each completed web sign-in creates one `Session` row (`startWebSession`). The JWT carries a random 32-byte `sessionId`, and the row stores only `sha256("web-session:" + sessionId)` as `sessionToken`. The row's `expires` is the fixed end of the sign-in, 30 days after it (`WEB_SESSION_ABSOLUTE_SECONDS`).

```mermaid
sequenceDiagram
  participant B as Browser
  participant A as Auth.js jwt callback
  participant S as Session row
  B->>A: request with session cookie
  A->>S: row for sessionId digest, same user, not expired, user sessionVersion equal
  alt row found
    A-->>B: session with user id and authenticatedAt
  else signed out, revoked, expired or version changed
    A-->>B: null token, cookie cleared, anonymous
  end
```

The `jwt` callback works in two modes:

- **At sign-in** (`user` present), it rejects the token if the version checked with the password differs from the current `User.sessionVersion`. A reset racing the sign-in cannot mint a session from old proof. It then stores `sub`, `authenticatedAt = Date.now()`, `sessionVersion` and a new `sessionId` from `startWebSession`.
- **On every later request**, `isWebSessionLive(sessionId, userId, sessionVersion)` runs one query for a `Session` row with that digest, that user, `expires` in the future and the user's `sessionVersion` still equal to the token's. No row means `null`, and Auth.js clears the cookie. JWTs issued before sessions were recorded have no `sessionId` and are refused, so every web user is signed out once when this release is deployed.

**Signing out** (`events.signOut`) deletes that browser's row with `endWebSession`, retrying once and raising an ops alert if it still fails, and clears the super-admin step-up cookie. Other browsers and the mobile apps stay signed in. Password change, password reset and "Sign out everywhere" delete every `Session` row of the user in the same transaction as the version bump. Retention removes rows past `expires`.

The `session` callback copies `authenticatedAt` onto the session object for `lib/reauth.ts` and the super-admin step-up.

### Password sign-in

The Credentials provider's `authorize` calls `verifyPasswordCredentials(raw)`:

1. Parse with `credentialsSchema` (email lower-cased, maximum 254; password maximum 128; optional `totp`).
2. `checkSignInRateLimit(email, { knownDevice })`, before the password is checked (see the next section). A refusal returns `rate_limited`.
3. `bcrypt.compare` against the stored hash, or a fixed `DUMMY_HASH` when the account is missing or Google-only, so timing reveals nothing.
4. If the email is unverified, return `email_verification_required` (only after a correct password).
5. If MFA is on and no code was sent, return `mfa_required`. Otherwise `attemptSecondFactor(userId, "sign_in", …)` checks a TOTP (`consumeMfaCode`) or a recovery code. Using a recovery code removes it and writes `MFA_RECOVERY_CODE_USED` in one transaction. A running lockout returns `mfa_locked` without looking at the code.

`authorize` turns these reasons into `CredentialsSignin` subclasses with `code` set to `rate_limited`, `email_verification_required`, `mfa_required` or `mfa_locked`, so the login screen can show the next step without revealing whether an arbitrary address has MFA. The login page says "Too many sign-in attempts" when limited.

New passwords use `newPasswordSchema`: at least 12 characters, at most 128, and at most 72 UTF-8 bytes (bcrypt's limit, never silently truncated). Older passwords that don't meet this still sign in.

### Sign-in limits and known devices

`checkSignInRateLimit` in `lib/actionRateLimit.ts` checks three keys in order. A request refused by one is not counted against the next, so one client address cannot fill the account-wide key.

| Order | Bucket | Key | Limit |
| --- | --- | --- | --- |
| 1 | `auth` | Client address | 10 a minute |
| 2 | `signInAccountClient` | Account fingerprint and client address (IPv6 grouped per /48) | 10 per 10 minutes |
| 3 | `signInAccount` | Account fingerprint across all addresses | 600 an hour |

The account fingerprint is a truncated SHA-256 of the normalised email, so Redis never holds an email. When the account exists, the request that first takes the account key over its limit writes one `SIGN_IN_ACCOUNT_LIMIT_REACHED` audit event (no address, email or count), listed on the super-admin Security page. Without Redis in production the account key fails closed.

A wrong password for an existing account (web or app) writes `SIGN_IN_PASSWORD_FAILED` at most once per account every 15 minutes (`noteFailedPasswordSignIn` in `lib/credentialsAuth.ts`, bucket `signInFailureAudit`). The row names the account as its target and holds no address, email or password; an unknown address writes nothing. It is not awaited, so the answer takes the same time either way, and nothing is written when the limiter can't count (production without Redis). The super-admin Security page lists it.

Reaching the account-wide ceiling would also refuse the owner, so a browser that has completed a sign-in to the account skips **only that key**. After every successful web sign-in, `events.signIn` sets a signed, `HttpOnly` known-device cookie (`yuyu.known-device.v1`, `__Host-` prefixed on HTTPS, 180 days). It lists up to five accounts, each as account fingerprint, user id and `sessionVersion`, signed with an HMAC keyed by `AUTH_SECRET`. `verifyPasswordCredentials` honours it only after looking up the account by email and checking that the listed user id still owns it and the `sessionVersion` is still current, so a password change or reset, turning MFA on or off, or "sign out everywhere" retires it. Cookies written before the version was added no longer count; the browser's next sign-in writes a new one. It grants nothing on its own: it only decides which rate-limit keys apply.

The mobile apps get the same exemption with a token (mobile contract 1.6.0). Every mobile `Session` carries a `deviceToken` (`ykd_…`, `mobileDeviceToken`): HMAC-signed with `AUTH_SECRET` in its own domain, naming the account fingerprint, the user id and the user's current `sessionVersion`, valid 180 days. An app that sends it back in the `X-Yuyu-Device-Token` header on `POST /api/mobile/v1/auth/login` skips only the account-wide key, provided the token is genuine, unexpired, for the email being signed in to, the user id still owns that email and the `sessionVersion` is still current. Binding it to `sessionVersion` means a password change or reset, an MFA change or "sign out everywhere" retires every earlier token, as for the web cookie. An invalid token is ignored, never an error, and app releases that don't send one count against all three keys. See [Mobile API](/api/mobile-api#known-device-token-1-6-0).

Confirming a password reset is limited per link and client address (`auth` keyed by the token), separately from the per-email `passwordReset` request limit.

### Reset and verification links

Anyone can ask for a reset or verification link for any address, so asking again never cancels a link that is still live. Up to three unexpired links per address are kept (`MAX_LIVE_RESET_LINKS` in `app/actions/password-reset.ts`, `MAX_LIVE_VERIFICATION_LINKS` in `lib/emailVerification.ts`); while three are live a request sends nothing new and gives the same on-screen answer. Only expired links are removed when a new one is made. A completed reset or password change removes every reset link, and confirming the address removes the verification links. The per-mailbox budgets (`passwordReset`, `emailVerification`) count only requests that actually sent a link; the per-client-address key counts every request.

### Email verification

Confirming an email address needs the account password (`verifyEmail(token, password)` in `lib/emailVerification.ts`). The password is compared before the transaction, so bcrypt never runs under a row lock. A wrong password returns `wrong_password` and leaves the link usable, and tries are limited per link and per client address (`auth` keyed by the token). The transaction then activates only the password that was just proven: if a reset changed `passwordHash` in between, the link is refused. Someone who did not choose the password is pointed to **Reset the password**, which verifies the inbox and replaces it.

Sign-up answers the same for registered and new addresses. Sign-in redirects go through `safeAuthRedirect` and are checked again after parsing, falling back to `/dashboard`.

### Google sign-in

- The provider uses `allowDangerousEmailAccountLinking: true`, scoped deliberately to Google only.
- `callbacks.signIn` calls `evaluateGoogleSignIn`, which web and mobile share:
  - Deny when Google's `email_verified` is false or the email is missing.
  - Deny when a password account with that email exists but is unverified (blocking pre-registration takeover).
  - Allow when this Google identity (`provider`, `providerAccountId`) is already linked.
  - For a **first link** to an existing account that has a password or another Google identity, require an email Google is authoritative for: `@gmail.com` or `@googlemail.com`, or a Workspace token whose `hd` equals the email's domain (`isGoogleAuthoritativeEmail` in `lib/googleAuth.ts`). Otherwise deny, and the person signs in with their password.
  - With no account, return `account_creation_disabled` when the instance has turned off new accounts.
- `authAdapter.getUserByEmail` repeats the unverified-password check at the adapter's linking lookup, to close the race with a registration.
- `authAdapter.linkAccount` refuses a Google account whose email does not equal the account's email, stores only `provider`, `providerAccountId`, `type` and `userId` (never OAuth access, refresh or ID tokens), and audits `GOOGLE_ACCOUNT_LINKED`. The account's Security activity shows it as "Google sign-in linked".
- `events.signIn` marks the user's email verified after a Google sign-in.

**Mobile Google sign-in** (`verifyGoogleIdToken`) is off until `GOOGLE_MOBILE_CLIENT_IDS` lists the apps' client ids. A token issued for the web client id must name one of those ids as `azp`. Without the list, `/api/mobile/v1/auth/config` stops advertising Google and verification fails closed. `completeGoogleSignIn` applies the same linking rules and audit. Each ID token signs in once: a digest of its `jti` (or of the whole token) is recorded in Redis for 70 minutes, longer than the token lives (`googleIdTokenUse`), and a reused token gets the same 401 as a bad one; without Redis in production the exchange is refused. An attempt that issues no session gives the token back, so a retry can still yield one session. The released apps send no nonce, and tokens without one are accepted.

### What bumps `sessionVersion`

Code that increments `sessionVersion`, which signs the user out everywhere:

| Where | Trigger |
| --- | --- |
| `app/actions/account.ts` | Password change or add (also deletes the user's `Session` rows) |
| `app/actions/password-reset.ts` | Completed reset (also verifies the email and deletes `Session` rows; the MFA wrong-code count is left as it is) |
| `app/actions/security.ts` | MFA enabled or disabled (revokes mobile sessions; `Session` rows are not deleted, the version check ends those web sessions and retention removes the rows later) |
| `lib/core/accountSecurity.ts` | "Sign out everywhere" (web and mobile) |
| `lib/core/accountDeletion.ts` | Account deletion requested by the person or started by support (see [Account deletion](/features/account-deletion)) |
| `lib/core/accountEmail.ts` | Account email change confirmed, which needs the emailed link and a signed-in session of the account that asked (also retires reset, MFA setup and verification links) |

Each of these also revokes the person's AI assistant connections (MCP OAuth grants and unexchanged codes, `revokeMcpGrantsForUser` in `lib/core/mcpConnections.ts`) in the same transaction, and every grant is bound to the `sessionVersion` it was made under, so a bump ends it even without that call ([MCP server](/api/mcp#connected-apps-and-revocation)).

`revokeAllSessionsForUser` shows the full shape: lock the `User` row `FOR UPDATE`, increment the version, delete pending MFA setup tokens and `Session` rows, mark mobile sessions revoked (`revokeUserMobileSessions`), and write `SESSIONS_REVOKED`, all in one transaction. The credential part is `revokeUserBoundCredentials(tx, userId)`, which deletes `Session` rows, revokes mobile sessions, ends the personal calendar feed link and revokes connected AI assistants; sign out everywhere, account deletion and email change all call it, so a new kind of user-bound credential is revoked in one place.

**A pending account deletion stops sign-in.** While `User.deleteScheduledAt` is set, password sign-in answers `account_deletion_pending`, but only after a correct password and second factor (the mobile login answers `INVALID_REQUEST` with the same explanation); Google sign-in redirects to `/login?error=account_deletion_pending`; and the JWT callback in `lib/auth.ts` and `issueMobileSession` refuse the account whatever the path. The **Keep my account** link in the deletion email is the way back.

### Recent authentication

`hasRecentAuthentication()` is true when the session's `authenticatedAt` is under 10 minutes old. Callers include:

- password change (`app/actions/account.ts`)
- MFA enrol, confirm and disable, replacing recovery codes, and revoking sessions (`app/actions/security.ts`); enrolling also needs the account proof below
- membership changes (`app/actions/membership.ts`)
- API client management (`app/actions/api-clients.ts`)
- giving AI assistants more access: turning MCP on or adding a tool group (`lib/core/mcpSettings.ts`); allowing an assistant through OAuth needs a fresh second factor instead when the account has two-step verification (`approveMcpAuthorization` in `lib/core/mcpOAuth.ts`)
- connecting Google Sheets or Notion, starting a sync and adding columns to one (`lib/core/integrations.ts`, `lib/core/googleSheetsConnect.ts`, `lib/core/notionIntegration.ts`)
- creating a webhook endpoint, changing its URL or event types, rotating its secret and turning it back on (`app/actions/webhooks.ts`)
- the venue station PIN (`app/actions/checkin-station.ts`)
- deleting the account (`app/actions/account-deletion.ts`) and asking for an email change (`app/actions/account-email.ts`), both with the account proof below
- downloading the personal data export (`GET /api/exports/account` answers 403 with `X-Yuyu-Reauth-Required: 1`, and the card offers **Sign in again**)

On failure, return a clear error. Where the UI can offer a fresh sign-in, set `reauthRequired: true` on the `ActionResult` (the station PIN and webhook forms offer **Sign in again**).

### Account proof

A recent sign-in is not enough on its own for changes that could take an account over, because anyone holding a fresh session cookie has one. Changing the sign-in email, turning on two-step verification and deleting the account also call `verifyAccountProof` (`lib/accountProof.ts`):

- **MFA on:** a current authenticator code, claimed once with `consumeMfaCode` and counted by `attemptSecondFactor` (surfaces `change_email` and `delete_account`). Deletion also accepts a recovery code, which is removed and audited as `MFA_RECOVERY_CODE_USED`.
- **No MFA, password account:** the current password. Turning on MFA asks for it before the QR code appears.
- **Google only:** the recent sign-in is the proof.

The code that turns on two-step verification is claimed like any other, so signing in straight afterwards needs the next code if the app still shows the same one.

### MFA

- `createMfaEnrollment(email)` makes a 20-byte base32 seed. TOTP is SHA1, 6 digits, 30-second period, validated with a window of 1.
- **Key derivation.** Each use of `MFA_ENCRYPTION_KEY` has its own HKDF-SHA256 subkey: `yuyu-mfa-seed-v2` for seeds, `yuyu-mfa-totp-replay-v1` for replay claims and `yuyu-mfa-recovery-code-v2` for recovery-code hashes. New seeds are stored in `User.mfaSecretEncrypted` as `v2.<iv>.<tag>.<ciphertext>` (AES-256-GCM) with associated data binding the user id and purpose (`seed` or `enrolment`), so a value copied to another account or column does not decrypt. Older `v1.` values (raw key, no binding) are still read and are never rewritten, so an image rollback cannot lock anyone out.
- **Replay protection:** `consumeMfaCode` inserts an HMAC (replay subkey) of seed and time step into `VerificationToken` (identifier `mfa-replay`) with `createMany({ skipDuplicates: true })`. Only the first use across all replicas wins, including between sign-in and super-admin step-up. The code and seed are never stored.
- **Recovery codes:** 10 codes, stored in `User.recoveryCodeHashes` as `v2:` HMACs under the recovery-code subkey over the user id and code, so rotating `AUTH_SECRET` does not void them. Older hashes keyed by `AUTH_SECRET` still work until used. A code is consumed atomically with `array_remove` in one `UPDATE`. **Get new recovery codes** (`regenerateRecoveryCodes`) needs a recent sign-in and a current authenticator code, not a recovery code, and audits `MFA_RECOVERY_CODES_REGENERATED`. Account → Security shows how many codes are left.

### MFA lockout

`attemptSecondFactor(userId, surface, verify)` in `lib/mfaLockout.ts` counts wrong codes per account in PostgreSQL (`User.mfaFailedAttempts`, `User.mfaLastFailedAt`), so every replica sees the same count. It runs only after the first factor is proven (a correct password, or a signed-in session), so someone who knows only an email address cannot add to the count.

- Before looking at the code it locks the `User` row `FOR UPDATE` and reserves the attempt as failed, so parallel guesses cannot all pass an unlocked check.
- After 5 consecutive wrong codes the next attempt waits 1 minute, doubling per further wrong code up to 15 minutes. A count with no attempt for 24 hours starts again from zero.
- Only a correct code clears the count. A completed password reset leaves it as it is, because a mailbox is not a second factor, so a running wait continues after a reset.
- Wrong codes are audited as `MFA_CHALLENGE_FAILED`, delays as `MFA_CHALLENGE_LOCKED`. The first delay of a run emails the owner a link-free notice (outbox kind `mfa-lockout-notice`).
- Surfaces: `sign_in` (web and mobile), `super_admin_step_up`, `disable_mfa`, `regenerate_recovery_codes`, `delete_account`, `change_email` and `enable_mfa`, plus `connect_assistant` for MCP. The message is "Too many incorrect codes. Try again in N minutes." The mobile login answers `RATE_LIMITED` with `Retry-After`.

### Super-admin step-up

- `requireSuperAdmin()` requires a session whose verified email equals `SUPER_ADMIN_EMAIL` (case-insensitive). Anyone else gets `notFound()`.
- `requireSuperAdminMfa()` additionally requires MFA to be enabled and a valid `yuyu.super-admin-mfa.v1` cookie. Without it, the user is redirected to `/super-admin-mfa`.
- `verifySuperAdminMfa` checks a fresh TOTP through `attemptSecondFactor` and sets the cookie: an HMAC (keyed by `AUTH_SECRET`) over `{ userId, sessionVersion, authenticatedAt, expiresAt }`, valid 10 minutes, `httpOnly`, `sameSite: "strict"`, `path: "/super-admin"`. It audits `SUPER_ADMIN_MFA_VERIFIED`. A version bump, a new sign-in (a different `authenticatedAt`) or signing out invalidates the proof, and sign-out also clears the cookie.
- The first authenticator is enrolled with a sign-in alone, so a `SUPER_ADMIN_EMAIL` account without one is reported: a warning at each production start (forwarded to the alerts webhook) and on Super admin → Monitoring through `lib/superAdminPosture.ts`, in `scripts/check-instance-secrets.mjs`, and on `/super-admin-mfa` (`components/super-admin/SuperAdminMfaPrompt.tsx`).

### Mobile sessions

`/api/mobile/v1/auth/login` and `/auth/google` (both on the proxy's `auth` bucket; `/auth/google` also applies the per-address `auth` bucket in the route) verify with the same `verifyPasswordCredentials` or `verifyGoogleIdToken` plus `completeGoogleSignIn`, then call `issueMobileSession`, which binds the session to the `sessionVersion` checked with the credential and audits `MOBILE_SIGNED_IN`.

- Tokens are 32 random bytes behind a type prefix (`yma_` access, `ymr_` refresh). Only SHA-256 digests are stored in `MobileSession`. Access tokens last 15 minutes and refresh tokens 60 days (`lib/mobile/tokens.ts`).
- A session ends 180 days after sign-in however often it is refreshed (`MOBILE_SESSION_MAX_LIFETIME_MS`). Returned expiries are capped at that point.
- **Refresh** rotates the pair in one transaction whose `updateMany` predicate includes the presented hash, so two racing refreshes have one winner. Every replaced refresh digest is kept in `MobileRefreshTokenHistory` for the life of the session.
- **Reuse:** presenting any rotated-away refresh token revokes the session and audits `MOBILE_REFRESH_TOKEN_REUSED`. The one exception is the token replaced by the latest rotation, within `REFRESH_REUSE_GRACE_MS` (30 seconds): that is a likely retry after a lost response and is refused without revoking, audited as `MOBILE_REFRESH_TOKEN_RETRY_REFUSED`. Every failure looks the same to the client.
- `requireMobileUser` rejects a session whose stored `sessionVersion` no longer matches the user's. Only access and refresh-token failures share the generic 401.

See [Mobile API](/api/mobile-api).

## Invariants

- **Bump `sessionVersion` in the same transaction as any credential or MFA change, and call `revokeUserMobileSessions(tx, userId)` there too.** The version bump is what ends every web session, because `isWebSessionLive` requires the token's version. Password change, password reset and "Sign out everywhere" also delete the user's `Session` rows in that transaction; enabling and disabling MFA do not, and retention removes those rows later. Lock the `User` row first. Security transactions use this lock order to avoid deadlocks.
- **A web JWT is honoured only while its `Session` row exists.** Never accept a session from the cookie alone.
- **Sensitive account and organisation changes require `hasRecentAuthentication()`** in the action, not only in the UI.
- **Every second-factor check goes through `attemptSecondFactor`**, so all surfaces share one lockout count.
- **Never store OAuth tokens, raw TOTP codes, seeds in plaintext, or raw bearer tokens.** Only hashes or ciphertext reach the database.
- **Every `app/super-admin/**/page.tsx` calls `await requireSuperAdminMfa()` itself.** Layout checks do not re-run on client navigation. `tests/unit/super-admin-page-guards.test.ts` enforces this.
- **Sign-in responses don't leak account existence.** Wrong email and wrong password both return `invalid`. Sign-up answers the same for new and existing identities. Sign-in limits are decided from the client address, the email and the device's known-device proof (cookie or mobile token), before the password is checked.
- **Post-login redirects go through `safeAuthRedirect`**, which accepts only local paths without backslashes or control characters.
- **Never rotate `MFA_ENCRYPTION_KEY` without a re-encryption plan.** Its HKDF subkeys protect seeds, replay claims and recovery codes, and it also derives the keys for instance SMTP and Google secrets and webhook signing secrets. `scripts/check-instance-secrets.mjs` verifies decryptability of `v1.` and `v2.` seeds.

## Making changes

- **A new sensitive action:** call `requireAuth()` (or read `auth()`), then `hasRecentAuthentication()`, then `isActionRateLimited("auth", userId)`. Audit with an action name, and if it should appear on the account Security page, add it to `SECURITY_ACTIVITY_LABELS` in `lib/accountSecurity.ts`.
- **A new place that asks for a second factor:** call `attemptSecondFactor` with a new `MfaChallengeSurface` value, and show `mfaLockedMessage` when it returns `locked`.
- **Anything that should sign the user out everywhere:** increment `sessionVersion` inside the transaction, or reuse `revokeAllSessionsForUser`.
- **A new super-admin page:** start the page component with `await requireSuperAdminMfa()`.
- **Changing the session payload:** consider bumping the cookie name in `lib/sessionCookieName.ts`. `proxy.ts` and `lib/rateLimitIdentity.ts` read it from there.

## Testing

| Area | Files |
| --- | --- |
| JWT, web sessions and cookies | `tests/unit/auth-session.test.ts`, `tests/unit/web-session.test.ts`, `tests/unit/auth-adapter.test.ts`, `tests/unit/auth-inputs.test.ts`, `tests/integration/session-hygiene.db.test.ts` |
| Account proof | `tests/unit/account-proof.test.ts`, `tests/unit/account-email-actions.test.ts`, `tests/unit/security-actions.test.ts` |
| Sign-in limits and known devices | `tests/unit/sign-in-rate-limit.test.ts`, `tests/unit/sign-in-failure-audit.test.ts`, `tests/unit/known-device.test.ts`, `tests/integration/signin-limit-per-client.db.test.ts`, `tests/integration/mobile-google-device-token.db.test.ts` |
| Email verification and sign-up | `tests/unit/email-verification.test.ts`, `tests/integration/email-verification-password.db.test.ts`, `tests/integration/signup-enumeration.db.test.ts` |
| Google | `tests/unit/google-auth.test.ts`, `tests/unit/google-signin.test.ts`, `tests/unit/auth-google-runtime.test.ts`, `tests/integration/google-authoritative-link.db.test.ts` |
| MFA, lockout and reset | `tests/unit/mfa.test.ts`, `tests/unit/mfa-lockout.test.ts`, `tests/unit/password-reset.test.ts`, `tests/unit/security-actions.test.ts`, `tests/integration/mfa-attempt-lockout.db.test.ts`, `tests/integration/mfa-key-derivation.db.test.ts`, `tests/integration/recovery-code-audit.db.test.ts` |
| Super-admin | `tests/unit/super-admin-mfa.test.ts`, `tests/unit/super-admin-mfa-action.test.ts`, `tests/unit/super-admin-page-guards.test.ts`, `tests/unit/super-admin-posture.test.ts` |
| Mobile tokens | `tests/unit/mobile-auth.test.ts`, `tests/unit/mobile-tokens.test.ts`, `tests/integration/mobile-refresh-reuse.db.test.ts` |
| Races on PostgreSQL | `tests/integration/auth-hardening.db.test.ts`, `tests/integration/mfa-recovery.db.test.ts` |

```bash
npm run test:unit
npm run test:integration
npm run test:e2e:production   # login, cookie flags, CSRF, revoked sessions
```

## Further reading

- [SECURITY.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/SECURITY.md) (Authentication, Mobile sessions, Abuse protection), [AUTH_REVIEW.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/AUTH_REVIEW.md) (historical hardening record), [MOBILE_API.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/MOBILE_API.md)
- [Permissions](/architecture/permissions), [Mobile API](/api/mobile-api), [Super admin](/features/super-admin), [Security checklist](/reference/security-checklist)
