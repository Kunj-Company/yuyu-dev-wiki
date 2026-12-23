# Registration and RSVP

An `RSVP` row is a person's registration for a one-off event (`eventId`) or a series occurrence (`eventInstanceId`). This module decides whether someone gets a place, a waitlist spot or a pending request, keeps capacity exact under concurrency, holds one person to one registration per event, validates custom form answers, and handles organiser transitions, cancellation, undo and the manual "Are you still coming?" check. Almost every bug here is a race or a bypassed lock, so the [Invariants](#invariants) section is the part to read before you change anything. Events in an [event group](/features/event-groups) take registrations only through the group's own booking flow; this page covers everything else.

## Key files

| Path | Role |
| --- | --- |
| `lib/rsvpCore.ts` | `submitRsvpCore` (public and mobile), `submitManualGuestRsvpCore` (organiser add), `reserveRsvp` (the locked insert), `decideRsvpStatus`, `findPersonRegistrationTx`, `validateAndNormalizeAnswers` |
| `lib/rsvpPublicResult.ts` | `publicRsvpResult`: the only fields a public registration answer may carry |
| `lib/rsvpCapacity.ts` | `confirmRsvpWithinCapacity` (approve, promote, re-accept), `hasCapacityToRestoreConfirmedRsvp` (undo), display counts |
| `lib/eventPlaces.ts` | `promoteOldestWaitlistedTx` (automatic promotion), the online share of "registration and walk-in" events |
| `lib/teamUnits.ts` | `takesCapacity`, `countConfirmedForCapacity`, `countConfirmedUnits`, `promoteOldestWaitlistedUnit` |
| `lib/transactionBusy.ts` | `CAPACITY_TRANSACTION_OPTIONS`, `REGISTRATION_BUSY_MESSAGE` |
| `lib/core/rsvpLifecycle.ts` | `approveRsvpForUser`, `rejectRsvpForUser`, `promoteFromWaitlistForUser`, `reacceptRsvpForUser` |
| `lib/core/rsvpAdmin.ts` | `addManualRsvpForUser`, `updateRsvpRegistrationForUser`, `deleteRsvpForUser`, `restoreRsvpForUser` |
| `lib/core/rsvpCancel.ts` | `cancelRsvpForUser` (attendee self-cancel by session or ticket token) |
| `lib/core/attendanceCheck.ts` | Attendance confirmation: send, remind, share link, reply, release |
| `lib/attendanceCheck.ts`, `lib/attendanceToken.ts` | Pure rules (recipients, 12 h reminder, closed reasons) and the 256-bit token |
| `lib/registrationFields.ts` | Field types, `fieldSettingsSchema`, `generateFieldKey`, `visibleFieldKeys` (show-only-if logic) |
| `lib/registrationCutoff.ts`, `lib/core/registrationWindow.ts` | `isRegistrationClosed`; mobile close/reopen sign-ups and `registrationClosedReason` |
| `lib/boundedBody.ts`, `lib/sameOriginGuard.ts` | Body size cap before parsing; same-origin and JSON checks for cookie route handlers |
| `lib/recurrence.ts` | Series repeat rules: `isSupportedRecurrenceRule`, `materializeInstances` |
| `app/api/rsvp/route.ts` | Public `POST /api/rsvp` (web form and embed) |
| `app/actions/rsvp*.ts`, `registration-form.ts`, `attendance-check.ts`, `guest-list.ts`, `invites.ts` | Thin Server Action wrappers |
| `components/rsvp/RsvpForm.tsx` | Registration form, including the guest's "Check your email." step |
| `lib/attendeeListQuery.ts` | Guests · People filters and keyset paging |
| `app/attend/[token]/page.tsx` | Guest's attendance reply form |

## How it works

### Entry points

| Surface | Path into the core |
| --- | --- |
| Public form and embed | `POST /api/rsvp` → `submitRsvpCore(body, { userId, team })` |
| Mobile app | `POST /api/mobile/v1/rsvp` → `submitRsvpCore(body, { userId })` (no team intent) |
| Organiser manual add | `addManualRsvp` → `addManualRsvpForUser` → `submitManualGuestRsvpCore` |
| Team create/join | `submitRsvpCore` with a `team` intent, plus `lib/core/teams.ts` (see [Teams](/features/teams)) |
| Crew | `lib/core/crew.ts` (see [Crew](/features/crew)) |
| Event-group booking | `bookGroupPasses` in `lib/core/groupPasses.ts` (see [Event groups](/features/event-groups)); every path above refuses a grouped event with `PASS_REQUIRED` |

