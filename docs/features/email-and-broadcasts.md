# Email and broadcasts

Every email Yuyu sends goes through the transactional outbox. A business change inserts an `OutboxMessage` row (usually in the same database transaction), and the background worker renders and sends it later, so no request ever waits on SMTP. On top of that sit two families of email: **transactional kinds** (verification, RSVP confirmations, invites, team, event-group and hackathon notices) that the system queues, and **broadcasts** that organisers write in the event dashboard's Emails tab, with starter templates, placeholders, five visual designs and autosaved drafts. This page covers rendering, the kinds, fair delivery between organisations, the sending rate and the broadcast pipeline. The worker loop, scheduler and retention are covered in [Background jobs](/architecture/background-jobs). Organisation-designed layouts and content are on [Organisation email templates](/features/email-templates), email categories, unsubscribe links and opt-outs on [Unsubscribe and email preferences](/features/email-preferences), and bounce and complaint suppressions on [Bounces and complaints](/features/email-bounces).

## Key files

| Path | Role |
| --- | --- |
| `lib/outbox.ts` | `enqueue*` helpers, payload parsers, `deliverOutboxBatchWithCount`, claim order (`dueMessages`), retry policy, broadcast delivery counts (`finishMessage`, `requeueFailedOutboxMessages`), `ACCOUNT_OUTBOX_KINDS`, `BULK_OUTBOX_KINDS`, `OUTBOX_KINDS_ADDED_AFTER_1_0`, guest confirmation pacing |
| `lib/outboxWorker.ts` | `drainOutbox` (rate-limited pass over one pooled SMTP connection), `runOutboxScheduler`, the separate webhook timer |
| `lib/email/sendRate.ts` | Sending rate (`resolveEmailSendRate`, 1 to 600 a minute), the shared per-minute budget, SMTP error classification (`isSmtpErrorBeforeMessage`) |
| `lib/deliveryTurn.ts` | `DeliveryTurn` bookkeeping: which organisation was served least recently, and which email class (account or other) sent last |
| `lib/email/index.ts` | Senders and builders for each kind (`sendRSVPConfirmation`, `sendApprovalNotification`, `sendGroupBookingEmail`, `buildBroadcastEmail`, `sendEventBroadcast`, `sendFeedbackCertificateEmail`…) |
| `lib/email/emailVerification.ts`, `lib/email/passwordReset.ts`, `lib/email/registrationSignIn.ts`, `lib/email/securityNotice.ts` | Account emails, the "sign in to register" notice and the second-factor lockout notice |
| `lib/email/personName.ts` | `emailSafePersonName`: prints a name only when it reads like one |
| `lib/email/transporter.ts` | `getEmailTransport`, `withPooledEmailTransport`: settings read at send time, one pooled connection per pass |
| `lib/email/brand.ts` | `emailBrandHeader`, `emailSenderName` (instance branding in emails) |
| `lib/email/broadcastDesigns.ts` | `BROADCAST_DESIGNS`, `renderBroadcastDesign`, `inlineBroadcastStyles`, `safeEmailUrl`, `escapeHtml` |
| `lib/broadcastTemplate.ts` | Placeholders, starter templates, `renderBroadcastHtml`, `broadcastHtmlToText`, subject and body limits |
| `lib/eventBroadcast.ts` | Audience predicate, recipient de-duplication, `sanitizeBroadcastHtml`, broadcast URLs (including `broadcastPassUrl`) |
| `lib/broadcastLinks.ts` | Campaign tags on a broadcast's own links (`withBroadcastUtm`, `broadcastCampaign`) |
| `lib/eventDashboard/emailReach.ts`, `components/event-dashboard/emails/reach.ts`, `BroadcastReachLine.tsx` | Email reach: delivery counts, messages still queued, and visits and sign-ups per broadcast |
| `lib/broadcastDraftAutosave.ts` | Client-side `DraftAutosave` controller (1.5 s debounce) |
| `lib/core/broadcasts.ts` | Shared cores: count, preview, send (with idempotency), test, draft load, save and discard |
| `app/actions/broadcasts.ts` | Thin Server Action wrappers over the cores |
| `components/broadcasts/EventBroadcastPanel.tsx` | Emails tab UI, including the five-second undo |
| `lib/feedbackCertificateMail.ts` | The `feedback-certificate` kind (see [Feedback, certificates and reports](/features/feedback-certificates-reports)) |
| `lib/calendarInvite.ts` | `.ics` attachment for confirmations |
| `lib/hackathonEmails.ts` | Per-event opt-in gates for hackathon emails |
| `lib/email/categories.ts` | `OUTBOX_KIND_CATEGORIES`: every outbox kind's category (`essential`, `event_messages`, `org_announcements`). See [Email preferences](/features/email-preferences) |
| `lib/email/preferences.ts`, `lib/email/unsubscribeLinks.ts` | `deliveryPreference` (suppressions and opt-outs checked at delivery), unsubscribe headers and footer links |
| `lib/email/bounceClassification.ts`, `lib/core/emailSuppressions.ts` | Hard and soft bounces at send time. See [Bounces and complaints](/features/email-bounces) |
| `lib/accountLifecycleMail.ts`, `lib/email/retentionNotice.ts` | Account deletion, email change, guests' data link and crew-removed kinds; the retention notice |

