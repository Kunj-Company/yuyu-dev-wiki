# Integrations: Google Sheets and Notion sync

**Settings → Integrations** lets an organisation connect an outside account and keep a copy of an event's registrations there, one spreadsheet row or Notion page per registration. Yuyu is the source: the copy is rewritten as registrations change, and edits made in the copy are overwritten. This page covers the provider-neutral framework (roadmap item 7.2) and its two adapters, [Google Sheets](#google-sheets) and [Notion](#notion). People-facing instructions are in the help centre at `/help/developers/integrations`.

## Key files

| Path | Role |
| --- | --- |
| `app/dashboard/[orgSlug]/settings/integrations/page.tsx`, `layout.tsx` | The settings page; the layout guards `integrations.manage` |
| `app/dashboard/[orgSlug]/settings/integrations/notion/page.tsx` | The Notion connect page |
| `app/actions/integrations.ts` | Thin Server Actions: column options, create a sync, change columns, Resync, stop, disconnect |
| `lib/core/integrations.ts` | `requireIntegrationAdmin` and the sync and connection mutations |
| `lib/integrations/adapter.ts` | `IntegrationAdapter`, `IntegrationProviderError`, `IntegrationPartialWriteError` |
| `lib/integrations/adapters.ts` | `BUILT_IN_ADAPTERS` |
| `lib/integrations/providers.ts` | Providers, labels and limits |
| `lib/integrations/connections.ts` | `saveIntegrationConnection`, the only way a provider saves a connection |
| `lib/integrations/credentials.ts` | Strict credential schema and AES-256-GCM encryption |
| `lib/integrations/columns.ts` | The column catalogue and value formatting |
| `lib/integrations/dirty.ts` | Marking registrations for their syncs (`markIntegrationRowsDirty…`) |
| `lib/integrations/worker.ts` | `runIntegrationSyncBatch`, the sync pass |
| `lib/integrations/quota.ts` | Per-minute request budgets in `IntegrationQuotaWindow` |
| `lib/integrations/queries.ts` | Read models for the settings page |
| `lib/integrations/google/*`, `lib/core/googleSheetsConnect.ts`, `app/api/integrations/google-sheets/{start,callback}/route.ts` | The Google Sheets adapter and its OAuth flow |
| `lib/integrations/notion/*`, `lib/core/notionIntegration.ts`, `app/actions/integrations-notion.ts`, `app/api/integrations/notion/callback/route.ts` | The Notion adapter, OAuth and token connections |
| `lib/core/googleSheetsSettings.ts`, `lib/core/notionAppSettings.ts`, `app/actions/google-sheets-settings.ts`, `app/actions/notion-app-settings.ts` | The super-admin instance settings for each provider |
| `tests/helpers/fakeIntegrationAdapter.ts` | An in-memory adapter that behaves like a spreadsheet |

## Who can use it

- The catalogue permission `integrations.manage` ([Permissions](/architecture/permissions)): owners and admins only. It cannot be given to a custom role, because it copies guests' details to a service outside Yuyu. The integrations layout calls `guardOrgPermission(orgSlug, "integrations.manage")`, and every mutation checks it again in `requireIntegrationAdmin`.
- Connecting, starting a sync and adding columns to one need a sign-in within the last 10 minutes (`hasRecentAuthentication`), because they decide which personal data leaves Yuyu. Resync, removing columns, stopping a sync and disconnecting do not.
- Every change shares the `integrationManage` rate limit (30 per minute per member and address).

## Data model

Migration `20270206180000_integrations_framework` adds four tables and three enums (`IntegrationProvider`: `GOOGLE_SHEETS`, `NOTION`; `IntegrationConnectionStatus`: `ACTIVE`, `NEEDS_RECONNECT`; `IntegrationSyncStatus`: `ACTIVE`, `ERROR`), with CHECK constraints that back the application's validation.

