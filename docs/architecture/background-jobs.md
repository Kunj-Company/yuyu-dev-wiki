# Background jobs

Yuyu has no separate worker service. Every Node.js app process starts one-minute in-process timers: one sends queued email from the `OutboxMessage` table at the configured send rate, purges expired operational rows, moves page visit and registration form counters into PostgreSQL and records a heartbeat; another delivers organisation webhooks from `WebhookDelivery`; and another runs the [integration sync](/features/integrations) pass (Google Sheets and Notion). Later roadmap features add their own passes beside these. Request handlers only enqueue rows (inside their own transaction) and never wait for SMTP or a webhook receiver. Every claim is a guarded row update, and the per-minute email allowance is shared through Redis, so any number of replicas, plus an optional external scheduler calling `POST /api/internal/outbox`, can run passes at the same time without double-sending or exceeding the rate.

## Key files

| Path | Role |
| --- | --- |
| `instrumentation.ts` | Calls `startOutboxWorker()` once per Node.js process |
| `lib/outboxWorker.ts` | `startOutboxWorker`, `runOutboxScheduler`, `runWebhookPass`, `drainOutbox`; batch and time budget constants |
| `lib/outbox.ts` | `enqueue*` helpers, `deliverOutboxBatchWithCount`, due-message ordering, kind dispatch, retries, `ACCOUNT_OUTBOX_KINDS`, `BULK_OUTBOX_KINDS`, `OUTBOX_KINDS_ADDED_AFTER_1_0`, guest confirmation spreading |
| `lib/email/sendRate.ts` | The send rate (database, environment or default), the shared per-minute budget, `isSmtpErrorBeforeMessage` |
| `lib/email/transporter.ts` | `withPooledEmailTransport`: one SMTP login and connection per pass |
| `lib/deliveryTurn.ts` | `markOrganisationsServed`: fair turns between organisations for email, webhooks, integration syncs and push; `accountMailGoesFirst` and `markEmailClassServed`: which email class sent last |
| `lib/webhooks/delivery.ts` | `deliverWebhookBatch`, claim with `FOR UPDATE SKIP LOCKED`, turns, retry schedule, slow replies, auto-disable |
| `lib/webhooks/emit.ts` | `emitWebhookEvent`: queue rows after a commit, and mark registrations for integration syncs |
| `lib/wallet/updates.ts` | `runWalletUpdates`: live wallet pass updates ([Wallet passes](/features/wallet-passes)) |
| `lib/push/worker.ts` | `runPushDelivery`, `queueApprovalDigests`, `purgePushData` ([Push notifications](/features/push-notifications)) |
| `lib/integrations/worker.ts` | `runIntegrationSyncBatch`: claim due syncs, refresh tokens, write and delete outside rows ([Integrations](/features/integrations#the-sync-worker)) |
| `lib/mcp/oauth/cleanup.ts` | `purgeMcpOAuthData`, called from retention |
| `lib/retention.ts` | `purgeExpiredOperationalData` |
| `lib/uploadCleanup.ts` | `sweepOrphanUploads`, `releaseUploads`, `purgeOrganisationUploads` |
| `lib/pageAnalytics/flush.ts` | `flushPageAnalytics`: page visit counters from Redis into `EventPageDailyStat` and `EventTrafficSource`, and for event group pages into `EventGroupPageDailyStat` and `EventGroupTrafficSource` |
| `lib/formAnalytics/flush.ts` | `flushFormAnalytics`: registration form counters from Redis into `EventFormDailyStat` and `EventFormFieldDailyStat`; `flushGroupFormAnalytics`: event group form counters into `EventGroupFormDailyStat` and `EventGroupFormFieldDailyStat` |
| `lib/operationalHeartbeat.ts` | `OperationalHeartbeat` rows: `outbox-scheduler`, and `retention-policies` (`RETENTION_HEARTBEAT_KEY`) for the daily retention job |
| `lib/email/bounceMailbox.ts` | `pollBounceMailbox`: the optional bounce mailbox, read beside the email drain |
| `lib/core/accountDeletion.ts` | `processDueAccountDeletions`: accounts whose deletion grace period ended |
| `lib/retention/job.ts` | `runRetentionPolicies`: the daily retention policy job |
| `app/api/internal/outbox/route.ts` | Protected external trigger for the same pass |

## How it works

### The workers

```mermaid
sequenceDiagram
  participant T as Email timer or POST /api/internal/outbox
  participant S as runOutboxScheduler
  participant O as OutboxMessage
  participant R as Redis send budget
  participant DB as Retention and heartbeat
  participant WT as Webhook timer
  participant W as WebhookDelivery
  T->>S: tick (skipped if a pass is still running)
  S->>DB: recordOutboxSchedulerStarted
  S->>O: drainOutbox over one pooled SMTP connection
  S->>R: take one send from this minute's allowance per claimed message
  S->>DB: purgeExpiredOperationalData
  S->>R: flushPageAnalytics takes each pending event-day and group-day once
  S->>DB: add page visit counts (never fails the pass)
  S->>R: flushFormAnalytics takes each pending event-day once
  S->>DB: add registration form counts (never fails the pass)
  S->>R: flushGroupFormAnalytics takes each pending group-day once
  S->>DB: add event group form counts (never fails the pass)
  S->>DB: recordOutboxSchedulerSuccess or Failure
  WT->>W: runWebhookPass, up to 25, 5 at a time (never fails the email pass)
```

`startOutboxWorker()` keeps its state on `globalThis.__yuyuOutboxWorker`, so dev HMR and duplicate module copies never start a second set of timers. It runs both passes immediately and then every 60 seconds (`setInterval(...).unref()`):

- The **email timer** calls `runOutboxScheduler({ webhooks: false })` and skips a tick while the previous pass is still running.
- The **webhook timer** calls `runWebhookPass()`. Only one webhook pass runs per process: a second caller shares the running pass (`globalThis.__yuyuWebhookPass`). Slow receivers can take most of a minute, so webhooks never delay email or the next email pass.
- The **wallet timer** calls `runWalletUpdatePass()` and the **push timer** `runPushPass()`, each with the same one-pass-per-process guard (`__yuyuWalletPass`, `__yuyuPushPass`). Both do nothing until a super admin turns the feature on, and neither ever fails or delays the email pass.
- The **integration timer** calls `runIntegrationPass()`, which runs `runIntegrationSyncBatch()` once per process at a time (`globalThis.__yuyuIntegrationPass`) within a 40-second budget. Claims use `FOR UPDATE SKIP LOCKED` with a 5-minute lease and take turns between organisations (`DeliveryTurn`, queue `integration`); request budgets per provider and per connection are shared by all replicas in `IntegrationQuotaWindow`. A failed pass goes to `logOpsError` and never touches email or webhooks.

`POST /api/internal/outbox` runs `runOutboxScheduler()` with webhooks, wallet updates, push delivery and the integration pass in the same call, beside the email drain. Failures go to `logOpsError`. Heartbeat writes are wrapped in `.catch()`, so a heartbeat-table problem never stops delivery. Broadcast cores also call `startOutboxWorker()` after queueing, which is a no-op once started.

### Email outbox

**Enqueue.** Use the typed helpers in `lib/outbox.ts` (`enqueueRsvpStatusNotification`, `enqueueEventBroadcastRecipients`, `enqueueGroupBooking`, `enqueuePasswordReset`, `enqueueMfaLockoutNotice` and so on). Each takes a Prisma client or transaction client and writes one row with a `kind`, a JSON `payload` and, for organisation mail, `organisationId`. Call them inside the transaction that makes the change, so the email exists exactly when the change commits.

**Send rate.** The rate is emails per minute across every replica and scheduler: **Super admin → Settings → SMTP → Sending rate** (`InstanceSetting.emailSendRatePerMinute`, 1 to 600), else `EMAIL_SEND_RATE_PER_MINUTE`, else 20. `createSendBudget` counts sends per clock minute in Redis (`yuyu:outbox:sent:<minute>`). If Redis fails mid-pass, that pass falls back to a local allowance of at most 20 a minute, so an outage never stops password resets and never sends faster than the historical rate per process. Within a pass, sends are spaced evenly (`sendSpacingMs`, at most one second apart). The super-admin **Deliver now** action follows the same rate. The decision record is in `docs/DECISIONS.md` (2026-12-22).

**Drain.** `drainOutbox` runs inside `withPooledEmailTransport`, so each pass logs in to SMTP once and sends over one pooled connection. It claims batches of up to `min(rate, 100)` and stops when nothing more is due, the minute's allowance is spent, `OUTBOX_DRAIN_BUDGET_MS` (40 seconds) has passed, the SMTP login or connection failed, or a whole batch failed.

**Which message goes next.** `dueMessages` orders due `PENDING` rows like this:

1. **Account email and all other email alternate.** Account kinds, `ACCOUNT_OUTBOX_KINDS` (`password-reset`, `email-verification`, `collaborator-invite`, `email-change-verification`, `account-deletion-scheduled`, `guest-data-link`), are read oldest first, everything else in the order below, and `shareOutboxBatch` builds the batch by taking one from each class in turn while both have mail waiting. Account mail starts unless an account email was the last one sent (`accountMailGoesFirst`, which reads two `DeliveryTurn` rows under the queue `email-class`). If only one class is waiting it uses the whole batch. A burst of sign-up confirmations never delays someone signing in, and a burst of account email never holds back tickets.
2. **Everything else takes turns between owners** (`OutboxMessage.organisationId`). Organisations whose first owner (the earliest `OWNER` membership) is the same account share one turn; rows without an organisation form one group, and rows of organisations that no longer have an owner another. Inside an owner's group that owner's organisations alternate by place. Each message gets a tier: 1 for transactional kinds (tickets, bookings, team and submission emails), 2 for mail caused by a public form (guests' own sign-up confirmations, `registration-sign-in` notices, `feedback-certificate` links and `follower-confirm` links), 3 for `BULK_OUTBOX_KINDS` (`event-broadcast`, `attendance-check`, `results-published`, `event-invite`, `crew-shift-schedule`, `follower-new-event`). Each organisation's messages are numbered by tier, then age, giving a "place" 1, 2, 3 and so on, and each owner's group is numbered again by place, tier and the organisation served least recently, giving the "turn".
3. **Rows are ordered by turn, then tier, then the owner served least recently** (the latest `DeliveryTurn` time, queue `email`, of any organisation whose first owner the account is), then age. So every owner's first message goes before anyone's second, and within one turn a transactional message from a recently served owner still goes before a bulk message from one served less recently. Least-recently-served decides only between messages of the same turn and tier, which is how every owner and organisation is still reached within a few batches when there are more than one batch holds. The owner is looked up once per organisation with due mail, through existing `Membership` indexes; there is no schema change.

One owner's backlog, such as a flood of anonymous sign-ups to one public event or a large broadcast, therefore only delays that owner's own mail. An instance with one organisation per owner sends in the same order as it did with turns per organisation.

**Guest confirmation spreading.** Past 300 guests' own sign-ups (`RSVP.guestSelfSignUp`) on one event or occurrence in an hour, their confirmation emails get a later `availableAt`, spread at that hourly pace and never later than 30 minutes before the event starts, with one warning alert. Guests get their ticket only by email, so `guestTicketEmailDelayed` lets the form say the email may take a while. It answers the same for every address. Organiser adds, imports, pass and crew registrations never count.

**Inside a batch:**

1. Return stale claims (`PROCESSING` with `lockedAt` older than 15 minutes) to `PENDING`.
2. Requeue once any rows of `OUTBOX_KINDS_ADDED_AFTER_1_0` (now including `group-booking`, `mfa-lockout-notice`, `registration-sign-in` and `feedback-certificate`) or `OUTBOX_KINDS_ADDED_AFTER_1_1` (the 2027 roadmap kinds: the retention notice, `crew-shift-schedule` and `crew-shift-change`, the sponsor and speaker portal kinds, the account deletion, email change, guests' data and `member-access-notice` kinds, `proposal-received` and the decision kinds, `follower-confirm` and `follower-new-event`) that an older release marked `FAILED` with `PermanentOutboxError` during a rolling update.
3. Claim each row with `updateMany({ where: { id, status: PENDING }, data: { status: PROCESSING, lockedAt, attempts: +1 } })`. If the count is not 1, another worker has it, and no allowance is used. A claim already counts an attempt, so a message whose attempts are used up (`OUTBOX_MAX_ATTEMPTS`, 8) can only reach this point through a stale claim: the last attempt ended with a worker stopping while sending it. It is finished without sending and without using any allowance: deleted if it carries a private link, otherwise `FAILED` with `lastError` `Worker stopped while sending; no attempts left` and counted as failed on its broadcast. An error alert names the earlier failure, if there was one.
4. **Then** take one send from the minute's allowance. If it is spent, hand the message back unchanged (same `attempts`) and end the batch. Record the organisation's turn in `DeliveryTurn` (not for account kinds), and after a send record which class sent last (`markEmailClassServed`).
5. Dispatch on `kind`. Most kinds re-read current state and drop the message if it no longer applies: an RSVP whose status changed, a recipient who is no longer one of the registration's addresses (an organiser corrected it), a team whose management token was regenerated, or an attendance link that was rotated.
6. On success, capability-bearing kinds (`rsvp-confirmation`, `password-reset`, `email-verification`, `collaborator-invite`, `team-created`, `team-member-added`, `submission-link`, `attendance-check`, `group-booking`, `follower-confirm`, `speaker-portal-invite`, `rsvp-status` with a ticket token, and `proposal-received` or `proposal-accepted` when they carry a private proposal link) are **deleted**. Others become `SENT`.
7. On failure:
   - An SMTP failure that certainly happened **before the message** (login, never connected, greeting or hello refused, setup timeouts; `isSmtpErrorBeforeMessage`) returns the message to the queue without using a retry, raises one "Email delivery paused" alert, and ends the pass.
   - Any other failure uses a retry: after `2^attempts` minutes, capped at 60 minutes (8 minutes for `password-reset` and `email-verification`, whose links expire after an hour). A connection reset, timeout or 421 while the message was being sent also ends the pass. So a message that itself breaks the connection cannot stay first in line, and one the server may already have accepted is not resent without limit.
   - The failure is terminal after 8 attempts or on `PermanentOutboxError`. Terminal capability rows are deleted. `lastError` stores only a normalised error class. An ops alert is raised either way.

**Broadcast delivery counts.** Each organiser broadcast keeps `deliveredCount`, `failedCount` and `skippedCount` on `EventBroadcast` (migration `20270113000100_broadcast_delivery_counts`; null on broadcasts sent before it, which show "Delivery not tracked"). When the worker finishes an `event-broadcast` message, `finishMessage` (`lib/outbox.ts`) runs the claim-checked outbox update or delete and, in the same transaction, adds one to exactly one count, and only if that update or delete changed the row: delivered when it is marked sent, skipped when the recipient left the audience and the message is dropped, failed only on a terminal failure. So a retry, a second replica or a claim lost to stale-claim recovery never counts twice. The super-admin **Retry failed email** calls `requeueFailedOutboxMessages`, which requeues failed messages from the last 7 days and takes each requeued broadcast recipient back out of its broadcast's `failedCount` in the same statement, so the retry's outcome is counted once. While an older release still runs during a rolling update, messages it finishes are not counted. See [Email and broadcasts](/features/email-and-broadcasts).

Each send uses a stable `Message-ID` (`<yuyu-<id>@outbox.invalid>`), so a retry after a lost acknowledgement is recognisable as the same message. A repeated broadcast submission is caught earlier, at enqueue: `EventBroadcast.idempotencyKey` is unique per event and sender.

### Webhook delivery

`deliverWebhookBatch()` claims up to 25 `PENDING` rows whose `nextAttemptAt` is due, picking them with `FOR UPDATE SKIP LOCKED` in a `MATERIALIZED` CTE that the `UPDATE` joins (as an `IN (subquery)`, PostgreSQL could re-run the locking subquery per row and claim every due row in one pass), and finishes each under its `lockedAt` lease, 5 at a time. Like email, the claim **takes turns between organisations**: every organisation's oldest due row, then every one's second, with the organisation served least recently first (`DeliveryTurn`, queue `webhook`). One organisation's backlog or slow receiver cannot hold back another's deliveries.

- Requests time out after 10 seconds (`WEBHOOK_TIMEOUT_MS`).
- A 2xx answer slower than 5 seconds (`WEBHOOK_SLOW_SUCCESS_MS`, measured after the request was sent) is kept as delivered and not retried, but the log marks it "Slow reply" and it counts as a failure towards automatic disabling.
- Retries follow `WEBHOOK_RETRY_DELAYS_MS` (1 minute up to 12 hours) with ±20% jitter, up to `WEBHOOK_MAX_ATTEMPTS = 8`.
- An endpoint is switched off after `WEBHOOK_AUTO_DISABLE_AFTER = 20` consecutive failures or slow replies.
- Before sending, `pauseEndpointIfCreatorLostAccess` checks that the member who answers for the endpoint still holds `webhooks.manage` in its organisation. If not, the endpoint is paused (`creator_lost_access`, audited, owners told) and the delivery fails as `Endpoint paused` ([Webhooks](/api/webhooks#when-the-member-who-answers-for-an-endpoint-loses-access)).

Payloads, signing and SSRF rules are on [Webhooks](/api/webhooks).

### Wallet pass updates

`runWalletUpdates` (`lib/wallet/updates.ts`) runs only while **Keep wallet passes up to date** is on. Database triggers (`wallet_pass_mark_changed`) mark `WalletPass` rows due when something a pass shows changes; the worker claims due rows with `FOR UPDATE SKIP LOCKED` under a five-minute lease, rebuilds each pass, and delivers only a real change: an empty APNs push to each registered Apple device (at most 120 devices per run) and a PATCH of the Google class and object. A run stops taking passes after 40 seconds. Network errors, 429 and 5xx retry after 1 min, 5 min, 15 min, 1 h and 3 h, then give up with one warning. See [Wallet passes](/features/wallet-passes#live-updates).

### Push delivery

`runPushDelivery` (`lib/push/worker.ts`) claims due `PushMessage` rows with `FOR UPDATE SKIP LOCKED` under a five-minute lease, taking turns between organisations (`DeliveryTurn`, queue `push`), 100 per batch, ten sends at a time, at most 30 seconds per pass, and only for devices whose channel (web push, FCM, APNs) is on. Retries follow 30 s, 2 m, 10 m and 30 m (or `Retry-After`), up to five attempts; gone answers delete the device. Push is outside the email outbox and its send rate. The same pass queues the hourly **approval digest** (`queueApprovalDigests`), claimed by one replica through the `push-approval-digest` row of `OperationalHeartbeat`. See [Push notifications](/features/push-notifications#delivery).

### Retention

`purgeExpiredOperationalData(now)` deletes, in one transaction:

| Rows | Rule |
| --- | --- |
| `VerificationToken` | `expires < now` |
| `Session` | `expires < now` (the fixed end of a web sign-in) |
| `OrganisationInvite`, `EventCollaboratorInvite` | Unused and expired |
| `RsvpDeletionUndo` | `expiresAt < now` |
| `OutboxMessage` `SENT` | `sentAt` older than `OUTBOX_RETENTION_DAYS` (default 30, clamped 1–365) |
| `OutboxMessage` `FAILED` | `createdAt` older than the same window |
| `MobileRefreshTokenHistory` | Its session is revoked or past its refresh expiry, or the row was rotated away more than 60 days ago (the refresh-token lifetime) |
| `MobileSession` | Refresh expired, or revoked more than 30 days ago |
| `WebhookDelivery` | Older than 30 days and not `PROCESSING` |
| `OrganisationFollower` | Unconfirmed follow requests whose confirmation link has expired (`confirmedAt` null, `confirmExpiresAt < now`) |
| `WalletPass` (live wallet passes, with their tokens and device registrations) | 30 days after the event ends |
| `ApiIdempotencyKey` | `expiresAt < now` (24 hours after the first request with the key; [Machine API](/api/machine-api#idempotency)) |
| `McpUsageDay` | Older than 90 days (`mcpUsageCutoff`) |

After it, `purgeExpiredBounceRecords` (its own transaction; a failure is logged and never fails the pass) deletes the bounce records that no longer do anything ([Bounces and complaints](/features/email-bounces)):

| Rows | Rule |
| --- | --- |
| `EmailSoftBounce` | Older than seven days |
| `EmailSuppression` `SOFT_BOUNCE` | `expiresAt` passed. Hard-bounce, complaint and manual suppressions stay until a super-admin removes them |
| `EmailDeliveryDay` | Days older than 90 |
| `EmailSendRecord`, `EmailFeedbackReceipt` | Older than 30 days |

Then `purgePushData` deletes sent and failed `PushMessage` rows after 7 days, pending rows past their expiry, ticket-page push devices 7 days after their event, account devices left stale by a session change for 30 days, and app devices whose session was revoked or can no longer be refreshed. Its failure never fails the pass.

Then `purgeMcpOAuthData` ([MCP server](/api/mcp)) deletes MCP authorization codes a day after they expire, grants that can no longer be refreshed and revoked grants after 30 days, and assistant registrations never used within three hours of registering (`MCP_OAUTH_NEVER_USED_CLIENT_HOURS`) or unused for 90 days that hold no grant or code. Its failure is logged and never fails the pass.

After the transaction, `sweepOrphanUploads` deletes stored uploads that nothing references and that are more than a day old. It runs at most hourly per process, 200 keys at a time, and its failure never fails the pass. Replacing or clearing an image also releases the old file right after the save (`releaseUploads`), and deleting an organisation deletes its files (`purgeOrganisationUploads`). A file still referenced anywhere is kept. This is why the app's storage credentials need delete permission.

This operational clean-up never deletes business or audit data. Removing guests' personal details and old audit entries is the separate, opt-in [retention policy job](#retention-policies) below.

### Page visit flush

After retention, every pass calls `flushPageAnalytics()` (`lib/pageAnalytics/flush.ts`). It takes up to 200 event-days at a time from the counter store (Redis keys under `yuyu:pa:`, or an in-process map without Redis), up to 2,000 per pass, and upserts each into `EventPageDailyStat` and `EventTrafficSource` in one transaction, only while the event still exists. Taking an event-day removes it from the store, so replicas flushing at the same time add each count exactly once; a failed write puts that event-day back, and the pass takes no further batch. Past 50 sources for one event and day, new ones go to `other`. It never throws, so it never fails the email pass. Counters expire after 3 days, so a scheduler that stops for longer loses only the visits of that time. See [Analytics](/features/analytics).

Event group pages share the pass: their counters live under `yuyu:pa:g:` with their own queue `yuyu:pa:g:dirty`, and the flush writes a group-day into `EventGroupPageDailyStat` and `EventGroupTrafficSource` only while the group exists, with the same source cap. Event keys are unchanged, so an older release that only knows events never takes a group-day.

### Registration form flush

Right after the page visit flush, every pass calls `flushFormAnalytics()` (`lib/formAnalytics/flush.ts`). `POST /api/form-events` and tracked `POST /api/rsvp` requests only add signed counters under `yuyu:fa:` (per event-day, and per question key; an in-process map without Redis; no salt or hash). The flush takes up to 200 event-days at a time, up to 2,000 per pass, and upserts each into `EventFormDailyStat` and `EventFormFieldDailyStat` in one transaction while the event exists, never letting a stored count go below zero (a withdrawn "left without registering" can arrive on a day with nothing to take from). Past 250 question keys for one event and day, the rest go to `@other`. Taking an event-day removes it from the store, so each count is added exactly once; a failed write puts it back. It never throws, and its counters also expire after 3 days.

Event group forms come next (`flushGroupFormAnalytics()`, the same code with the group scope). `POST /api/form-events` with a group id and tracked group bookings add to their own counters under `yuyu:fga:` (queue `yuyu:fga:dirty`), and the flush writes each group-day into `EventGroupFormDailyStat` and `EventGroupFormFieldDailyStat` only while the group exists, with the same floor at zero, 250-key cap and limits per pass. The table names in its SQL come from a fixed map, never from input. Event form keys are unchanged, so an older release that only knows events never takes a group-day. See [Analytics](/features/analytics#event-group-forms).

### Bounce mailbox poll

When the super-admin has turned on the bounce mailbox, every pass starts `pollBounceMailbox()` (`lib/email/bounceMailbox.ts`) at the same time as the email drain and waits for it at most 45 seconds from the pass's start (`BOUNCE_MAILBOX_WAIT_MS`); a longer poll finishes on its own. One replica polls at a time, about once a minute, under a two-minute lease on the one-row `EmailBounceMailboxState`. A poll reads at most 50 new messages for at most 25 seconds and never throws. See [Bounces and complaints](/features/email-bounces#the-bounce-mailbox).

### Account deletions

After the counter flushes, every pass calls `processDueAccountDeletions()` (`lib/core/accountDeletion.ts`): up to 5 accounts whose seven-day grace period has ended, each deleted in its own long transaction (`deleteAccountNow`). An account that fails or has to wait is retried only after 30 minutes, behind accounts not yet tried. A failure raises an operational alert and never fails the pass. See [Account deletion](/features/account-deletion#the-scheduled-deletion).

### Retention policies

Last, every pass calls `runRetentionPolicies()` (`lib/retention/job.ts`). It does real work once a day: it claims the `retention-policies` heartbeat row only when the last complete run is more than a day old and no claim is younger than 10 minutes, so one replica works at a time and a finished day costs one read. A pass then sends owners' notices and removes due personal details in batches of 200 rows for at most 15 seconds, recording where it stopped in `OperationalHeartbeat.resumeAfter` so the next pass carries on. With an audit log retention set, it also deletes old `AuditEvent` rows in batches of 5,000. It never fails the pass. Super admin → Operations shows the last run. See [Retention policies](/features/retention-policies#the-daily-job).

The scheduler's result also carries `bounceMailbox` (while the mailbox is on), `accountDeletions` and `retention`.

### Database-side writer: registration status history

One writer runs inside PostgreSQL rather than on a timer. The `rsvp_status_history` trigger on `RSVP` (migration `20270113000000_rsvp_status_changes`) records every creation, status change and deletion of a registration in `RsvpStatusChange`, in the same transaction as the write, with the reason the mutation core set through `setRsvpChangeReason` (`lib/rsvpStatusHistory.ts`). It never fails or blocks a registration write, and two cleanup triggers delete an event's or occurrence's history with it. See [Data model](/architecture/data-model) and [Analytics](/features/analytics).

### External trigger

`POST /api/internal/outbox` with `Authorization: Bearer $CRON_SECRET` runs `runOutboxScheduler()` and returns `{ ok, sent, failed, webhooks, purged, pageVisits, formFunnel, groupFormFunnel }` with `private, no-store` (`pageVisits` is `{ eventDays, views, failed }`, counting group-days with event-days; `formFunnel` is `{ eventDays, failed }`, and `groupFormFunnel` has the same shape, its `eventDays` counting group-days). A wrong or missing bearer gets a plain 404. `docs/production-operations.md` recommends calling it every minute as a recovery path, with an HTTP timeout of at least 60 seconds. The super-admin Operations page reads the heartbeat.

## Invariants

- **Never send email or call webhooks from a request path.** Enqueue an outbox row in the transaction, or call `emitWebhookEvent` after commit.
- **Every state change on a claimed row is guarded by `status: PROCESSING` and the same `lockedAt`.** That is what makes overlapping passes safe. `OutboxMessage_state_shape` enforces the column shape.
- **The send allowance is taken only after a claim succeeds**, and a message handed back for lack of allowance keeps its `attempts`.
- **Set `organisationId` on organisation mail** so it takes its turn. Account kinds have no organisation and alternate with all other mail.
- **Capability payloads (tokens, links) are deleted after delivery, expiry or terminal failure.** Add new capability kinds to `containsCapability`.
- **A broadcast count changes only in the transaction that finishes its message**, and only when the claim-checked change hit the row. `event-broadcast` stays out of `OUTBOX_KINDS_ADDED_AFTER_1_0`, because that requeue does not reverse a count.
- **Organiser-to-audience kinds belong in `BULK_OUTBOX_KINDS`. Kinds that let someone into an account belong in `ACCOUNT_OUTBOX_KINDS`.**
- **New kinds go in `OUTBOX_KINDS_ADDED_AFTER_1_1`** (the successor of `OUTBOX_KINDS_ADDED_AFTER_1_0`; the crew shift and sponsor portal kinds are there). The previous release fails unknown kinds permanently while both releases run, and this list lets the new release requeue them once.
- **Hackathon emails and attendance confirmation are never sent automatically.** The scheduler knows nothing about attendance checks, and an integration test asserts that running it creates none.
- **A webhook, wallet or push failure never fails the email pass**, those passes never delay email, and heartbeat failures never stop delivery. The page visit and registration form flushes never fail the pass either.
- **Change the send rate through the setting**, not by editing the drain loop. Gmail and Google Workspace refuse logins when mail is sent too fast with one login per message (`docs/DECISIONS.md`, 2026-11-03); the pooled connection is what makes higher rates possible.

## Making changes

- **New email kind:** follow [Add an email](/guides/add-an-email). In short: add a payload type and `enqueue…` helper in `lib/outbox.ts` that sets `organisationId` when there is one, a payload guard (`as…Payload`), a branch in the dispatch that re-validates current state, the account, bulk, capability and version-compat lists as needed, and tests in `tests/unit/outbox.test.ts`.
- **New retention rule:** add a `deleteMany` to the transaction in `lib/retention.ts`, return its count, and extend `tests/unit/retention.test.ts`.
- **New image column:** add it to `IMAGE_COLUMNS` in `lib/uploadCleanup.ts`, or the sweep will delete files it still uses, and call `releaseUploads` after saving a replacement.
- **New webhook event:** see [Add a webhook event](/guides/add-a-webhook-event).

## Testing

| What | File |
| --- | --- |
| Outbox dispatch, retries, ordering | `tests/unit/outbox.test.ts`, `tests/unit/team-outbox.test.ts`, `tests/unit/judging-outbox.test.ts` |
| Worker, drain loop and send rate | `tests/unit/outbox-worker.test.ts`, `tests/unit/email-send-rate.test.ts`, `tests/integration/outbox-send-rate.db.test.ts` |
| Fair turns | `tests/integration/outbox-fairness.db.test.ts`, `tests/integration/webhook-fairness.db.test.ts` |
| Retention and uploads | `tests/unit/retention.test.ts`, `tests/unit/upload-cleanup.test.ts`, `tests/integration/upload-cleanup.db.test.ts` |
| Internal and health routes | `tests/unit/operations-routes.test.ts` |
| Webhook queue | `tests/unit/webhooks.test.ts`, `tests/integration/webhooks.db.test.ts` |
| Broadcast idempotency | `tests/integration/broadcast-idempotency.db.test.ts` |
| Broadcast delivery counts | `tests/unit/outbox-broadcast-delivery-counts.test.ts`, `tests/integration/broadcast-delivery-counts.db.test.ts` |
| Page visit and form flushes | `tests/unit/page-analytics.test.ts`, `tests/unit/form-analytics.test.ts`, `tests/integration/page-analytics.db.test.ts`, `tests/integration/group-page-analytics.db.test.ts`, `tests/integration/form-analytics.db.test.ts`, and the Redis store suites `page-analytics-redis.db.test.ts` and `form-analytics-redis.db.test.ts` |
| Status history trigger | `tests/integration/rsvp-status-history.db.test.ts` |
| Wallet updates and push delivery | `tests/integration/wallet-pass-updates.db.test.ts`, `tests/integration/push-notifications.db.test.ts`, `tests/unit/push-notifications.test.ts` |
| No automatic attendance sends | `tests/integration/attendance-check.db.test.ts` |

```bash
npx vitest run tests/unit/outbox.test.ts tests/unit/outbox-worker.test.ts tests/unit/email-send-rate.test.ts tests/unit/retention.test.ts
npm run test:integration
```

## Further reading

- [ARCHITECTURE.md, "Background and scheduled work"](https://github.com/twilighty-abhi/yuyu/blob/main/docs/ARCHITECTURE.md), [DECISIONS.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/DECISIONS.md), [production-operations.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/production-operations.md), [WEBHOOKS.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/WEBHOOKS.md)
- [Email and broadcasts](/features/email-and-broadcasts), [Webhooks](/api/webhooks), [Deployment](/reference/deployment), [Troubleshooting](/reference/troubleshooting)