## How it works

### Message kinds

| Kind | Queued by | Capability-bearing | Tier |
| --- | --- | --- | --- |
| `email-verification` | Sign-up and resend | yes | account |
| `password-reset` | Forgot password | yes | account |
| `collaborator-invite` | Event collaborator invites | yes | account |
| `rsvp-confirmation` | RSVP confirmed (carries an `.ics` invite). An optional `children` list of ticket tokens lists a parent's children, and `childrenNotAdded` says children in a repeat request were not added | yes | transactional, or guest sign-up when `guestInitiated` |
| `rsvp-status` | Approval, waitlist and other status changes, once per family with an optional `children` list | when the payload has `checkInToken` | transactional |
| `registration-sign-in` | The signed-out form was used with an address that belongs to an account | | guest sign-up |
| `group-booking` | One email per event-group booking | yes | transactional |
| `team-created`, `team-member-added` | Team registration | yes | transactional |
| `submission-link` | Hackathon submission link | yes | transactional |
| `submission-received` | Hackathon receipt (opt-in per event) | | transactional |
| `feedback-certificate` | Certificate feedback sent with a typed address that matches an eligible registration | no (the signed link is made at send time) | guest sign-up |
| `mfa-lockout-notice` | Second-factor code entry was paused (no link or code) | | transactional |
| `account-deletion-scheduled` | Account deletion requested (Keep my account link) | yes | account |
| `email-change-verification` | Email change requested, to the new address | yes | account |
| `email-changed-notice` | Email changed, to the old address (new one masked) | | transactional |
| `guest-data-link` | A guest asked for their data at `/my-data` | yes | account |
| `crew-removed-notice` | A crew member's account was deleted, to owners and admins | | transactional |
| `member-access-notice` | What a member set up was disconnected, paused or needs review after they lost access, to the other owners (counts only) | | transactional |
| `retention-notice` | A retention policy will remove guests' details, to owners | | transactional |
| `email-template-test` | Template test to the member's own inbox | | transactional |
| `event-broadcast-test` | Broadcast test to the sender's own inbox | | transactional |
| `event-invite` | Invite-only event invitations | | bulk |
| `event-broadcast` | Organiser broadcast, one row per recipient | | bulk |
| `results-published` | Hackathon results (opt-in per event) | | bulk |
| `attendance-check` | "Are you still coming?" | yes | bulk |
| `follower-confirm` | A follow request from someone not signed in, or with an unverified address ([Follow an organisation](/features/followers)) | yes | guest sign-up |
| `follower-new-event` | An organiser's **Tell your followers**, one row per follower; dropped at delivery if the event no longer qualifies or the person stopped following | | bulk |
| `proposal-received` | A call-for-speakers proposal ([Call for speakers](/features/call-for-speakers)) | when sent without signing in (manage link) | transactional |
| `proposal-accepted`, `proposal-waitlisted`, `proposal-rejected` | **Send decisions** on the proposal list | the acceptance, when it carries a response link | transactional |
| `speaker-portal-invite` | **Invite to portal** or **Send new link** ([Speaker portal](/features/speaker-portal)) | yes | transactional |
| `speaker-share-kit` | **Email share kit** to a speaker | | transactional |
| `crew-shift-schedule` | **Send shift schedule** ([Volunteer shifts](/features/volunteer-shifts)); ids only, the crew ticket link is read at delivery | | bulk |
| `crew-shift-change` | A shift saved with **Email the crew on this shift** | | transactional |
| `sponsor-portal-invite` | **Invite to portal** or **Send new link** ([Sponsor portal](/features/sponsor-portal)) | yes | transactional |
| `sponsor-share-kit` | **Email share kit**, one per sponsor contact; public links only | | transactional |