| Model | Holds |
| --- | --- |
| `IntegrationConnection` | Organisation, provider, account label, encrypted credentials and their expiry, granted scopes, who connected it, status, last error, a rate-limit back-off (`backoffUntil`) and a refresh lease. Up to 10 per organisation |
| `IntegrationSync` | One event copied to one target through one connection: target id, label and link, chosen column keys, status, Resync flag, last sync and error, failure count, next attempt, worker lease, and `targetState` (migration `20270207200400_notion_integration`, at most 8,000 characters). Up to 3 per event and 50 per organisation |
| `IntegrationSyncRow` | Which outside row holds each registration: `rsvpId` (ON DELETE SET NULL), the provider's row id, `dirty` and `version`. No personal values |
| `IntegrationQuotaWindow` | Requests made this minute per provider and per connection |

Deleting an event deletes its syncs; deleting a connection deletes its syncs and their row maps. Neither touches what was copied outside. The instance settings add `InstanceSetting.googleSheetsSyncEnabled` (migration `20270208070000_google_sheets_sync`, default false) and `notionClientId` with `notionClientSecretEncrypted` (`20270207200400_notion_integration`).

## Credentials

Credentials (`accessToken`, optional `refreshToken`, `expiresAt` and provider-specific `extra`) are validated with a strict schema and stored as AES-256-GCM ciphertext under a key derived from `MFA_ENCRYPTION_KEY` with the HKDF label `yuyu-org-integration-credentials-v1`. The organisation id is the associated data, so a ciphertext copied into another organisation's row does not decrypt. Credentials are write-only: never selected by a read model, sent to the browser, logged, audited or shown in an error. A connection whose credentials no longer decrypt (after a new `MFA_ENCRYPTION_KEY`) turns `NEEDS_RECONNECT`.

Providers save a connection only through `saveIntegrationConnection`, after their OAuth callback or token form has checked `integrations.manage`, a recent sign-in and the OAuth `state`. Reconnecting passes `replaceConnectionId` and keeps the connection's syncs.

## Columns

The organiser ticks every column; nothing is ticked by default (`lib/integrations/columns.ts`, at most 50):

| Key | Header | Value |
| --- | --- | --- |
| `name` | Name | Account name, else the registered name |
| `email` | Email | Account email, else the registered email |
| `status` | Status | Confirmed, Waitlisted, Pending approval, Declined, or Crew |
| `registeredAt`, `checkedInAt` | Registered at, Checked in at | ISO 8601 in the event's time zone, with its offset (or empty) |
| `team`, `teamRole` | Team, Team role | Team events only: the team name; Leader, Member or Solo |
| `answer:<fieldId>` | The question's label | The answer as text (Yes/No, numbers, `YYYY-MM-DD` dates) |

Never a column, whatever a request asks for: ticket, check-in, certificate, pass, manage or invitation links and tokens, user ids, guardian details, attendance notes and feedback. Values are plain text without control characters, at most 2,000 characters, and adapters write them literally, never as formulas. A question deleted later keeps a "Removed question" header with empty cells until the columns are edited, so other columns do not shift.

## What marks a registration for syncing

Marking is one indexed `INSERT … ON CONFLICT DO UPDATE` on `IntegrationSyncRow` that sets `dirty` and increments `version`. The `…Later` variants run in the background and never fail or slow the action.

- **Registration and check-in commit points.** `emitWebhookEvent` (`lib/webhooks/emit.ts`) is already called after every registration create, status change, check-in and undo; for `registration.*` and `checkin.*` types it also calls `markIntegrationRowsDirtyLater`. So does every machine API and MCP write, because they go through the same cores.
- **Edits without a webhook:** an organiser's edit of a guest's name, email or answers (`lib/core/rsvpAdmin.ts`), team moves and renames (`markTeamIntegrationRowsDirtyLater`, `lib/core/teams.ts`), and an account holder renaming themselves (`markUserIntegrationRowsDirtyLater`, `lib/core/accountProfile.ts`).
- **Deletion:** a cancelled or removed registration is deleted, the foreign key clears its row's `rsvpId`, and the worker deletes the outside row.
- **Anonymising** a registration (account deletion, a retention policy) marks its rows, so the next sync writes the anonymised values over them.
- **Resync**, creating a sync or changing its columns marks every registration of the event.

