# Bounces and complaints

Mail to an address that does not exist keeps bouncing, and every bounce and spam complaint harms the instance's sender reputation. Yuyu records bounces and complaints from up to four sources, stops sending **non-essential** mail to those addresses, marks bouncing guests for organisers, and gives the super-admin daily rates, an alert and a way to look one address up. Essential mail (sign-in, resets, tickets, registration status, an organiser's essential notice) is still attempted. Every source records through the same functions in `lib/core/emailSuppressions.ts`, keyed by the HMAC [email key](/features/email-preferences#data), never the address. This page covers roadmap item 1.3.

## Key files

| Path | Role |
| --- | --- |
| `lib/email/bounceClassification.ts` | `classifySmtpRejection`, `classifyEnhancedStatus`, `classifyEnhancedStatusCode`: RFC 3463 codes to hard, soft or neither |
| `lib/core/emailSuppressions.ts` | `recordHardBounce`, `recordSoftBounce`, `recordComplaint`, `addManualSuppression`, `removeSuppression` |
| `lib/email/suppressions.ts` | `isSuppressed`, `activeSuppressionWhere`, `bouncingAddresses` (the organiser marker), `lookupAddress` (super-admin) |
| `lib/email/deliveryStats.ts`, `lib/email/deliveryRates.ts` | Daily counts, thresholds (`DEFAULT_BOUNCE_ALERT_BASIS_POINTS`, `DEFAULT_COMPLAINT_ALERT_BASIS_POINTS`, `EMAIL_RATE_ALERT_MIN_SENT`), `checkEmailRateAlerts` |
| `lib/email/bounceInsights.ts` | `loadBounceInsights` for the super-admin Email page |
| `lib/email/verp.ts` | VERP envelope senders: `verpAddress`, `outboxIdFromVerpAddress` |
| `lib/email/bounceMailbox.ts` | `pollBounceMailbox`: IMAP polling with `imapflow` |
| `lib/email/bounceReports.ts` | `parseBounceReport`, `reportOutcome`, `bounceVerdictFor`: DSN and ARF parsing with `postal-mime` |
| `lib/core/bounceMailboxReports.ts` | `recordSentForBounceMailbox` (send records), `recordMailboxReport` |
| `lib/email/bounceMailboxSettings.ts`, `lib/core/bounceMailboxSettings.ts` | Bounce mailbox configuration and its save |
| `lib/email/messageReference.ts` | The signed `X-Yuyu-Ref` header and the per-provider copies |
| `lib/email/providerEvents/` | One parser and request check per provider (`ses.ts`, `postmark.ts`, `sendgrid.ts`, `mailgun.ts`, `brevo.ts`) |
| `lib/core/emailProviderEvents.ts` | `recordReportedFeedback`, `recordDeliveryFeedback`, `claimFeedbackReceipt`, `claimProviderToken` |
| `lib/email/providerWebhookSettings.ts`, `lib/core/emailProviderWebhooks.ts` | Which providers are on; save and remove |
| `app/api/email-events/[provider]/route.ts` | Provider webhook endpoint |
| `app/super-admin/email/page.tsx`, `app/actions/email-suppressions.ts`, `app/actions/email-bounce-mailbox.ts`, `app/actions/email-provider-webhooks.ts` | Super-admin Email page and its actions |

## How it works

### Sources

| Source (`EmailSuppressionSource`) | What it records | Setup |
| --- | --- | --- |
| `SMTP`: the mail server refuses the recipient while Yuyu sends | Hard and soft bounces | None: always on |
| `BOUNCE_MAILBOX`: delivery status notifications (RFC 3464) and complaint reports (ARF, RFC 5965) in a VERP mailbox | Hard and soft bounces, complaints | Super admin → Email → Bounce mailbox |
| `PROVIDER_WEBHOOK`: signed event webhooks from Amazon SES, Postmark, SendGrid, Mailgun and Brevo | Hard and soft bounces, complaints | Super admin → Email → Provider webhooks |
| `SUPER_ADMIN`: added by hand | Manual suppressions | Super admin → Email |

Which sources production uses is the operator's choice; each is optional.

### Classifying an SMTP refusal

`classifySmtpRejection` looks only at a refusal of `RCPT TO` or of the message itself (`DATA`). Yuyu sends one recipient per message, so such a refusal is that recipient's. Refusals of the sender, the login or the connection are not bounces. The decision rests on the RFC 3463 enhanced status code at the start of the reply, whose class must match the basic reply code; the reply's wording is never read, and a reply without an enhanced code is not classified (a bare `550` is used for policy refusals too).

| Verdict | Codes |
| --- | --- |
| Hard bounce | `5.1.1`, `5.1.2`, `5.1.3`, `5.1.6`, `5.1.10`, `5.2.1` |
| Soft bounce | `4.2.2` or `5.2.2` (mailbox full), `4.2.1` |
| Neither | Everything else, including `5.7.x` policy and spam refusals and greylisting: an ordinary failure, retried with backoff |

**Hard bounce in the worker.** The message is finished at once instead of being retried: `FAILED` with `lastError` `Hard bounce (5.1.1)` (the code only, never the reply text), or deleted if it carries a private link. In the same transaction the address gets a `HARD_BOUNCE` suppression, a broadcast recipient counts in `EventBroadcast.bouncedCount` (not `failedCount`), and the day's hard-bounce count goes up, only if this worker still held the claim. The super-admin **Retry failed email** leaves hard bounces failed.

**Soft bounce.** Recorded once per message (`EmailSoftBounce`, unique on the outbox message id, so retries count once), then the message is retried as usual. Recording is best effort.

### Rules

- **Hard bounce**: no more non-essential mail to that address on the instance (`HARD_BOUNCE`, no organisation, no expiry).
- **Three soft bounces in seven days** (`SOFT_BOUNCE_LIMIT`, `SOFT_BOUNCE_WINDOW_MS`): no non-essential mail for seven days (`SOFT_BOUNCE` with `expiresAt`). A further soft bounce only pushes the end back. The count is serialised per address with a transaction-scoped advisory lock, so concurrent bounces cannot all miss the third.
- **Complaint**: no more non-essential mail **from that organisation** to that address (`COMPLAINT` with `organisationId`), counted in the organisation's complaint rate. It goes with the organisation.
- **Manual**: instance-wide, no expiry.

"Non-essential" is the email category: `event_messages` and `org_announcements` (see [Email preferences](/features/email-preferences#categories)).

### Enforcement

In `deliveryPreference` (`lib/email/preferences.ts`), before the opt-out check, an opt-out-able kind to a suppressed address is dropped (`{ optedOut: true, suppressed: true }`): a broadcast recipient counts as skipped, other event messages are dropped without a failure. `isSuppressed` applies `HARD_BOUNCE` and `MANUAL` always, `SOFT_BOUNCE` until `expiresAt`, and `COMPLAINT` only for the message's organisation. Essential kinds never ask.

### The bounce mailbox

Most relays (Gmail SMTP included) accept every message and report a dead mailbox later by email to the envelope sender. The optional bounce mailbox reads those reports.

**VERP senders.** While the mailbox is on, every outbox message is sent with the envelope sender (`MAIL FROM`, which becomes `Return-Path`) `<local>+<outboxId>.<mac>@<domain>`, built from the super-admin's bounce address (a Nodemailer plugin in `lib/email/transporter.ts` sets it for messages whose Message-ID is the outbox's own). The From header and recipient do not change. The mac is HMAC-SHA256 of the outbox id under the `yuyu-bounce-verp-v1` HKDF subkey of `MFA_ENCRYPTION_KEY`, 64 bits in lower-case base32: outbox ids are guessable, and the mac stops anyone mailing the bounce address a forged report about someone else. Everything is lower case and the local part stays within 64 characters (a base of at most 24). The bounce address needs plus-addressing (or a catch-all); its domain should align with the From domain for DMARC.

**A refused VERP sender never stops email.** When the server refuses the VERP sender of an outbox message, the transport (`addVerpSenderFallback`) resends it at once with the plain sender, the process uses the plain sender for an hour and one warning alert goes out. The super-admin **Send test email** uses a VERP sender too while the mailbox is on, so a refusal shows up there first.

**Send records.** A report can arrive days after its outbox row is gone, so after each accepted message the worker writes an `EmailSendRecord`: the outbox id, the recipient's email key, the organisation and the broadcast. Records are deleted 30 days after sending (`SEND_RECORD_KEEP_DAYS`); later reports are ignored.

**Polling.** The scheduler starts `pollBounceMailbox` beside every email drain and waits for it at most 45 seconds (`BOUNCE_MAILBOX_WAIT_MS`), so a slow IMAP server never delays email:

- One replica at a time, about once a minute: a two-minute lease on the one-row `EmailBounceMailboxState`, claimed only when the last poll is at least 55 seconds old. **Check now** skips that wait, not the lease.
- Verified TLS 1.2+ in production (implicit TLS or required STARTTLS, with the transport relaxations of `scripts/transport-relaxations.mjs`). It opens the folder (`INBOX` unless set) and reads messages above the last UID, oldest first, at most 50 messages and 25 seconds per poll, each only up to its first 256 KiB, with `BODY.PEEK` so nothing is marked read.
- The first poll, a change of host, port, user or folder, or a new UIDVALIDITY starts at the newest message: VERP tags only exist on mail sent while the mailbox is on, and the mailbox may also be someone's inbox.
- With **Delete reports once recorded** (the default) a recorded report is deleted from the mailbox; nothing else is changed.
- A failure is kept as a category (`auth`, `tls`, `connection`, `mailbox`, `password_unreadable`, `other`), never the server's reply. The first failure after a working poll raises one warning alert.

**Reading a report** (`lib/email/bounceReports.ts`, pure, never throws; `postal-mime` under tight limits). A DSN counts only groups with `Action: failed`, classified by the same code table; `delayed` is ignored. An ARF report counts only with `Feedback-Type: abuse`. The VERP address may be found in several headers or in the returned message; the first one whose mac verifies names the outbox id. The reader looks at no more than 8 envelope headers per message and the first 1,024 characters of each, and stops once it holds 40 addresses.

**Recording** (`recordMailboxReport`). A bounce counts only from failed groups about the record's own recipient (the group's `Final-Recipient` must have the record's email key), so a failure further down an alias or forwarding chain never silences the address Yuyu sent to. A hard bounce claims `hardBouncedAt` and, in one transaction, adds the suppression and the day's count and moves one broadcast recipient from delivered to bounced. A complaint claims `complainedAt` and adds the organisation's suppression and count. Both also claim the message's `EmailFeedbackReceipt`, shared with provider webhooks, so the same event reported twice counts once. Nothing from a report is stored, logged, audited or shown.

### Provider webhooks

`POST /api/email-events/:provider` (`ses`, `postmark`, `sendgrid`, `mailgun`, `brevo`), for instances that send through a provider's relay. A provider that is unknown or not turned on answers a plain `404` before anything else; any failed check is one generic `401` and records nothing. Bodies are capped at 2 MiB and 1,000 reports. The proxy's global per-address limit applies, and the route is registered in the same-origin guard inventory as provider-signed.

| Provider | Saved value | Check |
| --- | --- | --- |
| Amazon SES (through SNS) | SNS topic ARN (public) | The topic must match. The signing certificate is fetched only from the topic region's SNS host, over verified TLS with tight size and time limits, and cached only once it has verified a signature. SNS signature versions 1 and 2; `Timestamp` within a day. A verified subscription confirmation is confirmed through its `SubscribeURL` on the same host and topic |
| Postmark | A password the super-admin chose (secret) | HTTP Basic password in the webhook URL, constant-time compare (Postmark does not sign webhooks) |
| SendGrid | The signed event webhook's verification key (ECDSA P-256, public) | ECDSA SHA-256 over timestamp and raw body; timestamp within a day, at most 10 minutes ahead |
| Mailgun | HTTP webhook signing key (secret) | HMAC-SHA256 of timestamp and token, timestamp within a day. Because the HMAC does not cover the event data, each token is claimed once with a keyed digest of its event (`claimProviderToken`, a `VerificationToken` row): a retry of the same event passes, any other event with that token is refused |
| Brevo | A token the super-admin chose (secret) | `Authorization: Bearer <token>`, or HTTP Basic with the token as password, constant-time compare |

Secrets are 24 to 256 URL-safe characters (Mailgun's key 16 to 256), encrypted like the SMTP password (`lib/instanceConfigSecrets.ts`) and never returned to the browser, logged or audited.

**What a report means.** Parsers keep hard bounces, soft bounces and complaints and ignore everything else (deliveries, opens, clicks). When the provider gives an enhanced status code, the send-time table decides, so a `5.7.x` block is never a hard bounce; otherwise the provider's own verdict does. Bounce texts are never read or kept.

**The message reference.** Every outbox message carries `X-Yuyu-Ref: <outboxMessageId>.<organisationId>.<broadcastId>.<mac>` (empty parts for none), added in the transport's compile step for that one message. The mac is HMAC-SHA256 under the `yuyu-email-message-reference-v1` subkey over the three ids and the recipient's email key, 22 base64url characters, so a copied reference reported for another address is treated as missing. For each provider turned on, the outbox also puts the reference where that provider echoes it back (SES message tags, Postmark metadata, SendGrid unique arguments, Mailgun variables, Brevo custom header). The header holds no address.

**Recording** (`lib/core/emailProviderEvents.ts`). A hard bounce with a verified reference claims the message's `EmailFeedbackReceipt` and, only if that receipt is new, adds the day's counts and moves one broadcast recipient to bounced; without a reference it records the suppression only. A soft bounce needs a reference (to count once per message). A complaint needs a reference naming an organisation. A database error answers `500` so the provider retries; every step is idempotent, and concurrent copies of one report serialise on the receipt's primary key.

### Rates and alerts

Bounce rate is hard bounces / sent, complaint rate is complaints / sent, per UTC day for the instance and each organisation (`EmailDeliveryDay`). Soft bounces are shown but not part of the rate. At the end of every outbox batch the worker adds its sent count and checks today's rows. A scope that has sent at least **100** messages today and passes a threshold raises one operational alert (`level: error`, source `email`) with counts and rates only. The check is exact integer arithmetic, and claiming `bounceAlertedAt` or `complaintAlertedAt` with a conditional update makes it fire once per scope and day across replicas. Defaults are **5%** for bounces and **0.3%** for complaints (`InstanceSetting.bounceAlertBasisPoints`, `complaintAlertBasisPoints`, 1 = 0.01%); the 100-message minimum is fixed.

### Super-admin Email page

`/super-admin/email`; every action calls `requireSuperAdminMfa` and the `action` bucket.

- **Bounces and complaints**: sent today and in seven days, today's and the seven-day rates, the 25 busiest organisations with their rates, suppressions in force by reason. Counts only.
- **Look up an address**: the address travels only in the action body, never a URL. It shows that address's suppressions and recent soft bounces, with **Remove** and **Suppress this address**. Removing a bounce suppression also forgets the soft bounces. Addresses are never listed.
- **Operational alert**: the two thresholds.
- **Bounce mailbox**: status of the last poll (or the failure category in words), the settings form (the IMAP password is write-only and must be re-entered when the host, port, TLS setting or username changes), **Save bounce mailbox**, **Send test email** and **Check now**.
- **Provider webhooks**: one row per provider with its webhook URL (from `NEXT_PUBLIC_BASE_URL`), on or off, a setup note and the value it is checked with. Secret fields are always empty and only say a secret is saved. **Turn off** deletes the row. A secret this server cannot decrypt is marked, and that webhook answers `404` until saved again.
- The **Failed** tile says how many failures were hard bounces.

### Organisers

Guests · People marks a guest **Email bouncing** when their address has an active hard- or soft-bounce suppression (`bouncingAddresses`, batched per page; a failure only hides the marker). Organisers never see the reason, a status code, a server reply, complaints or manual suppressions. Fixing a typo with **Edit** clears the marker, because the corrected address has no suppression. The Emails tab shows "N bounced" in a sent broadcast's delivery line, and the Analytics card adds them up.

### Data

| Model | Migration | Holds |
| --- | --- | --- |
| `EmailSuppression` | `20270204150100_email_bounces` | `emailKey`, `reason` (`HARD_BOUNCE`, `SOFT_BOUNCE`, `COMPLAINT`, `MANUAL`), `source`, `organisationId` (complaints only), `expiresAt` (soft bounces only). CHECKs enforce both "only" rules; partial unique indexes `EmailSuppression_instance_key` and `EmailSuppression_organisation_key` back an `INSERT … ON CONFLICT` for every write |
| `EmailSoftBounce` | same | One soft bounce of one message (`outboxMessageId` unique); no foreign key, kept seven days |
| `EmailDeliveryDay` | same | Daily `sent`, `hardBounces`, `softBounces`, `complaints` and the alert claims; the null-organisation row is the instance |
| `EventBroadcast.bouncedCount`, `InstanceSetting.*AlertBasisPoints` | same | Bounced recipients (never negative); alert thresholds |
| `EmailProviderWebhook` | `20270207200000_email_provider_events` | One row per provider turned on (enum `EmailEventProvider`); `publicValue` or `secretEncrypted`, a CHECK keeps exactly the right one |
| `EmailFeedbackReceipt` | same | One row per outbox message and reason (`HARD_BOUNCE` or `COMPLAINT`); no address or key; 30 days |
| `InstanceSetting.bounce*` | `20270208050000_email_bounce_mailbox` | Mailbox on or off, address, IMAP host, port, TLS, user, encrypted password (write-only), folder, delete setting; a CHECK allows it on only when complete |
| `EmailSendRecord` | same | One message sent while the mailbox was on; `hardBouncedAt` and `complainedAt` make each count once; 30 days |
| `EmailBounceMailboxState` | same | One row (`id` = `global`): the IMAP position, lease and last result as a category |

`purgeExpiredBounceRecords` (`lib/retention.ts`, every scheduler pass, never failing it) deletes soft bounces older than seven days, ended soft-bounce suppressions, daily counts older than 90 days, send records and receipts older than 30 days. Hard-bounce, complaint and manual suppressions stay until a super-admin removes them. Suppressions appear in the personal data export (`emailSuppressions`) and survive account deletion, because they are about the mailbox; see [Personal data registry](/features/personal-data).

### Audit

`EMAIL_SUPPRESSION_LOOKED_UP` (rows found), `EMAIL_SUPPRESSION_ADDED`, `EMAIL_SUPPRESSION_REMOVED` (suppression id and reason), `EMAIL_ALERT_THRESHOLDS_UPDATED`, `BOUNCE_MAILBOX_SETTINGS_UPDATED` (what changed, never the password or address), `BOUNCE_MAILBOX_CHECKED` (outcome, counts, error category), `EMAIL_PROVIDER_WEBHOOK_SAVED` and `EMAIL_PROVIDER_WEBHOOK_REMOVED` (the provider only). Never an address, key or secret.

## Invariants

- **Essential mail is never suppressed.** Only `event_messages` and `org_announcements` are dropped.
- **Classify by the enhanced status code only.** Never read reply or diagnostic text; never store it.
- **Every count moves once.** Counts change only in the transaction that wins a claim (the outbox claim, `hardBouncedAt`/`complainedAt`, or the `EmailFeedbackReceipt` primary key), so retries, replays and a report arriving from two sources never double-count.
- **A report only counts for the address Yuyu sent to**, proven by a mac over the outbox id (VERP) or over the ids and email key (`X-Yuyu-Ref`).
- **A bounce mechanism never stops email.** A refused VERP sender falls back to the plain sender; a slow IMAP server is never waited on past 45 seconds; recording soft bounces is best effort.
- **Organisers see "Email bouncing" and nothing more.**

## Testing

| File | Covers |
| --- | --- |
| `tests/unit/email-bounce-classification.test.ts`, `outbox-email-bounces.test.ts` | The code table, the worker's hard and soft paths |
| `tests/unit/email-verp.test.ts`, `email-bounce-reports.test.ts`, `bounce-mailbox-poll.test.ts`, `bounce-mailbox-actions.test.ts` | VERP addresses, DSN and ARF parsing, polling, settings |
| `tests/unit/email-provider-events.test.ts`, `email-provider-events-route.test.ts`, `email-provider-webhook-actions.test.ts` | Each provider's check and parser, the route, the settings |
| `tests/unit/email-suppression-actions.test.ts` | The super-admin lookup and changes |
| `tests/integration/email-bounces.db.test.ts`, `email-bounce-mailbox.db.test.ts`, `email-provider-events.db.test.ts` | Rules, counts once, alert once per day, cross-source receipts |
| `tests/e2e/email-bounces.spec.ts` | The Email page and the organiser marker |

## Further reading

- [docs/EMAIL_BOUNCES.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/EMAIL_BOUNCES.md)
- [Email preferences](/features/email-preferences), [Email and broadcasts](/features/email-and-broadcasts), [Super admin](/features/super-admin), [Background jobs](/architecture/background-jobs)
