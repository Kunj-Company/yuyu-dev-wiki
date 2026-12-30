# Super admin

The super-admin area (`/super-admin`) is the instance operator's console. It is separate from any organisation, has its own top bar instead of the dashboard sidebar, and is open to exactly one account: the user whose email matches `SUPER_ADMIN_EMAIL`, after a fresh TOTP step-up. It holds instance settings (account-creation switch, SMTP and the sending rate, Google SSO, backup posture, an alerts webhook, branding and the home page, the hosting credit, the privacy page, the legal pages and page visit counting), read-only insights across every organisation (including which features organisations use), operations controls for the outbox and retention, monitoring, and the audit log. This page also covers the operational alerts pipeline and the health endpoints that sit beside it. Branding, the hosting credit and the legal pages have their own page: [Branding and legal pages](/features/instance-branding-and-legal).

## Key files

| Path | Role |
| --- | --- |
| `app/super-admin/layout.tsx` | Layout. Calls `requireSuperAdminMfa`, renders `SuperAdminTopBar` |
| `app/super-admin/*/page.tsx` | One page per area, and each calls `requireSuperAdminMfa` itself |
| `lib/permissions.ts` | `requireSuperAdmin`, `requireSuperAdminMfa` |
| `lib/superAdminMfa.ts` | Signed step-up cookie `yuyu.super-admin-mfa.v1` (10 minutes) |
| `app/actions/super-admin-mfa.ts` | `verifySuperAdminMfa` |
| `lib/superAdminPosture.ts` | `getSuperAdminAuthenticatorState`, the "no authenticator" warnings |
| `lib/buildInfo.ts` | `buildCommit`: the image's build commit from `YUYU_BUILD_SHA` |
| `lib/instanceSettings.ts` | `InstanceSetting` readers: `getEmailSettings`, `getGoogleSsoSettings`, `isNewUserRegistrationEnabled`, `resolveBackupPosture` |
| `lib/instanceConfigSecrets.ts` | AES-GCM encryption of instance secrets |
| `app/actions/instance-settings.ts` | Save settings, account-creation switch, test email, alerts webhook and test, hosting credit, privacy page, page visit and registration form counting (`setPageAnalyticsEnabled`) |
| `app/actions/instance-branding.ts`, `app/actions/legal-pages.ts` | Branding and instance logo; legal page texts |
| `app/actions/instance.ts` | Maintenance: deliver outbox now, purge expired tokens, retry failed email, record restore verification |
| `lib/superAdminData.ts`, `lib/superAdminInsights.ts` | Parameterised aggregate queries and pure formatting helpers |
| `lib/featureAdoption.ts` | The Adoption page's counts (see [Analytics](/features/analytics#super-admin-adoption-page)) |
| `lib/opsAlerts.ts` | Operational alerts: redaction, de-duplication, rate caps, delivery |
| `instrumentation.ts` | Installs alert forwarding and `onRequestError`, logs the authenticator warning at start |
| `app/api/client-errors/route.ts` | Browser crash reports into ops alerts |
| `app/api/health/route.ts`, `app/api/health/db/route.ts`, `app/api/internal/outbox/route.ts` | Liveness, readiness, scheduler trigger |
| `scripts/check-instance-secrets.mjs` | Checks that the current key decrypts every stored secret, without printing them, and reports the super-admin's authenticator state |

## How it works

### Access

```mermaid
flowchart TB
  R["Request to /super-admin/..."] --> S{"Signed in?"}
  S -->|"no"| L["redirect /login"]
  S -->|"yes"| E{"email matches SUPER_ADMIN_EMAIL?"}
  E -->|"no"| N["notFound()"]
  E -->|"yes"| M{"MFA enabled and valid proof cookie for this sign-in?"}
  M -->|"no"| V["redirect /super-admin-mfa"]
  M -->|"yes"| P["render page"]
```