## The sync worker

`runIntegrationSyncBatch` (`lib/integrations/worker.ts`) runs every minute on its own timer in each app process (`runIntegrationPass` in `lib/outboxWorker.ts`, beside email and webhooks, never delaying either) and from `POST /api/internal/outbox` (`runOutboxScheduler`). A failed pass is logged as an operational error (`source: "integrations"`). A pass:

1. Lists the providers whose adapter says the instance is configured.
2. Claims up to 10 due syncs with work (Resync, no target yet, dirty rows or rows of deleted registrations) whose connection is `ACTIVE` and not backing off, with `FOR UPDATE SKIP LOCKED` and a lease (`lockedAt`, reclaimed after 5 minutes). Claims take turns between organisations (`DeliveryTurn`, queue `integration`).
3. Processes 3 syncs at a time within a 40-second budget: refreshes the access token if needed (under a 1-minute lease on the connection, so replicas never refresh at once); on the first pass or a Resync creates or checks the target and writes the header; deletes the outside rows of deleted registrations; writes dirty rows in batches. At most 1,000 rows per sync per pass.
4. Clears a row's `dirty` only if its `version` did not change while it was being written, so a change that lands mid-write is written again.

Each adapter call gets the decrypted credentials for that call only, and an `AbortSignal` that fires after 20 seconds or at the end of the budget. No sync, refresh or target work starts with less than 5 seconds left; a call cut off by the budget is not a failure.

### Quotas