- **Every kind has a category** in `OUTBOX_KIND_CATEGORIES` (`lib/email/categories.ts`), and a unit test fails when one is missing. The table above lists the core and privacy kinds; the category map is the complete list. `event_messages` and `org_announcements` kinds carry `List-Unsubscribe` headers and a footer link, and are dropped at delivery for opted-out or suppressed addresses ([Email preferences](/features/email-preferences), [Bounces and complaints](/features/email-bounces)).
- **Capability-bearing rows** (`containsCapability`) carry a token or link that grants access. They are deleted after delivery or terminal failure instead of being kept as `SENT` or `FAILED`. The `feedback-certificate` payload holds ids only, and the signed claim link is created when the message is sent, so no capability waits in the queue.
- **Retries**: up to 8 attempts. The delay is `2^attempts` minutes, capped at 60 minutes, or at 8 minutes for `password-reset` and `email-verification`, because those links expire after an hour. Each message gets a stable `Message-ID` (`<yuyu-<id>@outbox.invalid>`), so a retry after an ambiguous SMTP failure can be de-duplicated by mail servers.
- **Delivery-time checks** drop rows that no longer apply, without sending. A ticket confirmation, approval, team addition or broadcast is dropped when the recipient is no longer one of the registration's addresses (`stillAddressedTo`), so mail follows an address an organiser has corrected. An `event-broadcast` row is also dropped if the RSVP left the audience after queueing (`rsvpMatchesBroadcastAudience`), and a `feedback-certificate` row when the response was already claimed or the registration is no longer eligible. An opt-out-able message is dropped when its address opted out or is suppressed (`deliveryPreference`), and any message addressed to an anonymised placeholder (`isAnonymisedEmail`) is dropped before it uses the send allowance.
- **Hard bounces** (an `RCPT TO` or `DATA` refusal with an RFC 3463 code such as `5.1.1`) finish the message at once instead of retrying it, and suppress the address for non-essential mail. Soft bounces are counted and retried as usual. See [Bounces and complaints](/features/email-bounces).

### Claim order and fair turns between owners and organisations

`dueMessages` decides which due rows a batch claims:

1. **Account kinds and all other mail are two classes that alternate.** Account kinds (`ACCOUNT_OUTBOX_KINDS`: `password-reset`, `email-verification`, `collaborator-invite`, `email-change-verification`, `account-deletion-scheduled`, `guest-data-link`) are taken oldest first. While both classes have mail waiting, a batch takes one from each in turn (`shareOutboxBatch` in `lib/outbox.ts`). Account mail starts the batch unless an account email was the last one sent (`accountMailGoesFirst` and `markEmailClassServed` in `lib/deliveryTurn.ts`: two `DeliveryTurn` rows under the queue `email-class`), so the halves hold across passes however few emails one pass sends. A class with nothing waiting leaves the whole batch to the other. A password reset queued behind a backlog therefore leaves with the next send or the one after, and a burst of account mail can't hold back tickets either.
2. **Everything else takes turns between owners, then between each owner's organisations.** Each message carries `OutboxMessage.organisationId`. Organisations whose first owner (the earliest `OWNER` membership, read from `Membership` by the query) is the same account share one turn, so creating more organisations never earns a larger share of the send rate. Rows without an organisation form one group, and rows of organisations that no longer have an owner another. Inside an owner's turn, that owner's organisations take turns: each organisation's oldest message, then each one's second, and so on. Across owners, within a turn, lower tiers (below) go first, then the owner served least recently (the latest `DeliveryTurn` time, queue `email`, of any organisation whose first owner the account is), then the oldest message. No account id is stored in `DeliveryTurn`. An instance with one organisation per owner sends in the same order as before.
3. **Tiers** order each organisation's own queue (which message is its first, second and so on) and the messages within one turn: transactional kinds, then mail caused by a public form (guests' own sign-up confirmations, `rsvp-confirmation` with `guestInitiated`, `registration-sign-in` notices and `feedback-certificate` links), then the bulk kinds (`BULK_OUTBOX_KINDS`).