`POST /api/rsvp` works in this order:

1. `refuseCrossSiteJsonMutation` (`lib/sameOriginGuard.ts`): the handler acts on the session cookie, so a request another site started is refused (403 when `Sec-Fetch-Site` is present and not `same-origin`, or `Origin` differs from the configured public origin), and the body must be declared `application/json` (415). Native clients send no `Origin` and pass.
2. `readBoundedJson` reads at most 256 KiB (`MAX_RSVP_BODY_BYTES`), refusing a larger declared `Content-Length` or stopping a chunked body as soon as it passes the limit (413), before any rate-limit counter or session lookup.
3. `registrationRateLimit`: `rsvpIp` (100 a minute per client address, generous because schools and venues share one IP), `rsvpEmail` (10 a minute per mailbox, with `+tags` and Gmail dots ignored by `mailboxKey`), and, for a typed guest email, `rsvpIpDaily` (1,000 a day per address). A 429 carries `Retry-After`. The same limits apply to the mobile RSVP route, the crew link and event-group bookings.
4. It parses the optional `team` intent with `teamRegistrationIntentSchema` and calls the core. `PASS_REQUIRED` is a 409; other refusals are 400.
5. A success is passed through `publicRsvpResult` and sent with `Cache-Control: no-store`.

A registration is either a signed-in user (`userId`) or a guest (`guestName`, `guestEmail`). `attendeeKey` is `user:<id>`, `guest:<normalised email>`, or `pass:<passId>` for event-group passes. Partial unique indexes on `(eventId, attendeeKey)` and `(eventInstanceId, attendeeKey)` are the final duplicate guard.

### One person, one registration

The account key and the guest key never meet in the unique index, so `reserveRsvp` also calls `findPersonRegistrationTx` **under the event (or series date) row lock**. It matches either key: an RSVP with `attendeeKey` `guest:<email>`, a guest email equal to it (any case), an account whose email matches, or the same `userId`. Pass registrations (`passId` set) are exempt, because one booking contact registers several people. What happens on a match depends on the caller (`onDuplicate`):

- **Signed-in callers and organisers** (`"refuse"`): `DuplicateRegistrationError`, answered "You have already RSVP’d for this event." (signed in) or "This email is already registered for this event." (manual add).
- **The signed-out guest form** (`"answer-as-new"`): see the next section.

The same lookup guards a team leader's add (`addTeamMemberByLeader`), an organiser's guest edit (`updateRsvpRegistrationForUser`, excluding the row being edited) and a crew member's email change. Existing duplicates from before this rule are not merged; Yuyu's `docs/production-operations.md` has a read-only query to list them.

### What a guest is told

Anyone can type any address into the guest form, so the answer must neither hand over someone else's ticket nor reveal whether an address is registered.

- `publicRsvpResult` returns only `{ status, ticketToken, teamId }` (plus `emailDelayed`), never the registration total, even when the organiser shows counts. For a signed-out guest `ticketToken` and `teamId` are always `null`: the ticket goes only to the email address. Signed-in callers still get their own ticket.
- A new address, an address already registered (any case) and an address that belongs to an account all get the **same answer**, with the status a new registration would get. For the latter two no registration is made: an existing registration is emailed its ticket again (nothing for a declined one), and an account's address gets a `registration-sign-in` notice ("sign in to register", no capability). These notices are limited by `registrationNotice` to one per address and event every 15 minutes, silently.
- The web form then shows **"Check your email."** with "We’ve emailed the next step to" followed by the address instead of ticket buttons, and the dialog stays open to show it. Mobile guests get `rsvpId: ""` and `ticketToken: null` (see [Mobile API](/api/mobile-api)).
- When more than 300 guests (`GUEST_CONFIRMATIONS_PER_EVENT_PER_HOUR`) sign themselves up for one event within an hour, further confirmation emails are spread out over time (each still due by 30 minutes before the event starts). Once the delay would exceed a minute (a little over 300 guests), the answer carries `emailDelayed`, the same for every address, so the form says it may take a while. Registrations made this way are marked `guestSelfSignUp`.
- An invite-only event, or a series date, that the caller can't see gets the generic "This event is not open for RSVP." ("Event not found." for a series date); only organisation members and the event's co-organisers get the invite-only explanation (`mayKnowInviteOnlyTarget`).

### Status decision

