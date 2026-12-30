# Registration and RSVP

An `RSVP` row is a person's registration for a one-off event (`eventId`) or a series occurrence (`eventInstanceId`). This module decides whether someone gets a place, a waitlist spot or a pending request, keeps capacity exact under concurrency, holds one person to one registration per event, validates custom form answers, and handles organiser transitions, cancellation, undo and the manual "Are you still coming?" check. Almost every bug here is a race or a bypassed lock, so the [Invariants](#invariants) section is the part to read before you change anything. Events in an [event group](/features/event-groups) take registrations only through the group's own booking flow; this page covers everything else.

## Key files

| Path | Role |
| --- | --- |
| `lib/rsvpCore.ts` | `submitRsvpCore` (public and mobile), `submitManualGuestRsvpCore` (organiser add), `reserveRsvp` (the locked insert), `decideRsvpStatus`, `findPersonRegistrationTx`, `validateAndNormalizeAnswers` |
| `lib/rsvpPublicResult.ts` | `publicRsvpResult`: the only fields a public registration answer may carry |
| `lib/rsvpCapacity.ts` | `confirmRsvpWithinCapacity` (approve, promote, re-accept), `hasCapacityToRestoreConfirmedRsvp` (undo), display counts |
| `lib/eventPlaces.ts` | `promoteWaitlistedTx` (automatic promotion, one family at a time), `notifyFamilyStatusTx`, the online share of "registration and walk-in" events |
| `lib/childRegistration.ts`, `lib/familyUnits.ts` | Registering children: child keys, name and place checks, the form's text; families as one unit (`familyMembersTx`, `dependentChildrenTx`, `waitingFamiliesTx`) |
| `lib/phone.ts`, `lib/phoneCountries.ts`, `lib/phoneInput.ts` | Phone validation shared by the browser and every core, the country list and the input helpers |
| `lib/registrationKinds.ts` | `takesCapacity`, `guestRegistration` and `isIssuedTicket`: crew tickets, sponsor staff passes and speaker tickets never take a place and never go through guest flows |
| `lib/teamUnits.ts` | `countConfirmedForCapacity`, `countConfirmedUnits`, `promoteOldestWaitlistedUnit`; re-exports `takesCapacity` |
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
| `components/rsvp/RsvpForm.tsx`, `ChildrenFields.tsx`, `PhoneNumberInput.tsx` | Registration form, including the guest's "Check your email." step, the children fields and the country-code picker |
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
3. `registrationRateLimit`: `rsvpIp` (100 a minute per client address, generous because schools and venues share one IP), `rsvpEmail` (10 a minute per mailbox, with `+tags` and Gmail dots ignored by `mailboxKey`), and, for a typed guest email, `rsvpIpDaily` (1,000 a day per address) and the mailbox's longer caps, `rsvpEmailHourly` (60 an hour) and `rsvpEmailDaily` (120 a day). The checks run in this order, each reached only when the one before allowed the request: the address per minute, the requester's own longer cap (`rsvpIpDaily`), the mailbox per minute, then the mailbox's hour and day, which a request only reads (`hasRateLimitRoom`). Those two are counted by `recordGuestConfirmation` when a sign-up actually queued an email to the typed address (a new ticket, or the notice to an address already registered or belonging to an account), so a refused or invalid request never uses up a mailbox's allowance. A 429 carries `Retry-After`; the three mailbox refusals (minute, hour, day) share one message and a fixed `Retry-After` of 15 minutes, so the answer never says which window was hit. Signed-in sign-ups, manage tokens and organiser adds are not counted against the mailbox caps. The same limits apply to the mobile RSVP route, the crew link, event-group bookings and a team leader adding a member; [door registration](/features/walk-ins#door-registration-qr) has its own. The per-email limit keys of account sign-up, the verification resend, password reset, speaker proposals and event-group manage-link emails use the same mailbox form (`lib/mailboxKey.ts`) for the key only: the address is stored and mailed as typed.
4. It parses the optional `team` intent with `teamRegistrationIntentSchema` and the optional `children` with `childRegistrationSchema`, and calls the core. `PASS_REQUIRED` is a 409; other refusals are 400.
5. A success is passed through `publicRsvpResult` and sent with `Cache-Control: no-store`.
6. **Page visit credit.** The public form also sends `visit`, how the browser tab's visit to the event began (the referring host name and utm values the page beacon kept in `sessionStorage`). When it parses and the request created a new registration for a one-off event, the route calls `recordRegistrationSource` in `after()`, which normalises the source again and adds one registration to it in the page visit counters. It is best effort and never changes the answer; a series date, a malformed value or an already-registered address credits nothing. See [Analytics](/features/analytics#short-link-visits-and-sign-up-credit).
7. **Registration form counts.** The form on a live event page (never an organiser's preview, a team join link or a series date) adds `funnel: true` to its request. The route then counts how the request ended with `recordFormOutcome` in `after()`: sent, registered (and whether from a phone), already registered, or refused as closed, invalid, rate limited or other. The flag changes nothing else and never changes the answer. A rate-limited request is counted only for an event already in the in-process cache. See [Analytics](/features/analytics#registration-form).

A registration is either a signed-in user (`userId`) or a guest (`guestName`, `guestEmail`). `attendeeKey` is `user:<id>`, `guest:<normalised email>`, `pass:<passId>` for event-group passes, or `child:<parentRsvpId>:<n>` for a child registered by a parent. Partial unique indexes on `(eventId, attendeeKey)` and `(eventInstanceId, attendeeKey)` are the final duplicate guard.

### One person, one registration

The account key and the guest key never meet in the unique index, so `reserveRsvp` also calls `findPersonRegistrationTx` **under the event (or series date) row lock**. It matches either key: an RSVP with `attendeeKey` `guest:<email>`, a guest email equal to it (any case), an account whose email matches, or the same `userId`. Pass registrations (`passId` set) are exempt, because one booking contact registers several people, and so are `child:` registrations: a child shares the parent's email but is never the same person as the parent. What happens on a match depends on the caller (`onDuplicate`):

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
5. Count: individual events count `CONFIRMED` RSVPs with `...takesCapacity` (crew, sponsor staff passes and [speaker tickets](/features/speaker-portal#speaker-tickets) excluded); `TEAM` events use `countConfirmedUnits`.
6. `decideRsvpStatus`. A duplicate is refused or answered as new here, after the status is known, so the guest answer matches what a new registration would get. Otherwise create the RSVP, enqueue `rsvp-confirmation` through the outbox, and run `afterCreate` (answers, user name) in the same transaction.
7. After commit, `emitWebhookEvent({ type: "registration.created" })`, only when a row was created.

The transaction uses `CAPACITY_TRANSACTION_OPTIONS` (`maxWait` 10 s, `timeout` 15 s). A burst that can't get a pool connection or finish in time (Prisma `P2028`/`P2034`) becomes "Registration is busy right now. Nothing was saved, so please try again in a moment." rather than a server error.

`submitRsvpCore` performs the same open checks before the transaction for a fast refusal, plus the `INVITE_ONLY` allowlist check (an `EventInvite` row for the attendee's email) and answer validation, but the authoritative check is the one under the lock.

### Registering children

Everyone registers themselves, one person per form. The only way to register someone else is a parent registering their own children in the same form; [event groups](/features/event-groups#registering-children-and-printing) follow the same rule with passes. A parent and the children registered with them are a **family**, and a family moves as one unit (`lib/familyUnits.ts`).

- **Setting.** **Allow registering children** (`Event.allowChildren`, off by default for every existing and new event) and **children per registration** (`maxChildrenPerRegistration`, 1–10, default 3, CHECK `Event_max_children_range`), under Details → Publishing → Sign-ups. One-off individual events only: team events and series dates refuse children, and a grouped event uses its group's setting.
- **The form.** When children are allowed, a line at the top says "You can register your own children in this form (up to N)." After their own details and questions the parent ticks **I'm also registering my child(ren)**, adds a name per child, and agrees to the guardian consent once. The parent's name and email are recorded as the guardian and never asked again.
- **Each child** gets their own `RSVP` and ticket in the same transaction: `attendeeKey` `child:<parentRsvpId>:<n>`, the parent's email as `guestEmail`, `guardianRsvpId` pointing at the parent's registration (`ON DELETE SET NULL`, CHECK `RSVP_guardian_child_key`), a snapshot of the parent's name and email plus the consent time and wording version (`guardianName`, `guardianEmail`, `guardianConsentAt`, `guardianConsentVersion`, CHECK `RSVP_child_guardian_recorded`), and the parent's status. Children answer no questions and never get copies of the parent's answers.
- **Checks.** `childRegistrationSchema` (web route only; strict, at most 10 names, no links, NUL refused) parses `children`. `checkChildren` in `lib/rsvpCore.ts` refuses a child with the parent's name, two children with one name and a missing consent before any lock; `reserveRsvp` re-checks the setting and the limit under the `Event` row lock.
- **Never split.** Under the lock, a confirmed registration that would need more places than are left is refused before anything is saved, naming the places left (`childrenShortOfPlaces`). A full event, or one with people already waiting, waitlists the family together; an approval event puts each person in **To approve**. The check runs before the duplicate answer, so it never reveals whether an address is registered.
- **Same guest answer.** The guest form still shows only "Check your email." and never mentions children. For an address already registered nothing is created, and the email it gets says the children were not added (`childrenNotAdded` in the `rsvp-confirmation` payload). A signed-in parent who is already registered is told directly.
- **Rate limits.** Each place counts against `rsvpIp` and `rsvpIpDaily` (a parent with 10 children is 11 hits); `rsvpEmail` counts the request once.
- **One email per family.** The parent's confirmation lists every child's ticket (`children` in the `rsvp-confirmation` payload, re-read at send time), and status emails go once per family (`children` in `rsvp-status`). Children don't count as guest self sign-ups for mail spreading. Attendance confirmation asks the parent only; broadcasts and certificate lookups by email use the parent's own registration.
- **Families move together.** Approve, decline, give a spot and re-accept act on every family member still in that status, only when all of them fit (`actingFamily` in `lib/core/rsvpLifecycle.ts`); **… only this child** actions pass `onlyThisPerson`. The waitlist promotes a family only when all of it fits and otherwise passes it over for the next unit that fits (`promoteWaitlistedTx`). Cancelling the parent's registration (ticket, account, attendance release) needs `withChildren` and otherwise answers `HAS_CHILDREN` with the children's names; a child's own ticket cancels only that child. An organiser's **Remove RSVP** on a parent removes the family and **Undo** restores it.
- **Organisers** see **Family of N**, **Registered with** and **Child of …** in Guests · People. The attendee CSV adds **Child of**, **Parent email** and **Guardian consent** on events that allow children (or still hold child registrations).
- **Other clients.** Webhooks and the machine API see children as ordinary registrations with the parent's email and no child marker. The mobile RSVP route ignores `children`; its approve, reject and promote endpoints act on the whole family.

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
- a parent's registration with children, unless the caller confirmed `withChildren` (`HAS_CHILDREN` otherwise), and the whole family if a child has already checked in;
- a **declined** (`REJECTED`) registration, for every caller (ticket page, mobile, team leave, group-pass manage link): "This registration was declined by the organiser, so it can't be cancelled here." Deleting it would erase the decision and free the person's key to register again; organisers remove it from Guests if they want;
- a pass's main entry that an activity on the same date still needs (event groups);
- once judging has started, removing an entry whose project is in the competition (`competitionRecordRemovalRefusalTx`, see [Hackathon judging](/features/hackathon-judging#submissions-lock-when-judging-opens)).

It then deletes the RSVP and:

- on a `TEAM` event, calls `settleTeamAfterMemberLeft` (leader handover or empty-team deletion) and, if a confirmed unit was freed, `promoteOldestWaitlistedUnit`;
- otherwise, if confirmed places were freed, calls `promoteWaitlistedTx`, which promotes waiting registrations in waitlist order, one family at a time and only when the whole family fits, with conditional updates and one status email per family, unless the event is `APPROVAL_REQUIRED`, the event is (after a door override) still at or over capacity, or the online share of a "registration and walk-in" event is used up.

Webhooks (`registration.status_changed` for the promoted RSVP, team webhooks) are emitted after commit.

### Status history

Every creation, status change and deletion of an `RSVP` is recorded in `RsvpStatusChange` by the PostgreSQL trigger `rsvp_status_history` (migration `20270113000000_rsvp_status_changes`). This happens whatever path made the change, so cancellations and automatic promotions are counted even though they delete or `updateMany` rows. Each core names why inside its transaction with `setRsvpChangeReason(tx, reason)` (`lib/rsvpStatusHistory.ts`, transaction-local `set_config`):

| Path | Reason |
| --- | --- |
| Sign-up (`reserveRsvp`) and group bookings | `register` |
| `cancelRsvpForUser` | `guest-cancel`, or `attendance-decline` and `pass-cancel` for the attendance release and booking manage links |
| Organiser **Remove RSVP** and **Undo** | `organiser-remove`, `restore` |
| Approve, decline, promote, re-accept (`confirmRsvpWithinCapacity`, `transitionTeamStatus`) | `approve`, `decline`, `promote`, `reaccept` |
| `promoteWaitlistedTx`, `promoteOldestWaitlistedUnit` | `auto-promote` (through `withRsvpChangeReason`, which restores the caller's reason afterwards) |
| Other team mutations | `team` |
| Walk-in admission and its undo | `walk-in`, `walk-in-undo` |
| Crew additions and conversions | `crew` |

A path that names no reason is still recorded, as `unknown`. The trigger never fails or blocks the registration write, and the table has no foreign keys, so it takes no lock on `Event`. A new path that changes registrations should set a reason. The history feeds the Analytics tab's **Sign-ups, cancellations and the waitlist**; see [Analytics](/features/analytics#registration-status-history).

### The registration dialog

`RegistrationCard` holds the dialog's open state through `useRegistrationDialog` (`components/event/useRegistrationDialog.ts`), which fixes the dialog's variant (register or waitlist) when it opens (#158). A guest's dialog stays open on "Check your email." after saving, and the card then calls `router.refresh()`. Before this fix, when the guest took the last place, the refresh turned their dialog into "Join the waitlist … This event is full" above their confirmation. A new team leader saw the same. Opening the dialog again picks up the event's current state, so a full event still opens as the waitlist.

### Custom registration forms

`EventRegistrationForm` → `EventRegistrationField` → `RsvpAnswer`. Form edits require `events.manage` (`requireOrgPermission(organisationSlug, "events.manage")` in `app/actions/registration-form.ts`), and a grouped event can't gain its own questions. Field types are the `RegistrationFieldType` enum: `TEXT`, `TEXTAREA`, `EMAIL`, `PHONE`, `SELECT`, `MULTI_SELECT`, `RADIO`, `CHECKBOX`, `NUMBER`, `DATE`. Per-field `settings` JSON is validated by `fieldSettingsSchema` (length, number and date limits, max selections, "Other", show-only-if logic). Keys come from `generateFieldKey(label, taken)` and are never shown. A form holds up to 300 questions (`MAX_EVENT_QUESTIONS` in `lib/registrationFields.ts`): adding one more is refused, while a form that already has more can still be edited, reordered and trimmed.

`PHONE` answers use one country-code picker everywhere (`PhoneNumberInput`: the registration form, event-group questions and the guardian phone, organiser guest edits and feedback forms). It starts from the visitor's time zone, or India, and a number typed or pasted with `+` or `00` picks its own country. Values are stored in E.164. `isValidInternationalPhone` in `lib/phone.ts` runs in the browser and in every core: only Indian (`+91`) numbers get a format rule (10 digits starting 6–9); every other number is checked for 4 to 15 digits with a number after the calling code.

`validateAndNormalizeAnswers({ fields, answers })` runs on the server against the **current** field definitions. It computes `visibleFieldKeys` first and drops answers to questions hidden by logic, then enforces required fields, options and limits. Every form that takes answers parses them with `submittedAnswersSchema` first (`lib/registrationFields.ts`): at most 500 keys of up to 128 characters, text up to 10,000 characters and lists of up to 200 items of up to 1,000 characters, all above what a form can ask for. An `EMAIL` answer is at most 254 characters, checked before its shape by `isBasicEmailAddress`, which reads the value a fixed number of times. `validateAndNormalizeAnswers` also applies outer limits before any further work: 64 characters of raw text for a phone or number answer, 128 for a date, 200 checkbox values, and 200 characters for a choice on a question saved without options.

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
- Permissions: sending and reminders need `guests.email`. Turning **Free the place when a guest says No** on or off, and **Share attendance link** for one guest, also need registration management on the event (`canManageRegistrationsFor`: `events.manage`, `guests.manage` or the event's `MANAGE_REGISTRATIONS` grant), because a No can then cancel the registration; without it the switch is read-only with a note and the menu item is hidden (`RELEASE_PERMISSION_ERROR`).
- Rate limits: `attendanceCheckSend` 10/h, `attendanceCheckLink` 60 per 10 min, `attendanceCheckReply` 10/min. Audits: `ATTENDANCE_CHECK_SENT`, `_REMINDED`, `_SETTINGS_UPDATED`, `_LINK_SHARED`, `_RELEASED`, never with the token.

### Guest lists and exports

Guests · People pages on the server with keyset cursors (`lib/attendeeListQuery.ts`, page size 50). Filters (`status`, `kind`, `team`, `attendance`, `q`, and `day` and `answer` where they apply) are allow-listed and live in the URL. CSV and email exports under `app/api/exports/events/[eventId]/attendees` and `attendee-emails` stream exactly the current filter.

## Invariants

- **Every capacity change takes the `Event` row lock first.** `reserveRsvp`, `confirmRsvpWithinCapacity`, `hasCapacityToRestoreConfirmedRsvp`, cancel, delete, restore, the capacity check in `updateEvent`, every team mutation, crew conversion and walk-in admission all `SELECT ... FOR UPDATE` the event (or series and instance); event-group bookings take `FOR NO KEY UPDATE`, which still excludes them. A new path that changes who holds a place must do the same, then re-read state under the lock. Covered by `tests/integration/rsvpCapacity.db.test.ts` and `rsvp-lifecycle.db.test.ts` (final-slot races).
- **One person, one registration.** Check `findPersonRegistrationTx` under the lock in any new registration path (pass and child registrations excepted).
- **Never split a family.** A parent and their children are registered, promoted, approved and cancelled together; keep the place check before the duplicate answer, and act on one child only when the caller says so. The unique `attendeeKey` indexes only catch the same key.
- **Public answers are named fields only.** Return through `publicRsvpResult`: no totals, and no ticket or team id for a signed-out guest. A new, registered and account address must get the same answer.
- **Newcomers never jump the waitlist.** Pass `waitlistWaiting` to `decideRsvpStatus` in every new sign-up path on a limited event.
- **Declined stays declined.** Holders can't cancel a `REJECTED` registration; only organisers remove it.
- **Crew, sponsor staff passes and speaker tickets never count against capacity.** Spread `takesCapacity` (`{ isCrew: false, sponsorId: null, speakerId: null }`, `lib/registrationKinds.ts`) into every count compared with `Event.capacity`, or use `countConfirmedForCapacity`. Guest flows (self-cancel, edit, remove, teams, attendance questions) refuse these issued tickets (`isIssuedTicket`).
- **Team events count units.** Use `countConfirmedForCapacity(tx, eventId, registrationMode)`, not a raw RSVP count.
- **Status flips are conditional.** Always `updateMany` with the expected previous status; treat zero rows as "changed by someone else".
- **Registration needs the publication switch.** Under the lock: `PUBLISHED`, released page, not ended, cutoff not passed, not grouped. Only the organiser manual add passes `enforceOpen: false`, and it still refuses grouped events.
- **Bounded, same-origin bodies.** Public JSON route handlers read through `readBoundedJson` before rate limiting, and cookie route handlers call `refuseCrossSiteJsonMutation` first.
- **Answers are validated server-side against current fields.** Never trust client-side logic for hidden questions.
- **Side effects after commit.** Emails go through the outbox inside the transaction; webhooks are emitted after it. Never wait for SMTP on the request path.
- **Name the reason for status changes.** Call `setRsvpChangeReason` in any new core that creates, moves or deletes registrations, and never let the status history block or fail a write.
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
| `tests/unit/child-registration.test.ts`, `family-text.test.ts`, `phone.test.ts` | Children rules and wording, phone numbers from several countries |
| `tests/integration/parent-child-registration.db.test.ts`, `family-units.db.test.ts` | Registering children: identical guest answers, never split, races, limits and consent; families on the waitlist, in approvals, cancellation and Undo |
| `tests/unit/rsvp-status-history.test.ts`, `tests/integration/rsvp-status-history.db.test.ts`, `tests/e2e/rsvp-status-history.spec.ts` | The status history trigger: every path's reason, never blocking a write, no foreign-key lock, cascades |
| `tests/unit/form-analytics.test.ts`, `tests/integration/form-analytics.db.test.ts`, `tests/e2e/form-funnel.spec.ts` | `funnel: true` outcomes, and form bodies never carrying typed text |
| `tests/unit/registration-dialog.test.ts` | The dialog keeps its variant through a refresh |
| `tests/e2e/guest-reaccept.spec.ts`, `attendance-confirmation.spec.ts`, `pagination.spec.ts`, `parent-child-registration.spec.ts`, `phone-country-code.spec.ts` | Browser flows |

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
