# Security checklist

Use this checklist when you review any PR, grouped by the area a change touches. Each item states the rule, why it exists, and what enforces it where something does. Many rules are enforced only by review, so read the diff against them. The full model is in `docs/SECURITY.md` and the "Security and tenancy rules" section of `AGENTS.md`. Items marked *(December 2026)* came from the December security audit and its fixes (pull requests #110 to #119, #128 and #130).

## Tenancy and authorization

- [ ] **Every dashboard read and mutation resolves the organisation server-side and checks membership and role.** `Organisation` is the tenant boundary, and UI visibility is never authorization. Enforced by `requireOrgRole`, `requireOrgMembership` and `requireOrgDashboardAccess` in `lib/permissions.ts`, and the `guard*` helpers in `lib/dashboardGuards.ts`. Tested in `tests/e2e/dashboard-not-found.spec.ts`.
- [ ] **Event-scoped access goes through `canAccessEvent` / `canManageRegistrationsFor` (`lib/eventAccess.ts`).** A collaborator grant never implies another grant, and none reaches organisation-level operations (publish, short links, delete, clone, collaborators). Tested in `tests/integration/collaborator-permissions.db.test.ts` and `tests/e2e/collaborator-permissions.spec.ts`.
- [ ] **`JUDGE` satisfies no other `EventPermission` check.** A judge-only collaborator sees project content only. Tested in `tests/unit/judging-permissions.test.ts` and `tests/integration/judging.db.test.ts`.
- [ ] **A new dashboard control is driven by `eventCapabilities` / `seriesCapabilities` (`lib/eventDashboard/capabilities.ts`), and the server action re-checks access.** The capability object only mirrors server checks. Tested in `tests/unit/event-capabilities.test.ts` against `docs/PERMISSIONS.md`.
- [ ] **Attendee data on shared dashboard views follows the per-event rule** *(December 2026)*. The dashboard home and organisation overview show registrations only to owners, admins and `MANAGE_REGISTRATIONS` holders, check-in counts and door names only to `CHECK_IN` holders, and no names or numbers to other members (`lib/dashboardAttendeeScope.ts`). Tested in `tests/unit/dashboard-attendee-scope.test.ts`, `tests/integration/dashboard-member-scope.db.test.ts` and `dashboard-member-guest-data.db.test.ts`.
- [ ] **Access follows membership** *(December 2026)*. Removing, demoting or leaving deletes the person's unused invite links and co-organiser invites, and removing or leaving deletes their co-organiser grants. A co-organiser invite older than the grant's last change is refused. Tested in `tests/integration/access-after-removal.db.test.ts`, `member-invite-cleanup.db.test.ts` and `collaborator-stale-invites.db.test.ts`.
- [ ] **Refusals are real 404 or 307 statuses, never a streamed 200.** A new `loading.tsx` sits below a layout that already awaited the guard. Enforced by `tests/unit/dashboard-loading-boundaries.test.ts`.
- [ ] **Cross-tenant ids return not-found, not forbidden.** This avoids revealing whether the resource exists. Covered by the cross-organisation cases in most `*.db.test.ts` suites.
- [ ] **A new top-level route is added to `lib/reservedSlugs.ts`** *(December 2026)*. Organisation slugs share the URL space with built-in routes, `public/` folders and metadata files. Enforced by `tests/unit/reserved-slugs.test.ts`.

## Server Actions, cores and route handlers

- [ ] **Each mutation authenticates, authorizes, validates with Zod, rate limits where applicable, and audits, all before mutating.** Cores in `lib/core/` carry this for both Server Actions and the mobile API, so change behaviour there, not in one surface. Uses `isActionRateLimited` (`lib/actionRateLimit.ts`) and `recordAuditEvent` (`lib/audit.ts`).
- [ ] **Errors returned to the UI are safe.** No stack traces, SQL or internal ids.
- [ ] **Multi-record changes use a Prisma transaction, and database constraints are the final guard.** Capacity, waitlist and duplicate-RSVP checks race otherwise. Tested in `tests/integration/rsvpCapacity.db.test.ts`, `rsvp-lifecycle.db.test.ts`, `teams.db.test.ts` and `schema-invariants.db.test.ts`.
- [ ] **Row locks are taken in a fixed order and at the weakest level that works** *(December 2026)*. Group bookings lock their events `FOR NO KEY UPDATE` and check-in reads `FOR KEY SHARE`, so a door scan never waits for a booking. Tested in `tests/integration/group-booking-door-locks.db.test.ts` and `group-booking-concurrency.db.test.ts`.
- [ ] **One person holds one registration per event** *(December 2026)*. Account and guest-email registrations are matched under the event (or series date) row lock. Tested in `tests/integration/rsvp-registration-integrity.db.test.ts`.
- [ ] **Publication writes `Event.status = PUBLISHED` and `EventPage.isPublished` together in one transaction.** Public pages, RSVP and short links require both. Tested in `tests/integration/publish-event.db.test.ts` and `tests/unit/event-publishing.test.ts`.
- [ ] **Public endpoints (RSVP, feedback, search, ticket status) have protection equivalent to Server Actions.** Those endpoints are unauthenticated. Tested in `tests/unit/rsvp-route.test.ts`, `feedback-route.test.ts`, `search-route.test.ts` and `ticket-check-in-routes.test.ts`.
- [ ] **Cookie-authenticated JSON route handlers use the same-origin guard and a bounded body** *(December 2026)*. `lib/sameOriginGuard.ts` refuses a cross-site `Sec-Fetch-Site`, a foreign `Origin` and a non-JSON content type. `lib/boundedBody.ts` refuses an oversized declared or streamed body with `413` before rate limiting and session work. A new state-changing route handler needs a recorded decision, or the inventory in `tests/unit/same-origin-guard.test.ts` fails. Also tested in `tests/unit/bounded-body.test.ts`.
- [ ] **Server Actions are accepted only from the canonical origin or `ALLOWED_ACTION_ORIGINS`** *(December 2026)*. `proxy.ts` answers `403` before any limiter runs. Tested in `tests/unit/proxy-action-origin.test.ts`.
- [ ] **Answers do not reveal what the caller cannot see** *(December 2026)*. Guest registrations answer identically for new, registered and account addresses, without the ticket. Callers who cannot see an event get the generic refusal. Tested in `tests/integration/signup-enumeration.db.test.ts` and `rsvp-hidden-event.db.test.ts`.

## Super admin

- [ ] **Every `app/super-admin/**/page.tsx` calls `await requireSuperAdminMfa()` itself.** Layout checks do not re-run on client navigation. Enforced by `tests/unit/super-admin-page-guards.test.ts`.
- [ ] **Super-admin queries never select tokens, hashes, answers or message bodies, and lists are capped and parameterised.** The same guard test rejects `token: true` and `tokenHash: true`.
- [ ] **Instance secrets (SMTP password, Google secret, alert webhook URL) are write-only.** They never appear in props, logs or audit metadata, and are encrypted with the `MFA_ENCRYPTION_KEY`-derived key. Changing the SMTP server or the Google client ID needs the secret again *(December 2026)*. Tested in `tests/unit/instance-admin-actions.test.ts`, `instance-config-secrets.test.ts` and `tests/integration/smtp-secret-rebind.db.test.ts`.
- [ ] **A super-admin without an authenticator is flagged** *(December 2026)*, in the startup log, `scripts/check-instance-secrets.mjs` and the panel. Tested in `tests/unit/super-admin-posture.test.ts` and `tests/integration/super-admin-posture.db.test.ts`.
- [ ] **Unauthorized access fails as generic not-found.** This hides that the area exists.

## Authentication and sessions

- [ ] **Sensitive account operations require recent authentication (`lib/reauth.ts`), bump `sessionVersion`, and are audited.** Old web and mobile sessions must die together. Tested in `tests/unit/security-actions.test.ts`, `tests/integration/auth-hardening.db.test.ts` and `mfa-recovery.db.test.ts`.
- [ ] **Web sessions are server-side rows** *(December 2026)*. The cookie counts only while its `Session` row (SHA-256 digest only) exists, signing out deletes it, and sessions end after 14 idle days or 30 days. Enforced in `lib/webSession.ts`. Tested in `tests/unit/web-session.test.ts` and `tests/integration/session-hygiene.db.test.ts`.
- [ ] **Credential checks keep equal-work bcrypt and the three sign-in limits** *(updated December 2026)*: `auth` per address, `signInAccountClient` per account and address, and the account-wide `signInAccount`, which a known-device cookie (`lib/knownDevice.ts`) skips. A request refused by an earlier key does not count against a later one. See `lib/credentialsAuth.ts`, `tests/unit/sign-in-rate-limit.test.ts`, `known-device.test.ts` and `tests/integration/signin-limit-per-client.db.test.ts`.
- [ ] **Wrong second-factor codes are counted per account** *(December 2026)*, with a doubling wait after 5, across web and mobile sign-in, the super-admin step-up, disabling MFA and replacing recovery codes (`lib/mfaLockout.ts`). Tested in `tests/unit/mfa-lockout.test.ts` and `tests/integration/mfa-attempt-lockout.db.test.ts`.
- [ ] **Second-factor keys are derived per purpose** *(December 2026)*: `v2.` seeds and recovery hashes under subkeys of `MFA_ENCRYPTION_KEY`, with old values still readable. Tested in `tests/integration/mfa-key-derivation.db.test.ts` and `recovery-code-audit.db.test.ts`.
- [ ] **Confirming an email address needs the account password, and Google links only to the matching, authoritative account** *(December 2026)*. Tested in `tests/integration/email-verification-password.db.test.ts`, `google-authoritative-link.db.test.ts` and `google-link-session.db.test.ts`.
- [ ] **Mobile tokens are stored only as SHA-256 digests, refresh tokens rotate, and any replaced refresh token presented outside the 30 s grace window (`REFRESH_REUSE_GRACE_MS` in `lib/mobileAuth.ts`) revokes the session.** Every replaced digest is kept for the life of the session (`MobileRefreshTokenHistory`, *December 2026*). Tested in `tests/unit/mobile-tokens.test.ts`, `mobile-auth.test.ts`, `tests/integration/mobile-api.db.test.ts` and `mobile-refresh-reuse.db.test.ts`.
- [ ] **Login return paths reject external URLs, backslashes and control characters, and are checked again after parsing.** This prevents open redirects. Tested in `tests/e2e/auth.spec.ts`.

## Secrets, tokens and capability links

- [ ] **Ticket, certificate, invite, reset, MFA, team, submission, attendance, crew, pass, scheduler and readiness values never appear in logs, audit metadata, URLs in diagnostics, analytics or tests.** They are bearer credentials. Tested in `tests/unit/email-log-safety.test.ts` and `redact-sensitive-text.test.ts`.
- [ ] **New capability tokens are high-entropy, shape-checked before lookup, and stored hashed unless an organiser must re-display them.** Malformed tokens get a real 404. Organisation invite links are now stored only as a digest and shown once *(December 2026)*. Tested in `tests/unit/team-token.test.ts`, `attendance-check.test.ts` and `tests/integration/org-invite-token-hash.db.test.ts`.
- [ ] **A ticket token is returned only to someone who already holds it** *(December 2026)*. The PIN door station gives a guest found by search `checkInQrToken: null` and masked emails (`lib/stationPrivacy.ts`), and the web desk's offline roster (v5) carries `ticketTokenHash` and `passScanCodeHash` instead of raw codes. Mobile API contract 1.4.0 adds the hash fields to the mobile roster and deprecates the raw `ticketToken` and `passScanCode`, which it still returns until a later release removes them. Tested in `tests/integration/check-in-station-hardening.db.test.ts`.
- [ ] **Capability pages send `noindex`, `Referrer-Policy: no-referrer` and `no-store`, and `robots.txt` disallows them.** This keeps tokens out of caches, referrers and search results. Everything under `/api/ticket/:token/` sends `no-referrer`. Tested in `tests/unit/proxy-headers.test.ts`, `next-config-headers.test.ts` and `robots.test.ts`.
- [ ] **Bearer secrets are compared with `bearerSecretMatches` (`lib/bearerSecret.ts`), and failures are generic.** Tested in `tests/unit/bearer-secret.test.ts` and `operations-routes.test.ts`.
- [ ] **No `.env` values in the diff, and examples use `.env.example` placeholders.** Rotate any credential that has been exposed. A new literal secret value in a template, workflow, chart or document must be added to `PUBLISHED_SECRET_VALUES` (`scripts/production-secret-rules.mjs`), or `tests/unit/production-check-script.test.ts` fails *(December 2026)*.

## Data exposure

- [ ] **API and browser responses use explicit selects and strict DTOs.** These carry no emails, answers, user ids or other people's tokens. Registration answers are `{ status, ticketToken, teamId }` only, plus `emailDelayed: true` when the confirmation is paced (`lib/rsvpPublicResult.ts`) *(December 2026)*. Tested in `tests/unit/api-contracts.test.ts`, `mobile-dto.test.ts`, `team-dto.test.ts`, `judging-dto.test.ts` and `event-client-dto.test.ts`.
- [ ] **Machine API resolves the tenant only from the credential and requires an explicit scope.** Tested in `tests/unit/api-contracts.test.ts` (caller-supplied organisation ids are rejected) and `tests/integration/api-v1.db.test.ts`.
- [ ] **Mobile API changes keep the OpenAPI spec and fixtures in step.** Enforced by `tests/unit/mobile-api-contract.test.ts`.
- [ ] **Exports are owner/admin (or the exact grant), `private, no-store`, audited with filter names only, and formula-neutralised (`escapeCsvCell` in `lib/csv.ts`, which also covers a formula after `;` or TAB).** A new export action is also added to `SECURITY_AUDIT_ACTIONS`. Report downloads authorise before loading data and are limited to 10 an hour *(December 2026)*. Tested in `tests/unit/csv.test.ts` and `super-admin-insights.test.ts`.
- [ ] **Anonymous feedback stays anonymous, and feedback follows the event page's audience** *(December 2026)*. Certificates go only to the registration they belong to. Tested in `tests/integration/feedback.db.test.ts`, `feedback-audience.db.test.ts` and `feedback-certificates.db.test.ts`.

## Rate limits and client address

- [ ] **Per-address limits read the client address only through `getClientIpFromHeaders` (`lib/rateLimit.ts`), which uses `lib/clientIp.ts`** *(December 2026)*. Never read `X-Forwarded-For` or another header directly: only the entry `TRUSTED_PROXY_HOPS` places from the right is trusted, and IPv6 clients are keyed per /64 (`rateLimitAddress`). Tested in `tests/unit/client-ip.test.ts` and `rate-limit-address.test.ts`.
- [ ] **Limits that people at one venue share are keyed by user, device or mailbox, not only by address.** Check-in uses `checkinUser` and `checkinStation`, public sign-ups add `rsvpEmail` per mailbox (`lib/mailboxKey.ts`), and verified sessions get per-identity buckets under a per-address ceiling. See [Configuration](/reference/configuration#rate-limit-buckets).
- [ ] **Failure-only limits reserve their place before the check** *(December 2026)*, so parallel guesses cannot pass the limit (station PINs, second-factor codes). Tested in `tests/integration/check-in-station-hardening.db.test.ts` and `mfa-attempt-lockout.db.test.ts`.
- [ ] **Unbounded work is bounded** *(December 2026)*: recurrence rules (allowed parts only, at most 50,000 periods or 250 ms), group bookings (40 registrations), ticket streams (4 per ticket, 200 per address, 5,000 per process), heavy image work (two slots per process, `lib/imageWork.ts`), offline sync charged per item. Tested in `tests/unit/recurrence-safety.test.ts`, `recurrence-timezone.test.ts`, `ticket-stream-registry.test.ts`, `image-work.test.ts` and `tests/integration/offline-sync-cost.db.test.ts`.

## Realtime check-in

- [ ] **Check-in publishes only through `commitCheckInProjection` (`lib/checkInMutations.ts`).** Channels are keyed by RSVP id, never the ticket token, and a publish failure never fails a check-in. Tested in `tests/unit/ticket-check-in-publish.test.ts` and `ticket-check-in-events.test.ts`.
- [ ] **Cross-bundle singletons live on `globalThis` under `Symbol.for(...)`.** Module scope is duplicated between bundles. See `lib/ticketCheckInEvents.ts` and `lib/ticketStreamRegistry.ts`.

## Webhooks and outbound requests

- [ ] **Webhooks are emitted only after commit, through `emitWebhookEvent` (`lib/webhooks/emit.ts`).** Payloads stay strict DTOs.
- [ ] **Every webhook target is SSRF-checked at save time and at delivery time, with the pinned lookup (`lib/webhooks/urlSafety.ts`).** Changing an endpoint needs a recent sign-in *(December 2026)*. Tested in `tests/unit/webhooks.test.ts` and `tests/integration/webhooks.db.test.ts`.
- [ ] **`WEBHOOKS_ALLOW_PRIVATE_TARGETS` is never relied on outside development and tests.** Tested in `tests/unit/production-check-script.test.ts`.
- [ ] **Operational alerts go through `lib/opsAlerts.ts` redaction, with variable parts as code spans and mentions neutralised, and `POST /api/client-errors` stays same-origin, size-capped, rate limited and returns `204`.** Tested in `tests/unit/ops-alerts.test.ts` and `tests/integration/ops-alerts.db.test.ts`.

## Uploads, storage and email

- [ ] **Images go through validation, decode/resize, metadata stripping and WebP re-encoding, then the app-controlled delivery route.** The bucket stays private. Tested in `tests/unit/image-validation.test.ts`, `upload-route.test.ts` and `storage-key.test.ts`.
- [ ] **Image URL fields accept only a plain `/api/uploads/<key>` path** *(December 2026)*, without dot segments, percent-encoding, backslashes, a query or a fragment, and stored values are checked again at render (`lib/uploadUrl.ts`). Replaced and unused uploads are deleted (`lib/uploadCleanup.ts`). Tested in `tests/unit/upload-url.test.ts`, `upload-cleanup.test.ts`, `event-website-stored-links.test.ts` and `tests/integration/upload-cleanup.db.test.ts`.
- [ ] **Email is queued in `OutboxMessage`, and request paths never wait for SMTP.** A new kind goes in `BULK_OUTBOX_KINDS` if sent to a whole audience, in `ACCOUNT_OUTBOX_KINDS` if it is account access mail, and in `OUTBOX_KINDS_ADDED_AFTER_1_0` (`lib/outbox.ts`). Queue it with its organisation so it takes turns fairly *(December 2026)*. Tested in `tests/unit/outbox.test.ts`, `outbox-worker.test.ts` and `tests/integration/outbox-fairness.db.test.ts`.
- [ ] **Organiser values in email designs are escaped, and URLs are limited to absolute http(s) (`safeHttpUrl` in `lib/safeHttpUrl.ts`).** Attendee names print only when they read like a name (`lib/email/personName.ts`, *December 2026*). Tested in `tests/unit/broadcast-designs.test.ts`, `safe-http-url.test.ts` and `email-attendee-names.test.ts`.
- [ ] **Hackathon emails and attendance confirmation are never sent automatically.** Tested in `tests/integration/attendance-check.db.test.ts` and `hackathon-email-toggles.db.test.ts`.

## Headers, proxy and configuration

- [ ] **CSP nonces (`proxy.ts`), security headers (`next.config.ts`), trusted proxy-IP handling, Server Action origins, Redis fail-closed and production TLS checks are not loosened without a documented security change.** Tested in `tests/unit/proxy-headers.test.ts`, `rate-limit-redis-outage.test.ts` and `env.test.ts`.
- [ ] **`proxy.ts` runs for every page** *(December 2026)*. Matcher exclusions are anchored, prefetch and `next-action` requests are included, paths are classified after one percent-decode and lower-casing, other methods get `405`, and control characters get `400`. Tested in `tests/unit/proxy-matcher.test.ts`, `proxy-methods.test.ts` and `proxy-control-characters.test.ts`.
- [ ] **`/api/health` stays dependency-free and returns only `ok` and `time`, and `/api/health/db` and `/api/internal/outbox` stay bearer-protected.** The build commit appears only on the authenticated probe. Tested in `tests/unit/operations-routes.test.ts`.
- [ ] **Production refuses weak configuration at startup** *(December 2026)*: published, placeholder, predictable or reused secrets (`scripts/production-secret-rules.mjs`), and database TLS that does not verify the server (`scripts/database-tls-rules.mjs`). Relaxations (`ALLOW_PLAINTEXT_LOCAL_SERVICES`, the CI test mode) stay narrow and announced (`scripts/transport-relaxations.mjs`). Tested in `tests/unit/production-check-script.test.ts`, `database-tls-rules.test.ts` and `transport-relaxations.test.ts`.
- [ ] **A new required env var is added to `lib/env.ts`, `scripts/check-production-env.mjs`, `.env.example` and the docs.** See [Add config](/guides/add-config).

## Supply chain and deployment

- [ ] **Every GitHub Action is pinned to a full commit SHA, and jobs get no token permissions beyond `contents: read`** *(December 2026)*. Enforced by `tests/unit/ci-workflow-hardening.test.ts`.
- [ ] **Every Dockerfile `FROM` is pinned by digest, and `.dockerignore` excludes what `.gitignore` does.** Enforced by `tests/unit/container-image-hardening.test.ts`.
- [ ] **A package a production image needs is a `dependency`, never a `devDependency`, and the migration image stays production-only.** Enforced by `tests/unit/migrator-audit-coverage.test.ts` and the Quality gate's migration-image step.
- [ ] **The Helm chart keeps its hardening**: no API token, read-only root filesystem, the migration Job's own labels and minimal secret keys, Ingress TLS. Enforced by `tests/unit/helm-chart-hardening.test.ts`.
- [ ] **Exact or patch ranges stay on security-sensitive dependencies** (`next`, `next-auth`, `sanitize-html`, `sharp`, `jose`, `ioredis`), and `npm audit --omit=dev` stays clean. Major Dependabot upgrades get a human review.

## Database and migrations

- [ ] **Migrations are additive, and the locks they take are reviewed.** New enum values and new encodings are recorded in the rollback notes. A migration that locks `RSVP` or `Event` says to run it outside doors-open hours. See `docs/production-operations.md`, plus `tests/unit/migration-safety.test.ts` and the CI drift check.
- [ ] **A new migration's name sorts after every existing one** *(December 2026)*. Name it by hand with a timestamp after the newest. Enforced by `scripts/check-migration-order.mjs` in CI and `tests/unit/migration-order.test.ts`.
- [ ] **Raw SQL timestamps use `lib/sqlTimestamp.ts`.** The database TimeZone must not shift them. Tested in `tests/integration/raw-sql-timezone.db.test.ts`.
- [ ] **Audit triggers and constraints are preserved, and audit records for deletions are written in the same transaction as the delete.** Enforced by `npm run db:verify` (`scripts/verify-production-schema.mjs`) and `tests/integration/audit-transactions.db.test.ts`.

## Further reading

- [docs/SECURITY.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/SECURITY.md), [docs/PERMISSIONS.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/PERMISSIONS.md), [docs/AUTH_REVIEW.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/AUTH_REVIEW.md) (historical)
- [Permissions](/architecture/permissions), [Auth and sessions](/architecture/auth-and-sessions), [Mutation cores](/architecture/mutation-cores), [Webhooks](/api/webhooks)
- [Testing](/reference/testing), [Configuration](/reference/configuration)