Before every request the worker takes it from two per-minute budgets in `IntegrationQuotaWindow`, shared by every replica: the provider's instance-wide `perInstance` and the connection's `perConnection`. When the minute is spent the sync waits for the next pass with its progress kept. A provider's `429` (`rate_limited`) sets the connection's `backoffUntil` (the provider's `Retry-After`, or a minute, capped at an hour). Adapters that need extra requests (a schema read, a retry) take them through the call's `takeQuota`.

### Failures

| Adapter error | Effect |
| --- | --- |
| `transient` (network, 5xx, timeouts, anything unexpected) | `consecutiveFailures` + 1, retry after 1, 2, 5, 10, 30 minutes, then hourly; after 10 in a row the sync turns `ERROR` (audited `INTEGRATION_SYNC_STOPPED`) |
| `target_missing` | The sync turns `ERROR` at once, audited |
| `auth` | The connection turns `NEEDS_RECONNECT` (audited `INTEGRATION_CONNECTION_NEEDS_RECONNECT`); none of its syncs runs until **Connect again** |
| `token_rejected` | The token was refused before its stated expiry: it is marked expired and renewed next pass, no failure counted. Refused again right after a renewal, it is `auth` |
| `rate_limited` | Connection back-off, no failure counted |

When a write fails after some rows landed, the adapter throws `IntegrationPartialWriteError`: those rows are saved first, then the failure is handled by its kind. A `transient` failure in a pass that made progress restarts the count at 1, so a sync that keeps moving never stops. Stored messages are the adapter's short, UI-safe text or a generic sentence; an unexpected error's text is never stored. A provider that is not configured leaves its syncs waiting (checked every 15 minutes); nothing is deleted.

## Resync, columns, stopping and disconnecting

- **Resync** sets `resyncRequestedAt`, clears the error and failure count; the next pass rewrites the header and every row. `prepareTarget({ reset: true })` says whether stored row ids survive.
- **Edit columns** validates against the event's current columns and triggers a Resync.
- **Stop syncing** deletes the sync and its row map; the outside copy stays.
- **Disconnect** asks the adapter to revoke the grant (10-second limit), then deletes the connection, its syncs, row maps and quota window in one transaction, even when revoking failed. The screen asks the organiser to remove access at the provider when revocation was not confirmed.

### When the member who connected it loses access

A connection runs with the outside account of the member who made it (`IntegrationConnection.connectedByUserId`). When that member is removed, leaves, has their role lowered so they no longer hold `integrations.manage`, or deletes their account, every connection they made in that organisation is disconnected in the same transaction as the membership change (`lib/core/memberAccessCleanup.ts`, through `lib/integrations/disconnect.ts`): the stored credentials, its syncs, row maps and quota window are deleted, and the syncs stop until another owner or admin connects an account and adds them again. Copies already made stay in the outside service. This automatic path does not ask the provider to revoke the grant, because a provider may revoke per account and so reach the same person's connection in another organisation; the **Disconnect** button still asks. Other members' connections, and the same person's connections elsewhere, are untouched. Each one is audited as `INTEGRATION_DISCONNECTED` with `automatic: true`, and the other owners get a `member-access-notice` email with counts only. Connecting an account re-reads `integrations.manage` inside its transaction under the member's row lock. During an account deletion's grace period the connections keep running; they stop when the account is deleted. See [Permissions](/architecture/permissions#when-a-member-loses-access).

Starting a sync requires ticking that data in the outside service is outside Yuyu's retention and deletion (`acknowledgeOutsideRetention: true`). Yuyu keeps the copy in step, but downloads, shares and version history at the provider, and anything left after a sync is stopped, are the organisation's responsibility.

## Audit

| Action | Metadata |
| --- | --- |
| `INTEGRATION_CONNECTED`, `INTEGRATION_RECONNECTED` | Provider, scope names |
| `INTEGRATION_DISCONNECTED` | Provider, whether revocation was confirmed, sync count; `automatic: true` and a reason when the member who connected it lost access (no actor's choice) |
| `INTEGRATION_SYNC_CREATED` | Provider, event id, column count and names |
| `INTEGRATION_SYNC_COLUMNS_CHANGED` | Provider, columns, columns added and removed |
| `INTEGRATION_SYNC_RESYNC_REQUESTED`, `INTEGRATION_SYNC_REMOVED` | Provider and event id |
| `INTEGRATION_SYNC_STOPPED`, `INTEGRATION_CONNECTION_NEEDS_RECONNECT` | Provider or reason (worker, no actor) |
| `GOOGLE_SHEETS_SYNC_SETTING_UPDATED`, `NOTION_APP_SETTINGS_UPDATED`, `NOTION_APP_SETTINGS_REMOVED` | Super-admin instance settings (the Notion client id and whether the secret changed, never the secret) |

Never a token, an account label or a registration value. The connect, disconnect and sync-change actions are listed with the security events on the super-admin pages.

## Google Sheets

The adapter (`lib/integrations/google/`) copies each sync to a spreadsheet that Yuyu creates in the connected account's Drive.

**Instance setup.** Off by default. Available only when all of these hold (`loadGoogleSheetsConfig`, read on every request): a super admin turned on **Super admin → Settings → Google Sheets sync** (`googleSheetsSyncEnabled`); the instance Google OAuth client is configured (the same client as Google sign-in: saved in Super admin → Settings, else `AUTH_GOOGLE_ID` and `AUTH_GOOGLE_SECRET`); and the instance has a canonical public address (`NEXT_PUBLIC_BASE_URL`, else `AUTH_URL`). The operator enables the Google Sheets API on that client's project (the Drive API is optional, only to label connections with the account's address), adds the redirect URI `<public address>/api/integrations/google-sheets/callback`, and publishes the OAuth consent screen: while it is in **Testing**, Google expires refresh tokens after 7 days.

**Connecting.**

| Step | Route | Checks |
| --- | --- | --- |
| **Connect Google Sheets** / **Connect again** | `GET /api/integrations/google-sheets/start?organisation=<slug>[&reconnect=<id>]` | A navigation from Yuyu itself (`Sec-Fetch-Site` same-origin or none, else 403); signed in; `integrations.manage` and the rate limit; the instance setup; a recent sign-in; the connection limit, or that the connection to replace is this organisation's |
| Consent | Google | The `drive.file` scope only, `access_type=offline`, `prompt=consent`, PKCE S256, no `include_granted_scopes` |
| Callback | `GET /api/integrations/google-sheets/callback` | The sealed state cookie, the same signed-in member, the same `state` (constant-time), issued within 10 minutes; `integrations.manage` again; the code exchange with the PKCE verifier |

The state, PKCE verifier, member, organisation, connection being replaced and time are sealed with AES-256-GCM (HKDF label `yuyu-google-sheets-oauth-state-v1` from `MFA_ENCRYPTION_KEY`) into the `yuyu-gsheets-oauth` cookie: HttpOnly, SameSite=Lax, path `/api/integrations/google-sheets`, 10 minutes, Secure on HTTPS. The callback clears it whatever the outcome. A grant without the Drive permission or without a refresh token is refused. The browser returns to the settings page with a fixed result code (`?google=connected`, `cancelled`, `expired`, …) whose text is fixed.

**The spreadsheet.** One per sync, titled "*Event title* registrations", with one tab, **Registrations** (sheet id 0). Row 1 is the header, bold and frozen. Hidden column A, **Yuyu row**, holds each row's key: the `IntegrationSyncRow` id (random, never a registration or user id), which is also the stored row id (`externalIdIsRowKey`). Every write reads column A and updates rows where their keys are now, so sorting or inserting rows by hand between passes does not make Yuyu overwrite the wrong guest. Values are written as `stringValue` cells: literal text, never a formula. **Resync** clears the Registrations tab only, never other tabs.

**Requests and quotas.** Only `oauth2.googleapis.com`, `sheets.googleapis.com` and `www.googleapis.com`, over HTTPS, without redirects, with the token in the `Authorization` header. Budgets: 40 requests a minute per connection and 200 per instance, 50 rows per write (`GOOGLE_SHEETS_QUOTA`). Google's 401 is `token_rejected`, a missing scope `auth`, 429 or a rate-limit reason `rate_limited`, a deleted spreadsheet or tab `target_missing`, and a refused create or a disabled API `transient`. The token is refreshed two minutes before it expires; `invalid_grant` is `auth`, while `invalid_client` (the instance's problem) is `transient` and never marks the organisation's connection. **Disconnect** revokes the refresh token at Google, which ends the grant for that account and the instance's client.