So one owner's backlog, such as a large broadcast or a flood of anonymous sign-ups, only delays that owner's own mail. Organisation webhooks take turns the same way on their own timer, beside the email drain (see [Webhooks](/api/webhooks)).

### Guest confirmation pacing

A guest's own sign-up on a public form (`RSVP.guestSelfSignUp`) receives its ticket only by email. Up to 300 such sign-ups per event or occurrence in an hour (`GUEST_CONFIRMATIONS_PER_EVENT_PER_HOUR`) are confirmed straight away. Past that, the n-th sign-up over the line waits n/300 of an hour (`availableAt`), but never later than 30 minutes before the event starts (`GUEST_CONFIRMATION_LATEST_BEFORE_START_MS`), and one warning alert is raised (repeats collapse within five minutes). `guestTicketEmailDelayed` gives the form the same answer for every address, so it can say that the email may take a while without revealing whether an address is registered. Organiser adds, imports, pass and crew registrations never count towards the 300.

### Sending rate and SMTP transport

The sending rate is **Super admin → Settings → SMTP → Sending rate** (`InstanceSetting.emailSendRatePerMinute`, 1 to 600), else `EMAIL_SEND_RATE_PER_MINUTE`, else 20 (`resolveEmailSendRate`). It is the total across every replica and scheduler: one per-minute allowance is counted in Redis, and a process falls back to at most 20 a minute if Redis fails mid-pass.

`drainOutbox` claims batches of up to `min(rate, 100)` and keeps draining for at most 40 seconds (`OUTBOX_DRAIN_BUDGET_MS`). Before each send it reserves one unit of the minute's allowance and spaces the sends evenly over the minute, but never slower than one a second (`sendSpacingMs`). The budget is reserved only after a message is claimed, and a claimed message is handed back unchanged when the allowance is spent. The pass ends when nothing is due, the allowance or time is spent, a connection fails, or a whole batch failed. The super-admin **Deliver now** action follows the same rate.

Each pass logs in to SMTP **once** and sends over one pooled connection (`withPooledEmailTransport`, `maxConnections: 1`). Outside a pass, `getEmailTransport()` builds a fresh transport for each send. Either way it reads the instance settings (`getEmailSettings` in `lib/instanceSettings.ts`) at that moment and keeps no module-level cache, so a change saved in Super admin → Settings applies on the next send or pass on every replica. Saved panel SMTP replaces the `SMTP_*` environment values as a whole. In production:

- With no host or service configured, it throws `EmailTransportUnavailableError`. In development it returns `transporter: null` and senders log `[EMAIL MOCK]`.
- TLS 1.2+ with certificate verification is required, except in the CI-only test mode or with `ALLOW_PLAINTEXT_LOCAL_SERVICES=1` for a relay on the same host or container network (`scripts/transport-relaxations.mjs`).
- Unauthenticated SMTP is refused unless `smtpAllowUnauthenticated` is set for a private relay.
- Transports set `disableFileAccess` and `disableUrlAccess`, with timeouts of 30 s for connection and greeting and 60 s for the socket.

**SMTP failures.** Only failures that certainly happened before a message (login, never connected, greeting or hello refused, setup timeouts: `isSmtpErrorBeforeMessage`) return it to the queue without using an attempt. They pause the pass and raise one "Email delivery paused" alert. A connection reset, timeout or `421` while a message was being sent uses an attempt with the normal backoff and still ends the pass, so a message that breaks the connection cannot stay first in line, and one the server may already have accepted is not resent without limit. The decisions are in Yuyu's `docs/DECISIONS.md`: 2026-12-22 (sending rate), 2026-12-23 (pre-message failures, account email first), 2027-01-03 (turns between organisations, guest sign-up mail) and 2026-12-28 (account mail and other mail alternate, turns per owner). A Gmail login lockout in November came from one SMTP login per email, which is why a pass now logs in once. The default stays at 20 a minute, so Gmail and Workspace instances keep working, while an operator on a provider that allows more can raise it.

### Names and branding in email

Attendee names are free text typed by whoever registered. Greetings, the "added you" line, booking pass names and the broadcast <code v-pre>{{name}}</code> print a name only when `emailSafePersonName` accepts it: at most 80 characters, and nothing a mail client would turn into a link (a scheme, `www.`, an `@` or a slash, something shaped like a domain, or seven or more digits). Otherwise the template falls back to "Hello," or "there". Nothing is rewritten in the database. New names containing `://` or `www.` are refused when they are entered (`NAME_LINK_MARKER` in `lib/validators.ts`).