```ts
// lib/rsvpCore.ts
export function decideRsvpStatus(params: {
  capacity: number | null;
  confirmedCount: number;
  privacyType: EventPrivacyType;
  waitlistWaiting?: boolean;
}): RsvpStatus {
  const { capacity, confirmedCount, privacyType } = params;
  const full = capacity != null && (confirmedCount >= capacity || params.waitlistWaiting === true);

  if (privacyType === EventPrivacyType.APPROVAL_REQUIRED) {
    return RsvpStatus.PENDING_APPROVAL;
  }
  if (full) {
    return RsvpStatus.WAITLISTED;
  }
  return RsvpStatus.CONFIRMED;
}
```

**Newcomers queue behind the waitlist.** `waitlistWaiting` is true when the event (or date) has a place limit and at least one capacity-taking `WAITLISTED` registration. Promotion after an organiser deletes a registration or raises the capacity is manual, so without this rule the next sign-up would take the freed place ahead of people already waiting. It applies to solo sign-ups, new teams and organiser manual adds; approval events still go to `PENDING_APPROVAL`, and team joins keep the team's status. Removing the limit lets everyone in. The trade-off: an organiser who "parks" a waitlist also queues newcomers until they promote.

`RsvpStatus` has four values: `CONFIRMED`, `WAITLISTED`, `PENDING_APPROVAL`, `REJECTED`. There is no cancelled status: cancelling or removing a registration **deletes the row**.

```mermaid
stateDiagram-v2
  [*] --> PENDING_APPROVAL: approval-required event
  [*] --> CONFIRMED: room available, nobody waiting
  [*] --> WAITLISTED: full, or others already waiting
  PENDING_APPROVAL --> CONFIRMED: approve, refused when full
  PENDING_APPROVAL --> REJECTED: reject
  WAITLISTED --> CONFIRMED: promote or auto-promotion
  WAITLISTED --> REJECTED: reject
  REJECTED --> CONFIRMED: re-accept with room
  REJECTED --> WAITLISTED: re-accept when full
  CONFIRMED --> [*]: cancel or remove, row deleted
```