## Notion

The adapter (`lib/integrations/notion/*`) keeps one Notion database per synced event, with one page per registration, inside a parent page the organiser chooses.

**Connecting** happens on `/dashboard/:orgSlug/settings/integrations/notion`. The member first pastes the link of a Notion page (https on `notion.so`, `notion.com` or a `notion.site` subdomain, or a bare page id), parsed before anything is sent to Notion. Then one of:

- **Connect with Notion**, shown only when the instance has a Notion app and a usable `NEXT_PUBLIC_BASE_URL`. `startNotionOAuthAction` checks `integrations.manage`, a recent sign-in and the page, sets the `yuyu.notion-oauth.v1` cookie (HttpOnly, SameSite=Lax, Secure in production, path `/api/integrations/notion/callback`, 10 minutes, HMAC-signed with `AUTH_SECRET`) and sends the browser to Notion's authorize URL with 256 random bits of `state`. The callback clears the cookie whatever happens and connects only when the cookie is genuine and unexpired, the state matches, the signed-in member and their sign-in are the ones that started, and they still hold `integrations.manage`. It checks that the new token can open the chosen page (otherwise the grant is revoked and nothing is saved), then answers with a `303` into the dashboard (`no-store`, `no-referrer`).
- **Internal integration token**: the owner creates an internal integration in Notion with the Read, Update and Insert content capabilities, adds it to the page and pastes its secret. Yuyu checks the token and the page before saving, and the field is cleared after every attempt.

