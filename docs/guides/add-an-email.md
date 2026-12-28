# Add an email

## Goal

Add a new kind of email to the outbox. A request path enqueues an `OutboxMessage` row in the same transaction as the change that caused it. The worker (`lib/outboxWorker.ts`), or the `POST /api/internal/outbox` recovery path, sends it later. Request paths never wait for SMTP.

The worker drains due email once a minute at the configured sending rate: **Super admin → Settings → SMTP → Sending rate** (1 to 600 a minute), else `EMAIL_SEND_RATE_PER_MINUTE`, else 20 (`lib/email/sendRate.ts`). The rate is shared by every replica through one per-minute allowance in Redis, and each pass sends over one pooled SMTP connection. Organisation webhooks run on their own timer beside it. Your new kind gets all of this without extra code.

The worked example is `submission-received`, the opt-in receipt sent when a hackathon project is submitted:

| Piece | Where |
| --- | --- |
| Payload type, enqueue helper, payload guard, delivery branch | `lib/outbox.ts` |
| Renderer and sender | `sendSubmissionReceivedEmail` in `lib/email/index.ts` |
| Enqueue call site | `lib/core/judging.ts` (inside the submit transaction) |
| Per-event opt-in rule | `lib/hackathonEmails.ts` |
| Tests | `tests/unit/judging-outbox.test.ts`, `tests/unit/outbox.test.ts` |

## Before you start