With [instance branding](/features/instance-branding-and-legal) saved, email headers show the instance logo as PNG (only with an absolute `NEXT_PUBLIC_BASE_URL`) or its name, and the Classic broadcast footer names the instance instead of "Yuyu Events".

### Broadcast pipeline

```mermaid
sequenceDiagram
  participant UI as Emails tab
  participant Core as lib/core/broadcasts.ts
  participant DB as PostgreSQL
  participant W as Outbox worker
  UI->>Core: saveEventBroadcastDraft, debounced 1.5 s
  Core->>DB: upsert EventBroadcastDraft for user and event
  UI->>Core: sendEventBroadcast with an idempotency key, after the 5 s undo window
  Core->>DB: return the earlier broadcast if the key was already used
  Core->>Core: rate limit, validate, sanitizeBroadcastHtml
  Core->>DB: one transaction creates EventBroadcast and outbox rows and deletes the draft
  Core->>DB: audit EVENT_BROADCAST_QUEUED
  W->>DB: claim event-broadcast rows in the organisation's turn
  W->>W: re-check audience and address, render placeholders per recipient, apply design
  W->>W: send via SMTP
  W->>DB: mark sent (or failed or dropped) and add one to the broadcast's count, in one transaction
```

1. **Audience.** Any combination of RSVP statuses, plus `BroadcastAttendanceFilter` (`ANY`, `CHECKED_IN`, `NOT_CHECKED_IN`). `broadcastRecipientWhere` builds the predicate. `resolveBroadcastRecipients` keeps one recipient per email address, preferring the confirmed registration so the email carries a ticket link.
2. **Content.** The editor produces HTML. `sanitizeBroadcastHtml` reduces it to `p, br, strong, em, s, u, h2, h3, ul, ol, li, blockquote, a` (with `href` and class `cta` only) and `http`, `https` and `mailto` links. Link placeholders survive sanitising through a sentinel URL. The subject is capped at 150 characters (`BROADCAST_SUBJECT_MAX`) and the body at 20,000 (`BROADCAST_BODY_MAX`). `broadcastHtmlToText` runs in linear time, even on a body full of unclosed `<`.
3. **Placeholders** (`BROADCAST_PLACEHOLDERS`): <code v-pre>{{name}}</code>, <code v-pre>{{event}}</code>, <code v-pre>{{eventDate}}</code>, <code v-pre>{{location}}</code>, <code v-pre>{{eventUrl}}</code>, <code v-pre>{{ticketLink}}</code>, <code v-pre>{{feedbackUrl}}</code>, <code v-pre>{{scheduleUrl}}</code> and <code v-pre>{{organisation}}</code>. Only the four URL placeholders may be used as link targets (`BROADCAST_URL_PLACEHOLDERS`). Values are looked up in a `Map` and HTML-escaped when rendered (`renderBroadcastHtml`); an unknown name, including one named after a JavaScript built-in such as <code v-pre>{{constructor}}</code>, stays as typed in the subject and body, so typos show in the preview. For a confirmed registration, <code v-pre>{{ticketLink}}</code> is the recipient's own ticket and <code v-pre>{{feedbackUrl}}</code> is their personal feedback link (`…/feedback?t=<ticket token>`). Otherwise both are the public pages. For an event-group pass registration, the email greets the booking's contact and <code v-pre>{{ticketLink}}</code> is the pass page.

   **Private links** (`BROADCAST_PRIVATE_PLACEHOLDERS`: <code v-pre>{{ticketLink}}</code> and <code v-pre>{{feedbackUrl}}</code>) carry each recipient's own link, so, as in [organisation email templates](/features/email-templates), they may only be a whole link destination (<code v-pre>href="{{ticketLink}}"</code>) or visible text, and never appear in the subject. `checkBroadcastPrivateLinks` (`lib/broadcastTemplate.ts`) finds one used as any other part of a tag (inside a typed `href`), typed right after web-address characters with no whitespace between, or as the text of a link to a typed address. Preview, test and send refuse these ("Check the subject: …" or "Check the links: …"; `INVALID_REQUEST` on the mobile API). Drafts keep what the organiser typed, so the send check can name the problem. At delivery `renderBroadcastTemplate` drops a private placeholder from the subject and `renderBroadcastHtml` drops one from those places in the body, so a message saved or queued earlier still sends, with the link and its text kept and no token. <code v-pre>{{eventUrl}}</code> and <code v-pre>{{scheduleUrl}}</code> are public and behave as before.