- `requireSuperAdmin` compares the signed-in user's email with `SUPER_ADMIN_EMAIL` case-insensitively and calls `notFound()` on a mismatch, so the panel's existence does not leak.
- `requireSuperAdminMfa` also requires `mfaEnabledAt` and a valid proof cookie. The proof is `base64url(JSON { userId, sessionVersion, authenticatedAt, expiresAt }).signature`, where the signature is HMAC-SHA256 under `AUTH_SECRET` over `super-admin-mfa:<payload>` and is compared in constant time. It is bound to `sessionVersion`, so "sign out everywhere", a password change or an MFA change revokes it at once, and to the time the web session signed in (`authenticatedAt`), so signing out ends it and a later sign-in needs its own step-up.
- `verifySuperAdminMfa` uses the `auth` rate-limit bucket and consumes a one-time TOTP code (`consumeMfaCode`). Wrong codes count towards the same per-account lockout as sign-in (`lib/mfaLockout.ts`: after 5 wrong codes in a row, code entry pauses, starting at a minute and doubling up to 15 minutes).
- Layouts do not re-run on client navigation, so **every page and every super-admin Server Action calls `requireSuperAdminMfa` itself**. The exception is `verifySuperAdminMfa`, which uses `requireSuperAdmin` because it creates the proof. `tests/unit/super-admin-page-guards.test.ts` enforces this for pages.

**Authenticator posture.** The step-up needs an authenticator, but the first one is enrolled with a sign-in alone. Until the `SUPER_ADMIN_EMAIL` account has one, anyone who can sign in to it could enrol their own. `getSuperAdminAuthenticatorState` reports `not-configured`, `no-account`, `missing` or `enrolled`. A `no-account` or `missing` state is logged as a warning at each production start (and so forwarded to the alerts webhook), reported by `scripts/check-instance-secrets.mjs`, shown on `/super-admin-mfa`, and shown as a callout on Monitoring (for example when another account matching the email has none). The text never includes the address.

### Pages