A `REJECTED` registration can only be removed by an organiser; its holder can no longer cancel it (see [Cancellation](#cancellation-and-auto-promotion)).

### The capacity transaction: `reserveRsvp`

1. `SELECT "id" FROM "Event" WHERE "id" = $1 FOR UPDATE` (for an occurrence: `FOR UPDATE OF s, i` on the series and instance rows).
2. Re-read capacity, privacy, status, end time, cutoffs, team settings, `eventGroupId` and `page.isPublished` **under the lock**. A grouped event throws `RegistrationRuleError` with code `PASS_REQUIRED`, naming the group page only once the group is published.
3. Unless `enforceOpen === false` (organiser manual add only), throw `RsvpTargetClosedError` when the event is not `PUBLISHED`, the page is not released, the event has ended or `isRegistrationClosed` is true.
4. `findPersonRegistrationTx` for the person, and whether anyone is waiting (`waitlistWaiting`).
5. Count: individual events count `CONFIRMED` RSVPs with `...takesCapacity` (crew excluded); `TEAM` events use `countConfirmedUnits`.
6. `decideRsvpStatus`. A duplicate is refused or answered as new here, after the status is known, so the guest answer matches what a new registration would get. Otherwise create the RSVP, enqueue `rsvp-confirmation` through the outbox, and run `afterCreate` (answers, user name) in the same transaction.
7. After commit, `emitWebhookEvent({ type: "registration.created" })`, only when a row was created.

The transaction uses `CAPACITY_TRANSACTION_OPTIONS` (`maxWait` 10 s, `timeout` 15 s). A burst that can't get a pool connection or finish in time (Prisma `P2028`/`P2034`) becomes "Registration is busy right now. Nothing was saved, so please try again in a moment." rather than a server error.

`submitRsvpCore` performs the same open checks before the transaction for a fast refusal, plus the `INVITE_ONLY` allowlist check (an `EventInvite` row for the attendee's email) and answer validation, but the authoritative check is the one under the lock.

### Series occurrences

Occurrences are `EventInstance` rows created by `materializeInstances` (`lib/recurrence.ts`), and register through the same core with `eventInstanceId`. Repeat rules are limited before anything is expanded: `isSupportedRecurrenceRule` accepts only `FREQ=DAILY|WEEKLY|MONTHLY|YEARLY` with `INTERVAL`, `COUNT` (at most 500), `UNTIL`, `BYDAY`, `BYMONTHDAY`, `BYMONTH`, `BYSETPOS` and `WKST`, each once and in range. Expansion stops after 50,000 periods or 250 ms, and occurrences are expanded in the series' wall-clock time, so they keep their local time across daylight-saving changes. A rule that produces no dates is refused with a field error.

### Organiser transitions

All organiser actions resolve the caller with `canManageRegistrationsFor` (owner/admin or the `MANAGE_REGISTRATIONS` grant on the event or series) and re-scope the RSVP to the event and organisation.

| Action | Core | Locking and outcome |
| --- | --- | --- |
| Approve | `approveRsvpForUser` → `confirmRsvpWithinCapacity({ expectedStatuses: [PENDING_APPROVAL], requireOpen: true })` | Returns `"full"` when at capacity; the request stays pending |
| Promote | `promoteFromWaitlistForUser` → `confirmRsvpWithinCapacity` | Only `WAITLISTED` |
| Re-accept | `reacceptRsvpForUser` → `confirmRsvpWithinCapacity({ expectedStatuses: [REJECTED], whenFull: "waitlist" })` | Confirmed with room, else waitlisted; audited `RSVP_REACCEPTED` |
| Reject | `rejectRsvpForUser` | Conditional `updateMany` from `PENDING_APPROVAL` or `WAITLISTED` |
| Remove | `deleteRsvpForUser` | Locks the event, writes an `RsvpDeletionUndo` snapshot (5-minute TTL), deletes; on team events settles the team and promotes the oldest waitlisted unit if one was freed; emits `registration.status_changed` with status `REMOVED` |
| Undo remove | `restoreRsvpForUser` | Restores a confirmed RSVP only if `hasCapacityToRestoreConfirmedRsvp` passes under the lock; on a grouped event, only onto the same pass |
| Manual add | `addManualRsvpForUser` → `submitManualGuestRsvpCore` | `enforceOpen: false`; refuses a duplicate person and a grouped event |

`confirmRsvpWithinCapacity` locks the event (or series and instance), counts, and flips the status with `updateMany({ where: { id, status: { in: expectedStatuses } } })`. A concurrent change makes the update hit zero rows and the result is `"changed"`. On team events it adds `teamId: null` to the guard, and every lifecycle core refuses team members with code `TEAM_MEMBER`: teams move as a whole (see [Teams](/features/teams)). On a grouped "registration and walk-in" event, staff confirmations stop at the online share, so places held for walk-ins stay for the door ("Event is still at capacity, or only places held for walk-ins are left.").

### Cancellation and auto-promotion

`cancelRsvpForUser` accepts the signed-in owner or the ticket token (by token, rate limited with the `rsvp` bucket). It refuses crew tickets, then locks the event (or instance) and, under the lock, refuses:

- anyone already checked in;
- a **declined** (`REJECTED`) registration, for every caller (ticket page, mobile, team leave, group-pass manage link): "This registration was declined by the organiser, so it can't be cancelled here." Deleting it would erase the decision and free the person's key to register again; organisers remove it from Guests if they want;
- a pass's main entry that an activity on the same date still needs (event groups);
- once judging has started, removing an entry whose project is in the competition (`competitionRecordRemovalRefusalTx`, see [Hackathon judging](/features/hackathon-judging#submissions-lock-when-judging-opens)).

It then deletes the RSVP and:

- on a `TEAM` event, calls `settleTeamAfterMemberLeft` (leader handover or empty-team deletion) and, if a confirmed unit was freed, `promoteOldestWaitlistedUnit`;
- otherwise, if the cancelled RSVP was `CONFIRMED`, calls `promoteOldestWaitlistedTx`, which promotes the oldest `WAITLISTED` RSVP with a conditional update and queues its status email, unless the event is `APPROVAL_REQUIRED`, the event is (after a door override) still at or over capacity, or the online share of a "registration and walk-in" event is used up.

Webhooks (`registration.status_changed` for the promoted RSVP, team webhooks) are emitted after commit.

### Custom registration forms

`EventRegistrationForm` → `EventRegistrationField` → `RsvpAnswer`. Form edits require owner/admin (`requireOrgRole(organisationSlug, "ADMIN")` in `app/actions/registration-form.ts`), and a grouped event can't gain its own questions. Field types are the `RegistrationFieldType` enum: `TEXT`, `TEXTAREA`, `EMAIL`, `PHONE`, `SELECT`, `MULTI_SELECT`, `RADIO`, `CHECKBOX`, `NUMBER`, `DATE`. Per-field `settings` JSON is validated by `fieldSettingsSchema` (length, number and date limits, max selections, "Other", show-only-if logic). Keys come from `generateFieldKey(label, taken)` and are never shown.

`validateAndNormalizeAnswers({ fields, answers })` runs on the server against the **current** field definitions. It computes `visibleFieldKeys` first and drops answers to questions hidden by logic, then enforces required fields, options and limits.

### Attendance confirmation

A manual, owner/admin-only "Are you still coming?" email for one-off events. **Nothing sends it automatically**: there is no schedule and the outbox worker never creates a question. It isn't available for events in a group.

```mermaid
sequenceDiagram
  participant O as Owner or admin
  participant C as lib/core/attendanceCheck.ts
  participant DB as PostgreSQL
  participant OB as Outbox
  participant G as Guest
  O->>C: sendAttendanceChecksForUser
  C->>DB: lock Event row, re-check start time and status
  C->>DB: createMany AttendanceCheck rows with skipDuplicates
  C->>OB: one attendance-check email per inserted row
  OB->>G: Yes and No links to /attend/token
  G->>C: respondToAttendanceCheck
  C->>DB: updateMany where tokenHash still current
  alt release on decline and answer is No
    C->>C: cancelRsvpForUser frees the place
  end
```

- Recipients: `{ eventId, status: CONFIRMED, isCrew: false, attendanceCheck: { is: null } }` (`unaskedWhere`). `AttendanceCheck.rsvpId` is unique, so a double send never asks anyone twice.
- Tokens: 32 random bytes, base64url; only the SHA-256 digest (`tokenHash`) is stored. Reminders (at most every 12 h per guest) and hand-shared links rotate the token, so older links 404.
- A No with `Event.attendanceCheckReleaseOnDecline` on goes through `cancelRsvpForUser`, so capacity, promotion and team rules apply unchanged. A checked-in guest keeps their place.
- Rate limits: `attendanceCheckSend` 10/h, `attendanceCheckLink` 60 per 10 min, `attendanceCheckReply` 10/min. Audits: `ATTENDANCE_CHECK_SENT`, `_REMINDED`, `_SETTINGS_UPDATED`, `_LINK_SHARED`, `_RELEASED`, never with the token.

### Guest lists and exports

Guests · People pages on the server with keyset cursors (`lib/attendeeListQuery.ts`, page size 50). Filters (`status`, `kind`, `team`, `attendance`, `q`, and `day` and `answer` where they apply) are allow-listed and live in the URL. CSV and email exports under `app/api/exports/events/[eventId]/attendees` and `attendee-emails` stream exactly the current filter.

## Invariants

- **Every capacity change takes the `Event` row lock first.** `reserveRsvp`, `confirmRsvpWithinCapacity`, `hasCapacityToRestoreConfirmedRsvp`, cancel, delete, restore, the capacity check in `updateEvent`, every team mutation, crew conversion and walk-in admission all `SELECT ... FOR UPDATE` the event (or series and instance); event-group bookings take `FOR NO KEY UPDATE`, which still excludes them. A new path that changes who holds a place must do the same, then re-read state under the lock. Covered by `tests/integration/rsvpCapacity.db.test.ts` and `rsvp-lifecycle.db.test.ts` (final-slot races).
- **One person, one registration.** Check `findPersonRegistrationTx` under the lock in any new registration path (pass registrations excepted). The unique `attendeeKey` indexes only catch the same key.
- **Public answers are named fields only.** Return through `publicRsvpResult`: no totals, and no ticket or team id for a signed-out guest. A new, registered and account address must get the same answer.
- **Newcomers never jump the waitlist.** Pass `waitlistWaiting` to `decideRsvpStatus` in every new sign-up path on a limited event.
- **Declined stays declined.** Holders can't cancel a `REJECTED` registration; only organisers remove it.
- **Crew never count against capacity.** Spread `takesCapacity` (`{ isCrew: false }`) into every count compared with `Event.capacity`, or use `countConfirmedForCapacity`.
- **Team events count units.** Use `countConfirmedForCapacity(tx, eventId, registrationMode)`, not a raw RSVP count.
- **Status flips are conditional.** Always `updateMany` with the expected previous status; treat zero rows as "changed by someone else".
- **Registration needs the publication switch.** Under the lock: `PUBLISHED`, released page, not ended, cutoff not passed, not grouped. Only the organiser manual add passes `enforceOpen: false`, and it still refuses grouped events.
- **Bounded, same-origin bodies.** Public JSON route handlers read through `readBoundedJson` before rate limiting, and cookie route handlers call `refuseCrossSiteJsonMutation` first.
- **Answers are validated server-side against current fields.** Never trust client-side logic for hidden questions.
- **Side effects after commit.** Emails go through the outbox inside the transaction; webhooks are emitted after it. Never wait for SMTP on the request path.
- **Attendance confirmation is never automatic.** Do not add a scheduled send; `tests/integration/attendance-check.db.test.ts` asserts scheduler ticks create nothing.

## Making changes

**Add a new organiser transition** (for example a bulk action)

1. Put the rule in `lib/core/rsvpLifecycle.ts` (or `rsvpAdmin.ts`) as a `...ForUser(actorUserId, input)` function so the mobile API can reuse it.
2. Gate with `canManageRegistrationsFor`, re-scope ids, refuse team members with `TEAM_MEMBER`.
3. Do the change through `confirmRsvpWithinCapacity` or your own locked transaction with a conditional `updateMany`.
4. Queue emails with the outbox helpers in the transaction, record an audit event, emit webhooks after commit.
5. Add a thin wrapper in `app/actions/rsvp-lifecycle.ts`. Test in `tests/integration/` against a real database. See [Add a server action](/guides/add-a-server-action).

**Add a new public registration surface**: refuse cross-site requests and oversized bodies first, apply `registrationRateLimit`, call `submitRsvpCore` (which brings the lock, `PASS_REQUIRED`, the person rule and the waitlist rule), and return `publicRsvpResult`.

**Add a registration field type**: extend `RegistrationFieldType` (migration plus rollback note), add its `FieldTypeMeta` in `lib/registrationFields.ts`, handle it in `settingsForType` and `validateAndNormalizeAnswers`, and add cases to `tests/unit/registration-answers.test.ts` and `registration-fields.test.ts`.

**Change what counts as "full"**: change `countConfirmedForCapacity` / `countConfirmedUnits` only, so every caller stays consistent, then run the capacity integration suites.

## Testing

| Test | Covers |
| --- | --- |
| `tests/unit/rsvpCapacity.test.ts`, `rsvp-status.test.ts`, `rsvp-route.test.ts`, `rsvp-reaccept.test.ts` | Status decision, route limits, no total and no guest ticket in the answer, re-accept |
| `tests/unit/bounded-body.test.ts`, `same-origin-guard.test.ts`, `recurrence-safety.test.ts` | Body caps (declared and chunked), cross-site refusals, repeat-rule limits |
| `tests/unit/registration-answers.test.ts`, `registration-fields.test.ts`, `registration-form-builder.test.ts`, `registrationCutoff.test.ts`, `registration-window.test.ts` | Forms, logic, cutoffs |
| `tests/unit/attendance-check.test.ts`, `attendance-guest-list.test.ts`, `attend-page.test.ts` | Attendance confirmation |
| `tests/unit/guest-list.test.ts`, `guest-paging.test.ts` | Guests · People |
| `tests/integration/rsvpCapacity.db.test.ts`, `rsvp-lifecycle.db.test.ts`, `rsvp-reaccept.db.test.ts` | No overselling, races, per-occurrence capacity |
| `tests/integration/rsvp-registration-integrity.db.test.ts`, `rsvp-hidden-event.db.test.ts` | One person one registration, identical guest answers, declined guests, waitlist order, manual add; hidden and invite-only events |
| `tests/integration/attendance-check.db.test.ts`, `attendance-check-card.db.test.ts`, `guest-pagination.db.test.ts` | Attendance flow, paging |
| `tests/e2e/guest-reaccept.spec.ts`, `attendance-confirmation.spec.ts`, `pagination.spec.ts` | Browser flows |

```bash
npx vitest run tests/unit/rsvpCapacity.test.ts tests/unit/rsvp-route.test.ts tests/unit/registration-answers.test.ts
npm run test:integration -- tests/integration/rsvpCapacity.db.test.ts tests/integration/rsvp-lifecycle.db.test.ts tests/integration/rsvp-registration-integrity.db.test.ts
npx playwright test tests/e2e/guest-reaccept.spec.ts
```

## Further reading

- [FEATURES.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/FEATURES.md) (registration and attendance confirmation sections) and [SECURITY.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/SECURITY.md) (registration limits and the guest answer)
- [Mutation cores](/architecture/mutation-cores) for the `...ForUser` pattern
- [Background jobs](/architecture/background-jobs) for the outbox
- [Teams](/features/teams), [Crew](/features/crew), [Tickets and check-in](/features/tickets-and-check-in), [Event groups](/features/event-groups)
- [Webhooks](/api/webhooks) for `registration.*` events