- Read [Background jobs](/architecture/background-jobs) and [Email and broadcasts](/features/email-and-broadcasts).
- Decide four things now, because each one changes what you must add:
  1. **Does the payload carry a capability** (a raw token or a link that grants access)? If so, it must never be stored after delivery.
  2. **Which tier is it in?** Account-access email (`ACCOUNT_OUTBOX_KINDS`: password reset, verification, collaborator invitations and the account lifecycle links) is its own class, which alternates with all other email while both are waiting. Everything else takes turns between owners and, inside one owner's turn, between that owner's organisations; within one organisation transactional email goes first, then guests' own sign-up confirmations and "sign in to register" notices, then **bulk** kinds that an organiser sends to a whole audience at once.
  3. **Is it new since the release running in production?** Then the older worker will not recognise it during the overlap.
  4. **Which category is it?** `essential` (the person needs it or asked for it: never unsubscribable), `event_messages` (an organiser's send to an event's audience) or `org_announcements` (news to an organisation's followers). The two opt-out categories get unsubscribe headers and a footer link, and are dropped at delivery for opted-out or bouncing addresses. See [Email preferences](/features/email-preferences#categories).
- Organiser-controlled hackathon emails are off by default per event, and attendance confirmation is sent only by an owner/admin. Never add an automatic send for either (`AGENTS.md`).

## Steps

### 1. Define the payload and enqueue helper in `lib/outbox.ts`

Keep the payload small: an address and ids, read fresh at send time. Names and titles are looked up during delivery so the email reflects current data.

Record the organisation the message is about in `OutboxMessage.organisationId`. Delivery takes turns with it: organisations whose first owner is the same account share one turn, and inside it each organisation's oldest message goes, then each one's second, with the one served least recently first (remembered in `DeliveryTurn` by `lib/deliveryTurn.ts`), so one owner's backlog only delays that owner's own mail. Look it up from the payload's registration, team, booking, submission or event with the caller's client, so it sees rows created in the same transaction. Account email has no organisation.

```ts
/**
 * Hackathon submission confirmation to the person who submitted. Event and
 * project titles are read at send time; the message is dropped when the
 * submission is gone or no longer SUBMITTED.
 */
export type SubmissionReceivedPayload = { to: string; submissionId: string; recipientName?: string };

export async function enqueueSubmissionReceived(client: OutboxClient, payload: SubmissionReceivedPayload) {
  const submission = await client.submission.findUnique({ where: { id: payload.submissionId }, select: { event: { select: { organisationId: true } } } });
  return client.outboxMessage.create({ data: { kind: "submission-received", payload: payload as Prisma.InputJsonValue, organisationId: submission?.event.organisationId ?? null } });
}
```

`OutboxClient` is `Prisma.TransactionClient | typeof prisma`, so callers pass their `tx`. For a fan-out, use `createMany`, as `enqueueResultsPublished` does (it looks up each event's organisation once), and return `{ count: 0 }` early for an empty list.

### 2. Write a strict payload guard

The worker re-validates every payload it reads. An invalid payload is a `PermanentOutboxError`, not a retry.

```ts
export function asSubmissionReceivedPayload(value: Prisma.JsonValue): SubmissionReceivedPayload | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const payload = value as Record<string, unknown>;
  if (
    !isEmail(payload.to) ||
    !isBoundedString(payload.submissionId, 64) ||
    (payload.recipientName !== undefined && !isBoundedString(payload.recipientName, 200))
  ) return null;
  return payload as SubmissionReceivedPayload;
}
```

Token fields get a shape check: `isSubmissionTokenShape` (`lib/submissionToken.ts`), `isAttendanceTokenShape` (`lib/attendanceToken.ts`) and `isTeamTokenShape` (`lib/teamToken.ts`), all imported into `lib/outbox.ts`. URLs go through `isSafeMessageUrl`, which is local to `outbox.ts`.

### 3. Add the renderer and sender in `lib/email/index.ts`

Follow the existing senders. Escape every organiser- or user-supplied value with the module's `escapeHtml`, strip control characters from the subject with `headerText`, build absolute links from `getBaseUrl()`, and send a plain-text part too. `getBaseUrl()` reads `NEXT_PUBLIC_BASE_URL` and falls back to `http://localhost:3000`, so a deployment needs an absolute `NEXT_PUBLIC_BASE_URL` for working links. Excerpt from `sendSubmissionReceivedEmail`:

```ts
const { transporter, from } = await getEmailTransport();
const eventUrl = `${getBaseUrl()}${params.eventPath}`;
const salutation = greeting(params.recipientName);
const subject = `Submission received · ${headerText(params.eventTitle)}`;
// ... html via teamEmailShell(subject, ...) and teamButton(eventUrl, "View the event")
if (!transporter) {
  console.log("[EMAIL MOCK] submission confirmation queued");
  return;
}
await transporter.sendMail({ messageId: params.messageId, from, to: params.to, subject, text, html });
```

Pass `messageId` through. The worker supplies a stable id so a retried message is the same message to the recipient's server. Never log the recipient address or a capability URL.

Greet people with the module's `greeting(name)`, never by printing the name yourself. Attendee names are free text, and a guest registration can be made for someone else's address, so `greeting` prints a name only when `emailSafePersonName` (`lib/email/personName.ts`) says it reads like one: at most 80 characters, with no scheme, `www.`, email address, path, domain-like text or phone-length run of digits. Otherwise it falls back to "Hello,". Sign off with `emailSenderName()` and build the HTML with the module's shells (such as `teamEmailShell`), which use `emailBrandHeader()` and `emailFooterHtml()` from `lib/email/brand.ts`, so the instance's own name and logo from **Super admin → Settings → Branding and home page** appear. The worker loads the branding before rendering each batch.

### 4. Add the delivery branch

In `deliverOutboxBatchWithCount`, add an `else if (message.kind === "...")` branch before the final `else { throw new PermanentOutboxError(); }`. Re-read the current state and **drop** the message (delete the claimed row and `continue`) when it no longer applies:

```ts
} else if (message.kind === "submission-received") {
  const payload = asSubmissionReceivedPayload(message.payload);
  if (!payload) throw new PermanentOutboxError();
  const submission = await prisma.submission.findUnique({ where: { id: payload.submissionId }, select: { /* … */ } });
  if (!submission || submission.status !== "SUBMITTED") {
    await prisma.outboxMessage.deleteMany({ where: { id: message.id, status: OutboxStatus.PROCESSING, lockedAt: claimTime } });
    continue;
  }
  await sendSubmissionReceivedEmail({ to: payload.to, /* … */ messageId: stableMessageId });
}
```

Every write to the claimed row is conditioned on `status: PROCESSING` and `lockedAt: claimTime`, so two workers never both finish the same message.

If the email is about a registration, also check at send time that the recipient is still one of its addresses. Mail can drain slowly, and an organiser may correct a mistyped address before a queued ticket goes out; the old address must then receive nothing. Ticket confirmations, approvals, team additions and broadcasts do this with `stillAddressedTo(rsvp, payload.to)`, which compares the account email, guest email, crew email and pass booking contact.

A kind with its own module can keep the branch short. `feedback-certificate` delegates to `deliverFeedbackCertificateMail` in `lib/feedbackCertificateMail.ts`, which answers `"invalid"` (the branch throws `PermanentOutboxError`), `"drop"` (the branch deletes the claimed row) or sends. Its payload holds ids only, and the signed link is made at send time, so no capability sits in the queue.

You don't handle SMTP failures in the branch. The loop around it does: a failure that certainly happened before the message (the login, a connection that never opened, or a refusal during the greeting or hello; `isSmtpErrorBeforeMessage` in `lib/email/sendRate.ts`) puts the message back without using an attempt and pauses the pass with one "Email delivery paused" alert. Any other failure, including a connection lost while the message was being sent, uses an attempt with the normal backoff, up to 8.

### 5. Register the kind in the lists that apply

Every kind needs an entry in `OUTBOX_KIND_CATEGORIES` (`lib/email/categories.ts`); `tests/unit/email-categories.test.ts` reads the kinds from `lib/outbox.ts` and fails when one is missing. A kind in an opt-out category also needs a branch in `deliveryPreference` (`lib/email/preferences.ts`) that finds the event it is about.

The rest live in `lib/outbox.ts`:

| List | Add the kind when | Effect |
| --- | --- | --- |
| `containsCapability` | The payload carries a raw token or capability link | Row is deleted after delivery or terminal failure instead of being kept as `SENT`/`FAILED` |
| `ACCOUNT_OUTBOX_KINDS` | It lets someone into their account or a dashboard | Claimed before every other kind, oldest first, outside the organisation turns |
| `BULK_OUTBOX_KINDS` | An organiser sends it to a whole audience | Claimed last within its organisation's turn, after transactional mail and guests' own sign-up confirmations |
| `OUTBOX_KINDS_ADDED_AFTER_1_1` | The kind is new since the 1.1 release (every 2027 roadmap kind is listed here; `OUTBOX_KINDS_ADDED_AFTER_1_0` holds the kinds added before it) | The new release requeues rows the old worker failed as unknown, once |

```ts
export const BULK_OUTBOX_KINDS: readonly string[] = ["event-broadcast", "attendance-check", "results-published", "event-invite", CREW_SHIFT_SCHEDULE_KIND, "follower-new-event"];

export const ACCOUNT_OUTBOX_KINDS: readonly string[] = ["password-reset", "email-verification", "collaborator-invite", EMAIL_CHANGE_VERIFICATION_KIND, ACCOUNT_DELETION_SCHEDULED_KIND, GUEST_DATA_LINK_KIND];

export const OUTBOX_KINDS_ADDED_AFTER_1_1: readonly string[] = [RETENTION_NOTICE_OUTBOX_KIND, CREW_SHIFT_SCHEDULE_KIND, CREW_SHIFT_CHANGE_KIND, ...SPONSOR_PORTAL_OUTBOX_KINDS, ...SPEAKER_PORTAL_OUTBOX_KINDS, ...ACCOUNT_LIFECYCLE_OUTBOX_KINDS, "proposal-received", "follower-confirm", "follower-new-event", ...DECISION_OUTBOX_KIND_LIST];
```

The middle tier is set in `dueMessages` itself: a `rsvp-confirmation` with `guestInitiated: true` and every `registration-sign-in` wait behind the organisation's other transactional mail, because nobody proved they own the address. A new kind sent because someone typed an address on a public form belongs there too.

`containsCapability` lists `rsvp-confirmation`, `password-reset`, `email-verification`, `collaborator-invite`, `team-created`, `team-member-added`, `submission-link`, `attendance-check`, `group-booking`, the sponsor and speaker portal invitations, `follower-confirm` and the account lifecycle links (`ACCOUNT_LIFECYCLE_CAPABILITY_KINDS`: `account-deletion-scheduled`, `email-change-verification`, `guest-data-link`), plus `rsvp-status` when its payload carries a ticket token and proposal receipts and decisions that carry a private link. `mfa-lockout-notice` and `registration-sign-in` carry no link that grants access, and `feedback-certificate` builds its signed link at send time.

Why the last list matters: during a rolling update or an image rollback, the previous release's worker can claim the new kind, doesn't recognise it, and marks it `FAILED` with `PermanentOutboxError`. `requeueKindsRejectedByOlderRelease` returns such rows to `PENDING` once (only rows with `attempts: 1` and that error, from the last 7 days, with `lastError` "Requeued: an older release could not send this kind"). A second failure leaves `attempts` at 2, so an undeliverable message is never retried in a loop. Also add the kind to the "do not run old and new side by side" list in `docs/production-operations.md`, and to the release's upgrade notes in `CHANGELOG.md` (the December release names `mfa-lockout-notice`, `registration-sign-in` and `feedback-certificate` there).

### 6. Enqueue inside the transaction

Enqueue in the same transaction as the state change, so the email exists exactly when the change does. Gate opt-in emails on the server, under the same lock. From `lib/core/judging.ts`:

```ts
// The receipt is opt-in per event (lib/hackathonEmails.ts); read under
// the Event lock, so it can't race a settings change.
const receiptQueued = Boolean(mode === "submit" && !wasSubmitted && entrant.submitter.email && shouldQueueSubmissionReceipt(event));
if (receiptQueued && entrant.submitter.email) {
  await enqueueSubmissionReceived(tx, {
    to: entrant.submitter.email,
    submissionId: saved.id,
    ...(entrant.submitter.name ? { recipientName: entrant.submitter.name.slice(0, 200) } : {}),
  });
}
```

### 7. Test

In a unit suite modelled on `tests/unit/judging-outbox.test.ts`, mock `@/lib/db`, `@/lib/email` and `@/lib/opsAlerts`, then cover:

- the guard accepts good payloads and rejects bad addresses, missing ids and oversized names
- the enqueue helper writes the documented `kind`
- delivery sends and marks the row `SENT` (or deletes it, for capability kinds)
- delivery drops the message when the target state no longer applies

```ts
it("drops a confirmation for a withdrawn or deleted submission", async () => {
  mocks.findMany.mockResolvedValue([message("submission-received", { to: "a@example.test", submissionId: "sub_1" })]);
  mocks.submissionFind.mockResolvedValue({ status: SubmissionStatus.WITHDRAWN, /* … */ });
  await expect(deliverOutboxBatch()).resolves.toEqual({ sent: 0, failed: 0 });
```

If you extended `OUTBOX_KINDS_ADDED_AFTER_1_0`, update the expectation in `tests/unit/outbox.test.ts` ("returns new-kind emails an older release failed as unknown to the queue, once"). `tests/unit/email-construction.test.ts` is where escaping tests for rendered emails live, `tests/unit/email-attendee-names.test.ts` covers names in email, and `tests/unit/outbox-worker.test.ts` and `tests/unit/email-send-rate.test.ts` cover the drain, the send rate and SMTP failures.

## Checklist

- [ ] Payload holds ids and an address; display data is read at send time
- [ ] `organisationId` recorded on the row (none for account email)
- [ ] `asXPayload` guard with bounded strings and token-shape checks
- [ ] Sender escapes values, cleans the subject, uses absolute links, greets with `greeting()`, sends text and HTML, passes `messageId`
- [ ] Delivery branch drops messages whose target state has changed, or whose recipient is no longer the registration's address
- [ ] Category added to `OUTBOX_KIND_CATEGORIES`; an opt-out kind has a `deliveryPreference` branch
- [ ] Capability payloads added to `containsCapability`
- [ ] Account-access kinds added to `ACCOUNT_OUTBOX_KINDS`; audience-wide sends added to `BULK_OUTBOX_KINDS`
- [ ] New kinds added to `OUTBOX_KINDS_ADDED_AFTER_1_1` and to the upgrade notes in `docs/production-operations.md`
- [ ] Enqueued inside the transaction; opt-in gates enforced on the server
- [ ] Unit tests for the guard, enqueue, delivery and drop paths
- [ ] Help article updated if organisers can see or control the email

## Verify

```bash
npx vitest run tests/unit/outbox.test.ts tests/unit/judging-outbox.test.ts tests/unit/email-construction.test.ts tests/unit/email-attendee-names.test.ts tests/unit/outbox-worker.test.ts
npm run test:unit
npx next typegen && npx tsc --noEmit
TEST_DATABASE_URL="postgresql://yuyu:yuyu_dev@localhost:5432/yuyu_test" npm run test:integration
```

To see a real message locally, configure SMTP to point at a local mail catcher (`docs/DEVELOPMENT.md`). Outside production, with no SMTP service or host configured, `getEmailTransport` returns no transporter and the senders log `[EMAIL MOCK] ...` and return. In production that case throws `EmailTransportUnavailableError` (`lib/email/transporter.ts`).