| Path | Shows |
| --- | --- |
| `/super-admin` | Overview: 30-day activity sparklines, queue and API client summaries |
| `/activity` | Daily signups, organisations, events, RSVPs, check-ins, feedback, broadcasts |
| `/adoption` | Which features organisations use: organisations with events and active in the last 30 days, events in the last 90 days, active organisers over 7 and 28 days, app users, whether page visit counting is on (linking to Settings), and per feature (page visits included) the organisations that used it and use in the last 90 days. Counted from existing tables when the page opens; drafts and cancelled events left out (`lib/featureAdoption.ts`) |
| `/audit` | Searchable audit log with sensitive values redacted |
| `/auth` | Account-creation switch, sign-in accounts, sessions, verification tokens |
| `/email` | Outbox volume by kind and status, plus bounces and complaints: daily rates, the busiest organisations, suppressions by reason, a one-address lookup with remove and suppress, the alert thresholds, the bounce mailbox and the provider webhooks (see [Bounces and complaints](/features/email-bounces#super-admin-email-page)). Never recipients or contents |
| `/deletions` | Pending account deletions, soonest first, with **Cancel deletion** (see [Account deletion](/features/account-deletion#super-admin)) |
| `/events`, `/orgs`, `/orgs/[orgId]`, `/users`, `/users/[userId]`, `/invites` | Instance-wide directories. A person's page can start an account deletion on a support request |
| `/monitoring` | Database health, configuration checks, the build commit, the authenticator warning, per-process API route stats (`withApiMonitoring`) |
| `/operations` | Backup posture, queue health, retention (including the last run of the daily retention policy job), maintenance buttons |
| `/security` | MFA adoption, admins without MFA, unverified accounts, sign-in methods, sensitive audits (`SECURITY_AUDIT_ACTIONS`, now including sign-in account limits, wrong passwords for an existing account (`SIGN_IN_PASSWORD_FAILED`, at most one entry per account every 15 minutes, no address, email or password), wrong secrets for an existing machine API credential (`API_CREDENTIAL_AUTH_FAILED`, the first in each hour per credential, ids only), failed and locked second-factor challenges, recovery codes used or replaced, event-group personal data removal, the page visit switch (`PAGE_ANALYTICS_SETTING_UPDATED`) and organisation analytics downloads (`ORG_ANALYTICS_EXPORTED`)), API client lifecycle |
| `/settings` | Branding and home page, SMTP and sending rate, Google sign-in, backup posture, alerts webhook, hosting credit, privacy page, **Count page visits and registration form use**, **Retention** (the longest any organisation may keep guests' details, and how long the audit log is kept; see [Retention policies](/features/retention-policies)), **Wallet passes** (Apple and Google credentials, live updates) and **Push notifications** (web push key pair, Android and iOS app channels) |
| `/settings/legal` | Editable privacy policy and terms of use |
| `/storage` | Database size, largest tables, per-organisation footprint |

Insights are read-only, parameterised and capped. Search input is limited to 120 characters (`ADMIN_SEARCH_MAX_LENGTH`) and paging to 1000 pages (`ADMIN_MAX_PAGE`). Queries select aggregates and display fields, never tokens, hashes, answers, storage keys or message bodies. Profile pictures are shown only when their stored URL is a plain upload path (`hasPlainUploadPath`). Error text shown on the Operations page and in the audit tables goes through `redactSensitiveText` (`lib/redactSensitiveText.ts`), whose patterns run in linear time; text over 20,000 characters is first cut at a whitespace or quote (`cutForRedaction`), so no partial address or link is shown.

**Build commit.** Images built with the `YUYU_BUILD_SHA` build argument record the commit. `buildCommit` returns its first 12 hex characters, shown on Monitoring as "Build …" (or "Build commit not recorded") and as an `X-Yuyu-Build` header on the authenticated `/api/health/db` probe. Public routes never show it, because it would tell anyone which fixes a deployment does not have yet.

### Instance settings

The singleton `InstanceSetting` row (`id = "global"`, `INSTANCE_SETTINGS_ID`) holds:

| Group | Fields | Notes |
| --- | --- | --- |
| Account creation | `allowNewUserSignups` | Turns off password and Google sign-up. Existing users can still sign in |
| SMTP | `emailFrom`, `smtpService`, `smtpHost`, `smtpPort`, `smtpSecure`, `smtpUser`, `smtpPasswordEncrypted`, `smtpAllowUnauthenticated` | Once saved, replaces the `SMTP_*` env values **as a whole** |
| Sending rate | `emailSendRatePerMinute` | 1 to 600 (database `CHECK`). Null falls back to `EMAIL_SEND_RATE_PER_MINUTE`, then 20. See [Email and broadcasts](/features/email-and-broadcasts) |
| Google SSO | `googleClientId`, `googleClientSecretEncrypted` | Also the OAuth client Google Sheets sync uses |
| Google Sheets sync | `googleSheetsSyncEnabled` | Default `false`. Lets organisations connect Google Sheets when the Google client and a public address are also set. See [Integrations](/features/integrations#google-sheets) |
| Notion app | `notionClientId`, `notionClientSecretEncrypted` | A public Notion integration for **Connect with Notion**. No environment fallback. See [Integrations](/features/integrations#notion) |
| Backup posture | `backupProvider`, `backupLastSuccessAt`, `backupRetentionDays` | Display only. Yuyu does not run backups |
| Alerts webhook | `opsWebhookUrlEncrypted`, `opsWebhookEnabled`, `opsWebhookIncludeWarnings` | Only the URL's host is ever shown |
| Branding and home page | `instanceName`, `instanceLogoKey`, `instanceHomePath` | See [Branding and legal pages](/features/instance-branding-and-legal) |
| Hosting credit | `hostingCreditEnabled`, `hostingCreditName`, `hostingCreditUrl`, `hostingCreditDescription`, `hostingCreditShowLogo` | Same page |
| Privacy page | `privacyOperatorName`, `privacyContactEmail`, `privacyChildrenEnabled`, `privacyChildrenText`, `privacyUpdatedAt` | Same page |
| Legal pages | `privacyPolicyBody`, `privacyPolicyBodyUpdatedAt`, `termsBody`, `termsUpdatedAt` | Same page |
| Email alert thresholds | `bounceAlertBasisPoints`, `complaintAlertBasisPoints` | 1 = 0.01%, 1 to 10,000; null uses 5% and 0.3%. Set on the Email page |
| Bounce mailbox | `bounceMailboxEnabled`, `bounceMailboxAddress`, `bounceImapHost`, `bounceImapPort`, `bounceImapSecure`, `bounceImapUser`, `bounceImapPasswordEncrypted`, `bounceImapFolder`, `bounceMailboxDeleteReports` | Off by default; the password is write-only and must be re-entered when the server or username changes. Set on the Email page |
| Retention | `retentionMaxGuestMonths`, `auditLogRetentionMonths` | Null means no limit and keep every audit entry |
| Count page visits and registration form use | `pageAnalyticsEnabled` | Default `true`. One switch for page visits (event and event group pages) and registration form counting. Cached for 30 seconds per process; the saving process stops or starts counting at once. See [Analytics](/features/analytics#turning-counting-off) |
| Wallet passes | `appleWalletPassTypeId`, `appleWalletTeamId`, `appleWalletKeysEncrypted`, `appleWalletCertExpiresAt`, `googleWalletIssuerId`, `googleWalletAccountEmail`, `googleWalletKeyEncrypted`, `walletLiveUpdatesEnabled` | Certificates and keys are write-only ciphertext under the domain-separated instance key. See [Wallet passes](/features/wallet-passes) |
| Push notifications | `webPushEnabled`, `webPushPublicKey`, `webPushPrivateKeyEncrypted`, `webPushSubject`, `fcmEnabled`, `fcmProjectId`, `fcmServiceAccountEncrypted`, `apnsEnabled`, `apnsTeamId`, `apnsKeyId`, `apnsBundleId`, `apnsPrivateKeyEncrypted`, `apnsSandbox` | Each channel off by default. Changing the VAPID key pair, Firebase project, bundle ID or APNs environment deletes that channel's devices. See [Push notifications](/features/push-notifications) |

Settings are read from PostgreSQL at send or sign-in time, so they apply on every replica without a restart (branding, the hosting credit and the legal pages are cached for at most a minute per process). Secrets are write-only in the UI and encrypted with AES-256-GCM under a key derived from `MFA_ENCRYPTION_KEY` by HKDF with the label `yuyu-instance-service-settings-v1`. Every save writes the `v2.` form, with the setting's purpose (its column, and for an email provider webhook its provider; `InstanceSecretPurpose` in `lib/instanceConfigSecrets.ts`) as associated data, so a value moved to another column does not decrypt. Older `v1.` values are still read and become `v2.` on the next save; a `v1.` value holding a push or pass token is refused when read for a setting. The previous release cannot read a `v2.` value, so avoid saving settings while replicas of an older release still run. A secret that cannot be decrypted raises `InstanceSecretUnreadableError`.

**A saved secret stays bound to its destination.** A blank password field normally keeps the saved SMTP password, but only while the SMTP service, host, port, TLS setting and username stay the same. Changing any of them requires entering the password again, so a stored password can never be sent to a new server. Likewise, changing the Google client ID requires its secret. The audit event records `smtpServerChanged` and `googleClientIdChanged`.

Every settings action calls `requireSuperAdminMfa` and the `action` rate-limit bucket. Changes are audited: `NEW_USER_REGISTRATION_SETTING_UPDATED`, `INSTANCE_SERVICE_SETTINGS_UPDATED`, `INSTANCE_TEST_EMAIL_SENT`, `OPS_WEBHOOK_SETTINGS_UPDATED`, `OPS_WEBHOOK_TEST_SENT`, and for the settings on the branding page `INSTANCE_BRANDING_UPDATED`, `INSTANCE_LOGO_UPLOADED`, `INSTANCE_LOGO_REMOVED`, `HOSTING_CREDIT_UPDATED`, `HOSTING_CREDIT_RESET`, `PRIVACY_SETTINGS_UPDATED`, `PRIVACY_SETTINGS_RESET`, `LEGAL_PAGE_UPDATED` and `LEGAL_PAGE_RESET`. The page visit and registration form switch is audited as `PAGE_ANALYTICS_SETTING_UPDATED` with the new value. Wallet and push settings are audited as `WALLET_SETTINGS_UPDATED`, `WALLET_SETTINGS_REMOVED`, `WALLET_LIVE_UPDATES_UPDATED`, `WEB_PUSH_SETTINGS_UPDATED` and `APP_PUSH_SETTINGS_UPDATED`, with identifiers and counts only, never a key. The integration settings are audited as `GOOGLE_SHEETS_SYNC_SETTING_UPDATED`, `NOTION_APP_SETTINGS_UPDATED` (the client id and whether the secret changed) and `NOTION_APP_SETTINGS_REMOVED`; organisations' integration connects, disconnects and sync changes are listed with the security events.

### Maintenance actions (`app/actions/instance.ts`)

All run through `runMaintenance`, which requires `requireSuperAdminMfa` and the `action` rate-limit bucket.

| Action | Effect | Audit |
| --- | --- | --- |
| `deliverInstanceOutbox` | Runs an outbox delivery pass now, at the configured sending rate | `INSTANCE_OUTBOX_DELIVERED` |
| `purgeExpiredVerificationTokens` | Deletes expired verification tokens | `EXPIRED_VERIFICATION_TOKENS_PURGED` |
| `retryFailedOutboxMessages` | Requeues `FAILED` messages created in the last 7 days through `requeueFailedOutboxMessages` (`lib/outbox.ts`). Older failures are left for retention, so stale broadcasts are never resent. In the same statement, each requeued broadcast recipient is taken back out of its broadcast's `failedCount`, so the retry's outcome is counted once (see [Email and broadcasts](/features/email-and-broadcasts)) | `FAILED_OUTBOX_MESSAGES_REQUEUED` |
| `recordBackupRestoreVerification` | Records a restore drill | `BACKUP_RESTORE_VERIFIED` |

### Operational alerts (`lib/opsAlerts.ts`)

When the alerts webhook is enabled, each app process posts `{ text }` to a Mattermost- or Slack-compatible incoming webhook for:

- uncaught server errors (`onRequestError` in `instrumentation.ts`), reported with the route pattern rather than the path
- server `console.error` lines, plus `console.warn` lines when **Include warnings** is on (`installOpsAlertForwarding`), which includes the start-up authenticator warning
- Auth.js errors passed to its logger (`lib/authLogger.ts`), such as configuration and provider failures, but not routine outcomes like a wrong password
- email delivery: a retried failure is a warning and a permanent one an error, an SMTP login or connection failure raises one "Email delivery paused" warning, and guest confirmations being spread out raise a warning
- a door station locked after repeated wrong PINs
- browser crashes via `POST /api/client-errors`
- an "Instance started" note at boot

**Browser crash reports** are accepted only from the site's own pages: `Sec-Fetch-Site: same-origin` and an `Origin` equal to the `NEXT_PUBLIC_BASE_URL` origin. Bodies over 4 KB are dropped, the `clientError` bucket allows 10 per minute per IP, and the route always returns an empty `204`, so it reveals nothing. Because anyone can send them, browser reports have their **own** alert budget and de-duplication, and can never use up the allowance that real server alerts depend on.

| Control | Value |
| --- | --- |
| Settings cache per process | 60 s |
| De-duplication window | 5 minutes, then a repeat count |
| Rate cap | 30 alerts per minute per process, and 5 per minute for browser reports |
| Request timeout | 5 s |
| Text cap | 600 characters. Text is truncated (only the first 2,000 characters are scanned, cut at a whitespace or quote so no partial address or link is shown; a single unbroken run longer than that is shown as "…") and then passed through `redactAlertText`, which removes URLs (including protocol-relative and `www.` links), connection strings, emails, bearer values, basic credentials, `token=` parameters, labelled secrets (`password: …`, `pin=…`), phone numbers, and opaque runs of 20 or more characters that contain a digit (ticket and certificate tokens are 24) or are 32 or longer |
| Formatting | Every variable part is sent as a single-line code span, with `@` mentions neutralised |
| URL rule | `parseOpsWebhookUrl`: `https:` in production, no user info. Then the organisation webhook target rules (`lib/opsWebhookTransport.ts` over `lib/webhooks/urlSafety.ts`): port 443 or 8443, no local or internal host names, every resolved address public unicast; checked on save, on **Send test message** and before every post, with the connection pinned to the checked address, no redirects and the response body never read |
| Private network | `OPS_WEBHOOK_ALLOW_PRIVATE_TARGETS=1` lifts the address rules for the alerts webhook only, for a chat server on the operator's own network; honoured in production, still `https` there. `WEBHOOKS_ALLOW_PRIVATE_TARGETS` lifts them outside production as before. Neither allows link-local addresses (169.254.0.0/16, fe80::/10) or, in production, loopback and `localhost` |
| Test result | Sent, the HTTP status, the address is not allowed, or "Could not reach the webhook." (DNS, connection, TLS and timeouts alike) |

Alerting is best effort. It never throws into the request that raised it, and work done to deliver an alert is marked so its own logs cannot re-alert.

### Health and scheduler endpoints

| Endpoint | Protection | Purpose |
| --- | --- | --- |
| `GET /api/health` | Public. Excluded from the proxy rate limit | Liveness with no database or Redis dependency. Returns only `{ ok, time }`: no uptime, version or dependency state |
| `GET /api/health/db` | `Authorization: Bearer $HEALTHCHECK_SECRET` | Database readiness, plus the `X-Yuyu-Build` header when the build recorded a commit |
| `POST /api/internal/outbox` | `Authorization: Bearer $CRON_SECRET` | Outbox, webhooks, retention, page visit flush and registration form flush pass |

Secrets are checked with `bearerSecretMatches`. A wrong or missing secret gets a plain `404`.

## Invariants

- **Every super-admin page and action calls `requireSuperAdminMfa`.** The layout check alone is not enough, because client navigation skips it.
- **A mismatch is `notFound()`, never `403`.** Do not reveal the panel to other users.
- **The step-up proof is bound to the user, session version and sign-in.** Do not widen it.
- **Insights never select secrets or content.** No tokens, hashes, answers, storage keys, email recipients or bodies. Keep queries parameterised (`Prisma.sql`) and capped.
- **Instance secrets are write-only and bound to their destination.** Never send a decrypted secret to the browser. Show only presence, or the host for the webhook URL. A change of server or client ID needs the secret again.
- **The build commit is shown only to operators.** Never add it to a public route.
- **`MFA_ENCRYPTION_KEY` must be identical on every replica and job.** A replica with a different key stays healthy but cannot send email, use Google sign-in, post alerts or verify TOTP. Run `node scripts/check-instance-secrets.mjs` before rotating or deploying (Helm `migration.checkInstanceSecrets=true`).
- **Alert text leaves the instance**, so it must go through `redactAlertText`. Never put request paths, query strings or payloads into an alert.
- **The alerts webhook follows the organisation webhook target rules.** An instance whose saved alerts URL is on a private address or another port stops posting alerts until `OPS_WEBHOOK_ALLOW_PRIVATE_TARGETS=1` is set, and logs one line per process saying so.
- **Health liveness must not depend on Redis or the database**, and must not reveal uptime or version.

## Making changes

- **Add an instance setting.** Follow [Add config](/guides/add-config). Add the column to `InstanceSetting` with a migration, a reader in `lib/instanceSettings.ts` (encrypt secrets with `encryptInstanceConfigSecret`), a field in the settings form and its save action (which must call `requireSuperAdminMfa` and the `action` bucket), and an audit action that records booleans rather than values. Keep reads at use time, with no module-level cache, or a short per-process cache that the save action clears.
- **Add an insights panel.** Put the SQL in `lib/superAdminData.ts` (aggregates only, with the `utcTimestamp` helper for day buckets) and the formatting in `lib/superAdminInsights.ts`, and call `requireSuperAdminMfa()` at the top of the page. Add guard coverage to `tests/unit/super-admin-page-guards.test.ts`.
- **Add a maintenance action.** Wrap it in `runMaintenance` in `app/actions/instance.ts`, record an audit event, and test in `tests/unit/super-admin-maintenance-actions.test.ts`.
- **Raise a new alert.** Call `reportOpsAlert({ level, source, title, error, context })`. It never throws.

## Testing

| File | Covers |
| --- | --- |
| `tests/unit/super-admin-page-guards.test.ts`, `super-admin-permissions.test.ts` | Every page guarded, email matching, `notFound` |
| `tests/unit/super-admin-mfa.test.ts`, `super-admin-mfa-action.test.ts` | Proof signing, expiry, session-version and sign-in binding |
| `tests/unit/super-admin-posture.test.ts`, `tests/integration/super-admin-posture.db.test.ts` | Authenticator state and warnings |
| `tests/unit/super-admin-data.test.ts`, `super-admin-insights.test.ts` | Queries and formatting |
| `tests/unit/super-admin-maintenance-actions.test.ts`, `instance-admin-actions.test.ts` | Maintenance and settings actions, secret rebinding |
| `tests/unit/instance-settings.test.ts`, `instance-config-secrets.test.ts` | Settings resolution, encryption |
| `tests/unit/ops-alerts.test.ts`, `tests/integration/ops-alerts.db.test.ts` | Redaction, budgets, de-duplication, delivery |
| `tests/unit/operations-routes.test.ts`, `bearer-secret.test.ts` | Health and internal endpoints |
| `tests/integration/feature-adoption.db.test.ts` | The Adoption page's counts |

```bash
npx vitest run tests/unit/super-admin-page-guards.test.ts tests/unit/super-admin-mfa.test.ts tests/unit/ops-alerts.test.ts tests/unit/super-admin-posture.test.ts
```

## Further reading

- [docs/production-operations.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/production-operations.md)
- [docs/SECURITY.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/SECURITY.md)
- [docs/CONFIGURATION.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/CONFIGURATION.md)
- [Branding and legal pages](/features/instance-branding-and-legal)
- [Auth and sessions](/architecture/auth-and-sessions)
- [Background jobs](/architecture/background-jobs)
- [Email and broadcasts](/features/email-and-broadcasts)
- [Configuration reference](/reference/configuration)
