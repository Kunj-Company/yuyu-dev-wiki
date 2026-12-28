# Unsubscribe and email preferences

Guests can stop the emails an organiser sends to an audience, and every such email carries one-click unsubscribe (RFC 8058), which Gmail and Yahoo require of bulk senders. Mail a person needs or asked for (tickets, account mail, links they requested) is never affected. Every outbox kind belongs to one **category**; the two opt-out categories get an unsubscribe header and footer link, and the worker checks opt-outs at delivery, so an opt-out made while a large broadcast drains stops the rest of it. Opt-outs are keyed by an HMAC of the address, never the address. This page covers roadmap item 1.2. Bounce and complaint suppressions, checked in the same place, are on [Bounces and complaints](/features/email-bounces).

## Key files

| Path | Role |
| --- | --- |
| `lib/email/categories.ts` | `OUTBOX_KIND_CATEGORIES` (every outbox kind and its category), `OPT_OUT_CATEGORIES`, `isOptOutKind`, `emailCategoryOf` |
| `lib/email/emailKey.ts` | `emailKey`, `normaliseEmailAddress`, `emailKeysConfigured`: the HMAC email key shared by preferences and suppressions |
| `lib/email/unsubscribeToken.ts` | `createUnsubscribeToken`, `readUnsubscribeToken`: the encrypted `u1.` token |
| `lib/email/unsubscribeLinks.ts` | `unsubscribeLinksFor` (headers and links for one message), `withUnsubscribeFooter`, `emailPreferencesPath`, `oneClickUnsubscribePath` |
| `lib/email/preferences.ts` | `deliveryPreference` (called by the outbox worker), `isOptedOut`, `optedOutAddresses` |
| `lib/core/emailPreferences.ts` | Opt out and resubscribe, the token page's view and changes, Account → Email preferences (`loadAccountEmailPreferences`, `changeAccountEmailPreferenceForUser`) |
| `app/api/email/unsubscribe/route.ts` | `POST` one-click unsubscribe, `GET` redirect to the preferences page |
| `app/email/preferences/[token]/page.tsx` | The preferences page behind every footer link |
| `app/account/email-preferences/` | Account → Email preferences |
| `app/actions/email-preferences.ts` | `changeEmailPreference` (token page), `changeAccountEmailPreference` (account tab) |
| `lib/core/attendanceCheck.ts`, `lib/eventDashboard/attendees.ts`, `lib/core/broadcasts.ts` | What organisers see: skipped counts, the guest marker and CSV column |

## How it works

### Categories

`lib/email/categories.ts` maps every outbox kind to exactly one category. `tests/unit/email-categories.test.ts` reads the kinds from the source (each `kind` next to an outbox insert and each delivery branch in `lib/outbox.ts`) and fails when one is missing, so a new email cannot ship without a category. It also fails when a kind in `BULK_OUTBOX_KINDS` is not opt-out-able.

| Category | Kinds | Opt out |
| --- | --- | --- |
| `essential` | Registration and tickets (`rsvp-confirmation`, `rsvp-status`, `registration-sign-in`, `group-booking`, `team-created`, `team-member-added`), receipts and links the person asked for (`submission-received`, `submission-link`, `proposal-*`, `feedback-certificate`, `follower-confirm`), account mail (`password-reset`, `email-verification`, `mfa-lockout-notice`, `collaborator-invite`, `account-deletion-scheduled`, `email-change-verification`, `email-changed-notice`, `guest-data-link`), notices to organisers (`crew-removed-notice`, `retention-notice`, `member-access-notice`), tests to the sender's own inbox (`event-broadcast-test`, `email-template-test`) and the sponsor and speaker portal mail | Never. No unsubscribe header or link |
| `event_messages` | `event-broadcast`, `event-invite`, `attendance-check`, `results-published`, `crew-shift-schedule`, `crew-shift-change` | Per event, or for the whole organisation |
| `org_announcements` | `follower-new-event` | Per organisation only. Opting out also ends following the organisation |

**Essential notices.** Yuyu has no system email for a cancelled or moved event; organisers announce those with a broadcast. On the broadcast confirmation step an organiser can tick **This is an essential notice** (only for a cancellation or a change of date, time or venue). The mark is stored on `EventBroadcast.essentialNotice`, recorded in the `EVENT_BROADCAST_QUEUED` audit row, shown in **Sent before**, and part of the send's idempotency check. The worker then delivers that broadcast as essential mail: to every recipient, opted out or not, without unsubscribe links. The kind stays `event-broadcast`. The mark starts unticked every time, is not saved in drafts, and the mobile API cannot set it.

### Data

`EmailPreference` (migration `20270201141800_email_preferences`) holds one opt-out per row: `emailKey`, `organisationId`, `eventId` (null for the whole organisation), `category` and `optedOutAt`. No row means subscribed.