Notion is always offered, because internal tokens need nothing from the instance. **Super admin → Settings → Notion app** holds the public integration's client id and write-only client secret (encrypted with the instance's domain-separated settings key, `encryptInstanceConfigSecret`), and shows the redirect URI `NEXT_PUBLIC_BASE_URL` + `/api/integrations/notion/callback`. There is no environment fallback.

**What is written.** The database is created on the first pass, titled "*Event* registrations". The first chosen column is the title property; every other column is a plain text property named after its header. Values are plain text objects, so nothing is read as a mention, link or equation. Removed registrations' pages are archived (moved to Notion's trash). Only the text properties Yuyu created (their ids are kept in `targetState`) and the title are Yuyu's: properties the organiser adds in Notion are never removed or retyped. A deleted database stops the sync, and Resync creates a new one.

**Requests and quotas.** Every request goes to `https://api.notion.com` with `Notion-Version: 2022-06-28`, never follows a redirect and reads at most 2 MiB; ids are checked as 32 hex digits before they go into a path. Budgets: 150 requests a minute per connection and 1,200 for the instance, one row per request, up to 10 rows per call. 401 is `auth`; 403 and 404 `target_missing`; 429 `rate_limited`; 400, 409, 5xx and network failures `transient`. **Disconnect** revokes an OAuth grant; an internal token cannot be revoked through the API, so the screen asks the organiser to remove it in Notion.

## Configuration

No new environment variables. The framework uses `MFA_ENCRYPTION_KEY` (credential and Google state encryption), `AUTH_SECRET` (the Notion state cookie), `NEXT_PUBLIC_BASE_URL` or `AUTH_URL` (redirect URIs), and the instance Google OAuth client. Outbound HTTPS to the Google hosts above and `api.notion.com` must be allowed from the app. After `MFA_ENCRYPTION_KEY` changes, stored credentials no longer decrypt, so each connection turns `NEEDS_RECONNECT` when the worker next uses it and needs **Connect again**.

## Invariants

- **Only `integrations.manage` decides what leaves Yuyu**, with a fresh sign-in for anything that adds personal data to a copy.
- **Credentials are encrypted, bound to the organisation and never leave the server.**
- **No bearer links or ids in a copy.** The column catalogue is fixed; row keys are random sync-row ids.
- **Values are literal.** No formulas, mentions or markup.
- **Syncing never slows or fails a registration.** Marking is background work; the worker runs on its own timer with a time budget, shared quotas and per-organisation turns.
- **Removing in Yuyu removes outside.** Deleted registrations' rows are deleted or archived; anonymised ones are overwritten.

Not in this version: recurring series dates, event-group booking answers, pass details and per-day columns, reading changes back, syncing into an existing spreadsheet or database, and typed Notion properties.

## Testing

| File | Covers |
| --- | --- |
| `tests/unit/integrations-framework.test.ts` | Columns, credentials, adapters and their errors |
| `tests/unit/google-sheets-sync.test.ts`, `tests/unit/notion-integration.test.ts` | The adapters' requests, error mapping and OAuth state |
| `tests/integration/integrations.db.test.ts` | The whole framework through the fake adapter: marking, claims, leases, quotas, failures, disconnect |
| `tests/integration/google-sheets-sync.db.test.ts`, `tests/integration/notion-integration.db.test.ts` | Connecting (roles, other tenants, forged or stale state) and the real worker against PostgreSQL, with an in-memory Google (`tests/helpers/fakeGoogleSheets.ts`) or Notion API (`tests/helpers/fakeNotionApi.ts`) |
| `tests/e2e/integrations.spec.ts`, `tests/e2e/google-sheets-sync.spec.ts` | The settings page in the browser (adding a sync behind the acknowledgement, Resync, stop, disconnect), and connecting Google Sheets with Google's consent intercepted |

## Further reading

- [docs/INTEGRATIONS.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/INTEGRATIONS.md)
- [Background jobs](/architecture/background-jobs)
- [Webhooks](/api/webhooks)
- [Super admin](/features/super-admin)