4. **Send.** `sendEventBroadcastForUser` (`lib/core/broadcasts.ts`) validates the input and requires `guests.email` (owners, admins, or a custom role with **Email guests**). If the request carries an idempotency key already used by this sender for this event, it returns the broadcast already queued, before the rate limit, so a double click or a retried mobile request never emails the audience twice. The same key with a different message is refused. Otherwise it checks the `broadcast` rate limit (10 per hour), then in one transaction (60-second timeout, for audiences of 10,000 and more) resolves recipients, creates the `EventBroadcast` row with its `idempotencyKey` (unique per event and sender), enqueues one `event-broadcast` row per recipient and deletes the sender's draft. A concurrent duplicate that loses the race on the unique index is answered with the winner's result. The stored body is the sanitised template. Placeholders are rendered per recipient at delivery time.
5. **Designs** (`lib/email/broadcastDesigns.ts`): `classic` (default), `minimal`, `accent`, `photo` and `letter`. A design changes only the frame and inline styles. Every design's footer carries the recipient's unsubscribe link, except on a broadcast marked as an **essential notice** (`EventBroadcast.essentialNotice`: a cancellation or a change of date, time or venue), which reaches opted-out recipients too ([Email preferences](/features/email-preferences#categories)). Organiser-supplied values are escaped, and image and link URLs pass through `safeEmailUrl` (absolute `http`/`https` only).
6. **Absolute URLs.** Recipients need `NEXT_PUBLIC_BASE_URL`. Without it, site-relative images are dropped rather than linked to `localhost`. The dashboard preview passes `imageBaseUrl: ""` so images load relative to the page.
7. **Test send.** `sendEventBroadcastTestForUser` queues `event-broadcast-test` to the sender's own inbox, and refuses if that address is unverified, with a `[Test]` subject prefix. It has its own bucket, `broadcastTest` (20 per hour), so testing never blocks the real send.
8. **Delivery counts** (migration `20270113000100_broadcast_delivery_counts`). A broadcast sent by this release starts with `deliveredCount`, `failedCount` and `skippedCount` at 0. When the worker finishes a recipient's message, `finishMessage` adds one to exactly one count, in the same transaction that marks the row sent or failed or deletes it. A message counts as delivered when it is sent, as failed after its last attempt, as skipped when the registration left the audience, was removed or changed address, or the recipient opted out or is suppressed, and as bounced (`bouncedCount`, migration `20270204150100_email_bounces`) when the mail server refused it as a hard bounce. A late bounce reported by the bounce mailbox or a provider webhook moves one recipient from delivered to bounced. The count is added only when that claim-checked update or delete changed the row. A retry, a second replica, or a claim lost to stale-claim recovery therefore never counts twice. The super-admin **Retry failed email** (`requeueFailedOutboxMessages`) takes requeued recipients back out of `failedCount` in the same statement. The counts outlive the 30-day outbox retention. Broadcasts sent before the migration keep `NULL` counts and show "Delivery not tracked". A CHECK keeps all three null or all three set, and none negative.
9. **Campaign tags on the email's own links** (`lib/broadcastLinks.ts`). In a sent broadcast, three links carry `utm_source=yuyu&utm_medium=email&utm_campaign=b-<broadcast id>`: <code v-pre>{{eventUrl}}</code>, <code v-pre>{{scheduleUrl}}</code> and the design's "View the event page" link. The event-page fallback of <code v-pre>{{ticketLink}}</code> is tagged too, because it is the same event-page link. Page visits then count each email's visits and sign-ups, matched back by campaign (see [Analytics](/features/analytics#short-link-visits-and-sign-up-credit)). `withBroadcastUtm` refuses any URL that already has a query or fragment, or whose path reaches a ticket, pass, feedback, certificate, manage, invite, join, reset, verification, attendance, submission or API page. So ticket and pass links, the token-bearing feedback link, links the organiser typed into the message and test sends are never tagged. There is no open pixel and no click redirect. The send confirmation says so.
10. **Reach in the dashboard.** **Sent before** in the Emails tab shows each email's delivered, failed, skipped and still-sending counts (still sending is read from the queue), its campaign, and the visits and sign-ups from its links. The Analytics tab's **Emails** card adds up the event's latest 500 broadcasts; owners and admins also see the latest three by subject (see [Analytics](/features/analytics#event-analytics-tab)). During a rolling update, messages the previous release's worker finishes are not counted. The mobile broadcast DTO still carries `recipientCount` only.
11. **Drafts.** `EventBroadcastDraft` holds one private draft per organiser and event (subject, body, design, statuses, attendance, `templateId`). Saves use the `broadcastDraft` bucket (60 per minute). A teammate's draft is never visible.

The same cores back the mobile endpoints under `…/broadcasts` (see [Mobile API](/api/mobile-api)). Mobile contract 1.5.0 adds an optional `Idempotency-Key` header to the send route, answering `409` when a key is reused with a different message. Mobile sends do not clear the dashboard draft, because only the web action passes `clearDraft: true`.

### Limits on guest mail

Public sign-up forms are what fill most inboxes, so their limits are keyed on the mailbox rather than the address as typed. `rsvpEmail` (10 a minute) counts per mailbox (`mailboxKey` in `lib/mailboxKey.ts`: lower case, `+tag` dropped, dots ignored for Gmail), and `rsvpIpDaily` allows 1,000 guest sign-ups per client address a day. A mailbox also receives at most 60 guest sign-up emails an hour and 120 a day (`rsvpEmailHourly`, `rsvpEmailDaily`), counted when an email is actually queued to a typed address (`recordGuestConfirmation` in `lib/rateLimit.ts`). These caps bound guest registration email only: speaker proposal receipts, follow confirmations, manage-link emails, guests' data links and account mail have their own per-mailbox limits. See [Registration and RSVP](/features/registration-and-rsvp).

## Invariants

- **Never send SMTP from a request path.** Always enqueue an outbox row, inside the business transaction where possible. The request returns once the row is committed.
- **Set `organisationId` on new rows** for anything that belongs to an organisation, so the message takes part in fair turns. Account access kinds are the only ones outside the turns between owners; they alternate with all other mail instead.
- **New audience-wide kinds go in `BULK_OUTBOX_KINDS`**, so they cannot starve transactional mail.
- **Kinds added after 1.0 go in `OUTBOX_KINDS_ADDED_AFTER_1_0`.** During a rolling upgrade an older worker fails unknown kinds permanently, and the new release requeues those rows once.
- **Capability-bearing kinds must be listed in `containsCapability`**, so their tokens are deleted after delivery and never retained as history. Prefer ids in the payload and a link signed at send time.
- **Re-check the recipient at send time.** Registration emails must confirm that the address is still one of the registration's (`stillAddressedTo`) and drop the row otherwise.
- **Store templates, render late.** `EventBroadcast.body` is sanitised HTML with placeholders. Rendering happens per recipient in the worker, and the audience is re-checked at that point.
- **Escape everything organiser-supplied, and pass names through `emailSafePersonName`.** Use `escapeHtml` and `escapeBroadcastHtml`, and pass URLs through `safeEmailUrl`.
- **Hackathon result and receipt emails are opt-in per event**, enforced where rows are queued (`lib/hackathonEmails.ts`). Attendance-confirmation emails are sent only when someone with `guests.email` asks. Never add an automatic send for either.
- **Never tag a capability link.** Campaign tags go only on the public event page and programme links, through `withBroadcastUtm`. Never add an open pixel, a click redirect or per-recipient tracking.
- **Count each finished broadcast message once**, inside the transaction that finishes it. A new bulk kind with a broadcast row would need the same path, and must stay out of `OUTBOX_KINDS_ADDED_AFTER_1_0` unless that requeue also reverses the count.
- **Give every new kind a category** in `OUTBOX_KIND_CATEGORIES`. Audience-wide kinds must be opt-out-able, and essential kinds never carry unsubscribe links.
- **Failures persist only a normalised error class** (`describeOperationalError`), never message content or addresses.

## Making changes

- **Add a transactional kind.** Follow [Add an email](/guides/add-an-email): add a payload type, an `enqueue*` helper (setting `organisationId`) and an `as*Payload` parser in `lib/outbox.ts`, a sender in `lib/email/index.ts`, and a branch in `deliverOutboxBatchWithCount`. Then give it a category in `OUTBOX_KIND_CATEGORIES`, decide on `ACCOUNT_OUTBOX_KINDS`, `BULK_OUTBOX_KINDS` and `containsCapability`, add it to `OUTBOX_KINDS_ADDED_AFTER_1_1`, and add tests in `tests/unit/outbox.test.ts` and `tests/unit/email-construction.test.ts`.
- **Add a placeholder.** Add it to `BROADCAST_PLACEHOLDERS` and `BroadcastVariables` in `lib/broadcastTemplate.ts`. If it is a URL, also add it to `BROADCAST_URL_PLACEHOLDERS` and the `HREF_PLACEHOLDER` and `HREF_SENTINEL` patterns in `lib/eventBroadcast.ts`. If it carries a recipient's private link, also add it to `BROADCAST_PRIVATE_PLACEHOLDERS`. Then fill it in `broadcastVariablesFor` (`lib/outbox.ts`) and `sampleBroadcastVariables` (`lib/broadcastTemplate.ts`).
- **Add a design.** Add an entry to `BROADCAST_DESIGNS`, implement its frame in `renderBroadcastDesign`, and extend `tests/unit/broadcast-designs.test.ts`. Input validation (`broadcastDesignSchema` in `lib/validators.ts`) is derived from `BROADCAST_DESIGN_IDS`, but the mobile contract lists the ids explicitly, so update `docs/mobile-api.openapi.yaml` too.
- **Add a starter template.** Append to `BROADCAST_STARTER_TEMPLATES` in `lib/broadcastTemplate.ts`.

## Testing

| File | Covers |
| --- | --- |
| `tests/unit/outbox.test.ts`, `outbox-worker.test.ts`, `email-send-rate.test.ts` | Claim order, retries, capability deletion, worker pass, rate and SMTP error handling |
| `tests/integration/outbox-fairness.db.test.ts`, `outbox-send-rate.db.test.ts` | Turns between organisations, guest pacing, the shared budget |
| `tests/unit/email-construction.test.ts`, `email-log-safety.test.ts`, `email-transporter.test.ts`, `nodemailer-security.test.ts`, `email-attendee-names.test.ts` | Rendering, log redaction, TLS and auth rules, names in email |
| `tests/unit/mailbox-key.test.ts` | Mailbox normalisation for the guest limits |
| `tests/unit/broadcast-template.test.ts`, `broadcast-designs.test.ts`, `event-broadcast.test.ts` | Placeholders, sanitising, designs, audience |
| `tests/unit/broadcast-actions.test.ts`, `broadcast-draft-autosave.test.ts` | Cores and the autosave controller |
| `tests/integration/broadcast-idempotency.db.test.ts` | Repeated and racing sends with one key |
| `tests/unit/calendar-invite.test.ts`, `hackathon-emails.test.ts` | `.ics` output, opt-in gates |
| `tests/integration/broadcast-drafts.db.test.ts`, `hackathon-email-toggles.db.test.ts` | Draft persistence, gated queueing |
| `tests/unit/outbox-broadcast-delivery-counts.test.ts`, `broadcast-links.test.ts`, `tests/integration/broadcast-delivery-counts.db.test.ts` | One count per finished message (none for a lost claim or retry), the requeue taking failures back out, untracked broadcasts staying `NULL`; tags only on the event page and programme, never on capability paths or test sends |
| `tests/e2e/broadcast-drafts.spec.ts`, `broadcast-reach.spec.ts` | Emails tab end to end; counts, the campaign and visits from an email's links |

```bash
npx vitest run tests/unit/outbox.test.ts tests/unit/email-send-rate.test.ts tests/unit/broadcast-template.test.ts tests/unit/event-broadcast.test.ts
TEST_DATABASE_URL="postgresql://yuyu:yuyu_dev@localhost:5432/yuyu_test" npm run test:integration -- tests/integration/outbox-fairness.db.test.ts tests/integration/broadcast-idempotency.db.test.ts
```

## Further reading

- [docs/FEATURES.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/FEATURES.md)
- [docs/DECISIONS.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/DECISIONS.md) (sending rate, SMTP failures, fair turns and guest pacing)
- [docs/production-operations.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/production-operations.md)
- [Background jobs](/architecture/background-jobs)
- [Add an email](/guides/add-an-email)
- [Super admin](/features/super-admin) covers SMTP settings, the sending rate, test email and retrying failed email
- [Organisation email templates](/features/email-templates), [Email preferences](/features/email-preferences), [Bounces and complaints](/features/email-bounces)