- **`emailKey`** is HMAC-SHA256 of the normalised address under the `yuyu-email-key-v1` HKDF subkey of `MFA_ENCRYPTION_KEY`, 43 base64url characters. Normalising is trim, Unicode NFC and lower case only: plus tags and dots are kept, because `name+news@` may be a different mailbox and one person's opt-out must never silence another address. (Rate limits fold those spellings together through `lib/mailboxKey.ts`; preferences deliberately do not.)
- Two partial unique indexes, `EmailPreference_organisation_scope_key` (`eventId IS NULL`) and `EmailPreference_event_scope_key`, keep one row per scope, because NULLs never conflict in a plain unique index. A CHECK allows only the two opt-out categories and no event for `org_announcements`. Both foreign keys cascade.
- An organisation-wide row covers every event of that organisation; an event row covers that event only.
- Without `MFA_ENCRYPTION_KEY` a row says nothing about who opted out. **Rotating that key changes every email key**, so stored opt-outs stop matching and links already sent stop working.
- No row is written per email sent: the token in each email is the record.

### The unsubscribe token

`u1.` followed by base64url of a random IV, the AES-256-GCM ciphertext and its tag, under the `yuyu-email-unsubscribe-token-v1` HKDF subkey of `MFA_ENCRYPTION_KEY`. The plaintext holds the email key, organisation id, optional event id, a category code and the issue time. A token is authenticated (an altered token or one made with another instance's key is refused), reveals nothing, accepts only its canonical base64url spelling, is about 200 characters, and **never expires**: unsubscribing must always work, and a token only changes one address's preferences for one organisation. Every email gets a fresh token. Tokens are bearer values: never logged, audited or shown in errors.

### Headers and links

For a non-essential email the worker calls `unsubscribeLinksFor` and adds:

- `List-Unsubscribe: <https://…/api/email/unsubscribe?token=…>` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click`;
- a footer link to `/email/preferences/:token`: in every broadcast design's footer, through <code v-pre>{{unsubscribeUrl}}</code> in [organisation templates](/features/email-templates), or as Yuyu's own footer line, which `withUnsubscribeFooter` adds before `</body>` (and to the text part) whenever the email does not already carry its token.

Without an absolute `NEXT_PUBLIC_BASE_URL` (https, or http outside production) or without `MFA_ENCRYPTION_KEY`, mail goes out without the links rather than with a `localhost` one.

### One-click endpoint

`POST /api/email/unsubscribe`:

- No login, cookie or same-origin check: mail providers post from their own servers. The token (from `?token=`, a `token` form field or JSON property) is the only authorisation.
- Opts the token's recipient out of the token's scope, the event for event mail. The preferences page offers the organisation-wide choice.
- Idempotent: `200 { ok: true }` for every valid token whether or not anything changed (also when the organisation or event was deleted since), `400` with one message for anything else. Bodies over 4 KB are refused unread.
- Rate limited per client address in the `emailUnsubscribe` bucket (120 a minute, wide because providers share addresses), counted in memory when Redis is down so an outage never loses an unsubscribe. `proxy.ts` does the same for this path in the global bucket.
- `GET` never changes anything (link scanners open links). It answers `303` to `/email/preferences/:token`.
- Not audited: the actor is an anonymous recipient.

### Enforcement at delivery

`deliveryPreference` (`lib/email/preferences.ts`), called by `deliverOutboxBatchWithCount`, decides for each opt-out-able message. Suppressions are checked first ([Bounces and complaints](/features/email-bounces#enforcement)), then opt-outs:

- `event-broadcast`: an opted-out recipient is dropped and counted in `EventBroadcast.skippedCount`, in the transaction that removes the message. A broadcast marked as an essential notice goes to everyone.
- `attendance-check`, `results-published`, `event-invite`, `crew-shift-schedule`, `crew-shift-change`: the message is dropped, neither sent nor failed. An invitation finds its event by the `eventId` stored in its payload; one whose event cannot be found is dropped rather than sent with an organisation-wide unsubscribe.
- Essential kinds never look at preferences.

"Are you still coming?" sends and reminders also leave opted-out guests out when they are queued: no `AttendanceCheck` row is made for them, so they never count as asked. The worker still checks again at delivery.

### Choices people can make

Both screens offer two scopes (`lib/core/emailPreferences.ts`):

- **This event**: an event row for the token's category.
- **All emails from the organisation**: one organisation-wide row for every opt-out category, written in one statement. **Unsubscribe from all** also deletes the person's follow of the organisation in the same transaction. Subscribing again removes the organisation-wide rows only (never event rows, and not the ended follow; both screens say so).

The organisation's state is `subscribed`, `stopped` or `partial` (only some categories); a partial state offers both buttons. While the organisation is stopped, an event's switch shows as stopped by it.

### The preferences page

`/email/preferences/:token`, the footer link of every non-essential email:

- **No sign-in.** The token is the only credential.
- **Read-only until a button is pressed.** Opening the page (or a scanner opening it) records nothing.
- Shows names only (the organisation and, for event mail, the event title), never the address, key or ids. A malformed token, one this instance did not issue, or one whose organisation was deleted is a plain 404.
- `force-dynamic`, `private, no-store` (`proxy.ts`), `Referrer-Policy: no-referrer` (`next.config.ts`), `noindex`, and `/email/` is disallowed in `robots.txt`. `email` is a reserved organisation slug (`lib/reservedSlugs.ts`).
- Changes go through `changeEmailPreference` with a strict Zod schema (`scope: "event" | "organisation"`, `subscribed: boolean`), rate limited in the `emailPreferences` bucket (30 a minute) per client address and per link, in memory when Redis is down. Not audited.

### Account → Email preferences

`/account/email-preferences` shows the signed-in person's **verified** address only: the organisations of events they registered for (by `RSVP.userId`, never an email match) and of any opt-out already recorded, each with its organisation switch and event switches. It reads at most the latest 500 registrations and 1,000 opt-outs, with a note when there are more. An unverified address shows and changes nothing, because it may belong to someone else. Stopping needs a link to the organisation (a registration there, or an existing opt-out); unknown, foreign and mismatched ids get the same refusal. Same rate limit as the page, per address and per account; not audited.

### What organisers see

Organisers learn that a guest unsubscribed, never a token or key, and cannot subscribe anyone again:

- **Broadcast confirmation**: `countBroadcastRecipientsForUser` also returns `unsubscribed`, and the step says how many will be skipped (or, for an essential notice, that they are included). The mobile count keeps its contract (`count` only).
- **Guests · People**: an "Unsubscribed from event emails" chip (`emailUnsubscribed`, one indexed lookup per page). One-off events only.
- **Attendee CSV**: a last column, "Unsubscribed from event emails", looked up once per 500-row batch.
- **Attendance confirmation card**: "Newly confirmed, not asked" leaves out unsubscribed guests and says how many (`notAskedUnsubscribed`).

### Personal data

Opt-outs appear in the personal data export (`emailPreferences`, for the verified address, never the key). They **survive account deletion**, because they are keyed by an HMAC of the address, so the person does not start receiving the emails again. They have no retention period: a row lasts until the person resubscribes or the organisation or event is deleted. See [Personal data registry](/features/personal-data).

## Invariants

- **Every outbox kind has a category** in `OUTBOX_KIND_CATEGORIES`, in the change that queues it. Audience-wide kinds (`BULK_OUTBOX_KINDS`) must be opt-out-able.
- **Check preferences at delivery, not only at enqueue**, through `deliveryPreference`. Essential kinds never check.
- **Never store or show the address.** Preferences are keyed by `emailKey`; organisers see counts and markers only.
- **Never change anything on `GET`.** Both the one-click route and the preferences page change state only on an explicit `POST` or button.
- **An unsubscribe must never be lost**: the two buckets count in memory when Redis is down, and the endpoint answers success for every valid token.
- **Never rotate `MFA_ENCRYPTION_KEY` without a re-keying plan**: email keys, unsubscribe tokens and every stored opt-out depend on it.

## Making changes

- **New email kind**: add it to `OUTBOX_KIND_CATEGORIES` (see [Add an email](/guides/add-an-email)). An audience send is `event_messages` and needs a branch in `deliveryPreference` that finds its event.
- **New opt-out category**: add it to `OPT_OUT_CATEGORIES` and the `EmailPreference` CHECK in a migration, and decide whether it is organisation-wide only (`ORGANISATION_WIDE_CATEGORIES`).
- **New place that shows opt-outs to organisers**: use `optedOutAddresses` in batches, never per row.

## Testing

| File | Covers |
| --- | --- |
| `tests/unit/email-categories.test.ts` | Every kind has a category; bulk kinds are opt-out-able |
| `tests/unit/email-unsubscribe-token.test.ts`, `email-unsubscribe-route.test.ts` | Token format, canonical spelling, the one-click route |
| `tests/unit/email-unsubscribe-senders.test.ts`, `email-unsubscribe-templates.test.ts`, `outbox-email-preferences.test.ts` | Headers and footer links per sender, the template value, enforcement in the worker |
| `tests/unit/email-preferences-page.test.ts` | Page protections and the action schema |
| `tests/integration/email-preferences.db.test.ts`, `email-preferences-ui.db.test.ts` | Scopes, partial states, follower ending, organiser counts and markers, the account tab |
| `tests/e2e/email-preferences.spec.ts`, `email-unsubscribe.spec.ts` | The page and one-click flow in a browser |

## Further reading

- [docs/EMAIL_PREFERENCES.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/EMAIL_PREFERENCES.md)
- [Email and broadcasts](/features/email-and-broadcasts), [Bounces and complaints](/features/email-bounces), [Organisation email templates](/features/email-templates)
