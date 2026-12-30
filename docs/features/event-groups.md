# Event groups and passes

An event group is a set of one-off events that share one registration: a two-day conference with its workshops, a college fest of small competitions, a science day's gate entry and hands-on sessions. Each event in a group stays a normal Yuyu event with its **own places, waitlist, guest list and check-in**. The group adds a shared front door: one registration with one set of questions, and one **pass** per person whose QR code works at every event in the group. Groups are opt-in; an organisation that never creates one sees no change.

Under the hood every event a pass is registered for is an ordinary `RSVP` with `passId` set, so capacity, waitlists, check-in, broadcasts and reports keep working. What the group adds is a booking model (`PassBooking`, `Pass`, `PassAnswer`), three separate bearer secrets per pass, a scan resolver used by every check-in surface, walk-in admission at the door, and a rule that a grouped event takes registrations **only** through its group (`PASS_REQUIRED`).

## Key files

| Path | Role |
| --- | --- |
| `lib/core/eventGroups.ts` | Organiser cores: create, update, delete, add/remove events, roles, group questions, `setEventGroupPublished`, `compareGroupEvents` |
| `lib/core/groupPasses.ts` | Public side: `loadPublicGroup`, `bookGroupPasses`, `getPassView`, `getManageView`, `addEventsWithManageToken`, `cancelEventWithManageToken`, `cancelManyWithManageToken`, `getPrintPasses`, `requestLostPass`; `MAX_REGISTRATIONS_PER_BOOKING`, `MAX_EVENTS_PER_PERSON`, `MANAGE_LINK_RESEND_MS` |
| `lib/core/passScan.ts` | `resolvePassScanCode`, `badgeQrValue`, `scannedTicketWhere`, `NOT_REGISTERED_MESSAGE` |
| `lib/core/walkInEntry.ts`, `lib/core/walkInSettings.ts`, `lib/walkInRules.ts`, `lib/eventPlaces.ts` | Walk-in admission under the `Event` lock, entry settings, place rules, the online share and `promoteOldestWaitlistedTx` |
| `lib/core/mainEntryNote.ts`, `lib/mainEntryNoteRules.ts` | The **Not checked in at main entry today** note |
| `lib/core/passMainEntry.ts` | `lockPassTx`, `mainEntryCancelBlockTx`: "activities need main entry" on add and cancel |
| `lib/core/groupPersonalData.ts` | `removeGroupPersonalData` after a group ends |
| `lib/passTokens.ts`, `lib/passPaths.ts` | Scan code, view token and manage token generation, shape checks and paths |
| `lib/eventGroupRules.ts`, `lib/groupBookingPlaces.ts`, `lib/activityOverlap.ts`, `lib/offlineBookingKey.ts` | Join eligibility and limits, the never-split rule, overlap warnings, the offline booking key |
| `lib/childRegistration.ts`, `lib/familyUnits.ts` | Registering children: `questionsForChildren`, `parentPhoneQuestion`, name checks; families as one unit on the waitlist and when cancelling |
| `app/actions/shortLink.ts`, `lib/shortLinkResolve.ts` | Group short links (`createEventGroupShortLink`, `regenerateEventGroupShortLink`) and their resolution |
| `lib/transactionBusy.ts` | `CAPACITY_TRANSACTION_OPTIONS` (`maxWait` 10 s, `timeout` 15 s) and the "Registration is busy" answer |
| `app/actions/event-groups.ts`, `app/actions/group-passes.ts` | Organiser and public Server Actions (auth, role, rate limits) |
| `app/[orgSlug]/g/[groupSlug]/page.tsx` | Public group page and registration form |
| `app/pass/[viewToken]`, `app/pass/manage/[token]`, `app/pass/print/[tokens]` | Pass page, booking manage page, print-all page |
| `app/dashboard/[orgSlug]/groups` | Organiser screens |
| `components/group-passes/*` | Registration form (`GroupRegistrationForm`), folded description (`GroupDescription`), overlap warning, pass and manage UI |
| `lib/eventGroupAnalytics.ts`, `lib/eventGroupAnalyticsMetrics.ts`, `components/event-groups/GroupAnalyticsSection.tsx` | **How the group is going** on the group's dashboard page |
| `lib/groupPageViewer.ts`, `GroupPageVisitBeacon` in `components/analytics/PageVisitBeacon.tsx` | Group page visits: who sees the beacon, and the beacon itself |
| `lib/formAnalytics/*`, `GroupFormFunnelCard` and `GroupFieldDropOffCard` in `components/analytics/` | Group registration form counting and its two cards ([Analytics](/features/analytics#event-group-forms)) |

## How it works

### Groups, roles and settings

Every event in a group has a role (`Event.groupRole`): **Main entry** (`MAIN_ENTRY`, a day or gate everyone enters through) or **Activity** (`ACTIVITY`, a workshop, talk or contest). A group may have any mix, including no main entry. Organiser and public screens list main entry first, then activities, each by start time (`compareGroupEvents`).

| Setting | Default | Limits | Meaning |
| --- | --- | --- | --- |
| `allowChildren` | off | | A parent may also register their own children in the same booking |
| `maxChildrenPerRegistration` | 3 | 1–10 | The most children one parent may add |
| `maxPeoplePerBooking` | 1 | 1–20 | **Legacy** ("Me and others"). No longer shown or accepted for new bookings; saving the group form leaves it unchanged |
| `collectMinorDetails` | off | | Ask whether each person is a minor, then require guardian details and consent |
| `minorAgeLimit` | 18 | 1–25 | Age under which someone counts as a minor |
| `activitiesNeedMainEntry` | off | | An activity also needs a main-entry event on the same date (in the group's time zone) |

The limits are enforced by `eventGroupInputSchema` and by CHECK constraints (`EventGroup_max_children_range`, `EventGroup_max_people_range`, `EventGroup_minor_age_range`, `EventGroup_valid_time_range`). A group also has a title, description, cover (an `event-covers` upload), dates and time zone, location, map link and an optional `#rrggbb` accent colour. Its slug is generated from the title, unique per organisation and fixed after creation. At most 200 events (`MAX_EVENTS_PER_GROUP`) and 100 questions (`MAX_GROUP_QUESTIONS`).

**Group questions** (`EventGroupField`) replace each event's own form when people register through the group. They reuse the question types, limits, templates and "show only if" rules of event forms (`lib/registrationFields.ts`), and each says who answers it (`askPer`): **each person** (`PERSON`, the default) or **once per booking** (`BOOKING`, asked of the contact). A "show only if" rule may only depend on a question asked of the same people. An "each person" question also has **Also ask children** (`settings.askChildren`, off by default, dropped for "once per booking" questions); only those questions are asked of children. `settingsForType` drops the flag, so event forms and the mobile API never carry it.

### Bookings, passes and three secrets

Registering creates a **booking** (`PassBooking`: the contact's name and lower-cased email, unique per group, and the "once per booking" answers) and one **pass** per person (`Pass`: name, "each person" answers, guardian details when collected, and for a child `isChild` and an optional `age`, CHECK `Pass_age_range` 0–24). A pass registration's `attendeeKey` is `pass:<passId>` (CHECK `RSVP_pass_attendee_key`), not `guest:<email>`, so people in one booking can share the contact's email; a pass holds at most one registration per event (unique `(eventId, passId)`). Crew tickets never belong to a pass (CHECK `RSVP_crew_without_pass`).

A QR code gets photographed and shown to strangers, so it must not open or change anything. Each pass has three independent random secrets (`lib/passTokens.ts`):

| Secret | Where it lives | What it allows |
| --- | --- | --- |
| Scan code (`Pass.scanCode`, `yyp_` plus 160 random bits) | The QR code | Check-in by the event's authorised staff only; it never opens a page |
| View token (`Pass.viewToken`, 256 bits) | `/pass/:viewToken` | Seeing that one pass, its QR and its events, read-only |
| Manage token (256 bits, stored only as `PassBooking.manageTokenHash`, SHA-256) | The contact's emails, `/pass/manage/:token` | Adding and cancelling events for everyone in the booking |

None of them is logged, audited, sent to webhooks or analytics, or shown in an error, and every value is shape-checked before any lookup. A lost manage link is never recovered: a new one is issued beside it and takes over at its first use ([Lost passes](#pass-page-manage-page-and-lost-passes)).

### Registering through a group

```mermaid
sequenceDiagram
  participant G as Group page form
  participant A as bookGroupPassesAction
  participant C as bookGroupPasses
  participant DB as PostgreSQL
  participant OB as Outbox
  G->>A: contact, people, answers, chosen events
  A->>A: sign-up limits, then groupBookingPlacesIp weighted by registrations
  A->>C: input
  C->>C: shape, caps 40 per booking and 20 per person, answers, minors, main-entry rule
  C->>DB: EventGroup FOR SHARE, then chosen Event rows FOR NO KEY UPDATE in id order
  C->>DB: re-check each event open and still in the group, count places per event
  alt an event lacks places for everyone in the booking who chose it
    C-->>G: refused, naming the event and places left
  else places fit
    C->>DB: create booking, passes, answers, all registrations in one statement
    C->>OB: one group-booking email to the contact
    C-->>G: passes with view links, waitlisted events named
  end
```

- **Form first.** The group page opens with the group's cover, if it has one, as a full-width 16:7 banner across the top, shown whole (`WholeCoverImage`, see [UI patterns](/design/patterns#event-page-accent-theming)). Below it is a compact header in the group's accent colour (organisation, title, dates and place, the description folded behind **More**), then the registration form across the main width. The open events are the form's choices, each with its type, day and time, place and places left or **Full**; walk-in-only events appear as **No registration needed** and can't be chosen.
- **Open events.** `loadPublicGroup` lists events that are published with a released page, not ended and sign-ups not closed, with places left or **Full**. An unpublished group is "not found" to everyone except the organisation's owners and admins, who see a preview and may register on it to try the flow.
- **Answers** are checked by `validateAndNormalizeAnswers`, "once per booking" against the booking and "each person" against each person. A minor needs a guardian name, a phone number with country code (the shared picker; only `+91` numbers are format-checked, `lib/phone.ts`), and the contact's consent; the consent time and wording version (`GUARDIAN_CONSENT_VERSION`) are kept on the booking.
- **One transaction.** The chosen `Event` rows are locked in id order (`FOR NO KEY UPDATE`: exclusive against registrations, walk-ins and settings changes, but not against a check-in's `FOR KEY SHARE`, so the door never waits for a booking). Places are counted with three grouped reads (confirmed, confirmed walk-ins, and waitlisted on limited events) and every registration is created in one statement. If an event closed or left the group meanwhile, nothing is saved and the person is told which event.
- **Places and waitlist.** Each person takes one place at each event they chose. A booking is **never split**: an event with some places left but fewer than the people who chose it refuses the whole booking (`lib/groupBookingPlaces.ts`). An event that is full, or that already has people on its waitlist, waitlists everyone in the booking who chose it; their other events are unaffected, so newcomers never take a place ahead of people already waiting. Events in a group are never approval-required, so a pass registration is confirmed or waitlisted.
- **Size caps.** One booking creates at most 40 registrations (people × events, `MAX_REGISTRATIONS_PER_BOOKING`) and one person chooses at most 20 events (`MAX_EVENTS_PER_PERSON`, also the most the manage page adds at once). Both are refused before any lock with a message to book the rest separately, so a public booking can't hold its events' locks for long.
- **Rate limits.** The action applies the public sign-up limits (`rsvpIp` per address, `rsvpEmail` per mailbox, the daily `rsvpIpDaily`, and the mailbox's hourly and daily caps `rsvpEmailHourly` and `rsvpEmailDaily`, which a new booking counts against once for its contact address), then charges `groupBookingPlacesIp` (600 a minute per address) by the registrations the booking asks for. Adding events from the manage page draws on the same per-address budget, charged by the number of events added.
- **Bursts.** Bookings wait up to 10 s for a pool connection; one that can't get it, or can't finish in time, gets "Registration is busy right now. Nothing was saved, so please try again in a moment." instead of a server error.
- **After commit**, `registration.created` fires once per registration.
- **Same email twice.** If the email already has a booking in this group, nothing is created and nothing about the booking is shown: the form says the email is already registered, with one reply whether or not a manage link was emailed this time (`EXISTING_BOOKING_REPLY`: "… We've emailed it a link to manage the booking, unless we sent one in the last hour: check that inbox."). A racing second request is caught by the unique constraint and handled the same way.
- **Overlaps.** When two chosen activities overlap in time, the form warns (`findOverlappingActivities`) but still allows it; the server never checks overlaps.

### Registering children and printing

Everyone registers themselves. On a group with **Allow registering children** on, the form opens with "You can register your own children in this form (up to N)." and offers **I'm also registering my child(ren)** below the parent's own events. The same rule applies to single events (see [Registration and RSVP](/features/registration-and-rsvp#registering-children)).

- **People.** `people[0]` is the parent and every later entry a child; one booking holds at most 11 people. More than one person on a group with children off is refused ("Register one person at a time."), whatever the legacy `maxPeoplePerBooking` says, and so is more than `maxChildrenPerRegistration` children. A child with the parent's name, or two children with one name (ignoring case and spaces), is refused.
- **Each child** gets their own pass (`Pass.isChild`), with a name, the "each person" questions marked **Also ask children** (`questionsForChildren`), their own events (**Same events as me** by default) and, when the group collects minor details, an **Age** under the minor age limit. A required question not asked of children is not required of them, and an answer sent for a child to such a question is ignored.
- **Guardian.** The parent is never asked for their details again: each child's pass is a minor with the parent as guardian, and the form says "You're recorded as their parent or guardian." When the group collects minor details, the guardian phone is the parent's answer to the group's first always-shown phone question (`parentPhoneQuestion`), which becomes required while children are added; only a group with no such question asks **Your phone number** once. The consent is given once per booking.
- **Places and limits.** Every person counts against `rsvpIp` and `rsvpIpDaily`, and the registrations against `groupBookingPlacesIp`. The never-split rule and the 40/20 caps apply as above. At each event a family is one unit (`lib/familyUnits.ts`): the waitlist moves it up only when all its waiting members fit.
- **Cancelling.** On the manage page, cancelling the contact's place at an event also cancels the children's places there, after a confirmation naming them (`withChildren` on `cancelEventWithManageToken`, `HAS_CHILDREN` without it). A child's place can be cancelled on its own, and **Cancel the whole family** cancels everyone's events, children first; checked-in places stay and are listed.

**Legacy "Me and others".** Bookings made while **People per booking** was above 1 keep working unchanged: their passes, manage page (cancel one person or all), **Print all passes**, check-in and **Check in all**. New bookings with other adults are refused, and the dashboard notes on such groups that earlier bookings keep working.

`/pass/print/:viewToken.:viewToken…` (`getPrintPasses`) prints every pass of one booking, one per page. It is built from the passes' read-only view tokens, never the manage token, so a URL printed in the page margin reveals only what the printed passes show. Tokens from more than one booking, more than 20 tokens, or any unknown token give "not found".

### Pass page, manage page and lost passes

- **Pass page** (`getPassView`): the person's name, a large QR code that stays after check-in, and each event with its status and check-in. It never shows the manage link, the contact's email or the others in the booking. `/ticket/:token` for a pass registration redirects here.
- **Manage page** (`getManageView`) works whether or not the group is published, because the token is the permission. `addEventsWithManageToken` uses the same locking, places and waitlist rules as registering. `cancelEventWithManageToken` goes through `cancelRsvpForUser`, so the waitlist moves up as for any cancellation and a checked-in registration can't be cancelled. `cancelManyWithManageToken` cancels one person or the whole booking, activities before main entries, keeps and lists what it can't cancel, and is rate limited once. Passes are never deleted. Manage-page actions use the public sign-up limits keyed by the token and the address.
- **Activities need main entry, under races.** Adding events and cancelling any pass registration (manage page or the ticket's own cancel) lock the `Pass` row `FOR NO KEY UPDATE` (`lockPassTx`) after their event locks, so the check and the write happen in one transaction. A main entry that an activity on the same date still needs can't be cancelled: "Cancel “X” first: activities need a main-entry event on the same day."
- **Lost passes** (`requestLostPass`) always answer the same (`LOST_PASS_REPLY`), only for published groups. When a booking exists a new manage link is emailed, and the link the contact already has keeps working. A booking's link is reissued at most once an hour (`MANAGE_LINK_RESEND_MS`), whether asked for here or by registering again, and both draw on the `passManageLinkEmail` (per email) and `passManageLinkIp` (per address) limits, kept apart from password resets. A lost-pass request over the limit gets "Too many requests for a new link. Please try again later."; a repeat registration over the limit is not refused, the link just isn't emailed, and the reply is the same either way. Pass links and QR codes keep working.
- **Waiting manage links** (`sendManageLink`, `claimPendingManageLink` in `lib/core/groupPasses.ts`; `lib/passTokens.ts`). A reissued link does not replace the booking's current one: its SHA-256 digest waits beside it as a `VerificationToken` row with the identifier `pass-manage:<bookingId>` (`PENDING_PASS_MANAGE_PREFIX`) for 30 days (`PENDING_PASS_MANAGE_TTL_MS`), at most five per booking (`PENDING_PASS_MANAGE_KEPT`, older ones dropped). Opening a waiting link only shows the booking, so a mail scanner that follows it changes nothing. The first add or cancel made through it makes it the booking's link (`PassBooking.manageTokenHash`) and deletes the old link and every other waiting one. Reissue and promotion both lock the `PassBooking` row first, so two waiting links used at once take turns. An unused waiting link stops working after 30 days. The booking email, the Standard `group-booking` preset, the lost-pass form and the invalid-link page say this. Organisations with a customised `group-booking` template keep their own sentence about earlier links until they change it (`docs/PRODUCTION_RELEASE.md` names the sentence).
- **Email.** One outbox message of kind `group-booking` per booking event, to the contact, with a reason (`booked`, `existing` or `lost`). The payload holds only the recipient, booking id, raw manage token and reason; the worker drops the message when its link no longer works (neither the booking's current link nor a live waiting one). It is a capability kind, deleted after delivery, and sent ahead of broadcasts.

### Grouped events take registrations only through the group

`reserveRsvp` locks the `Event` row and refuses any grouped event with `RegistrationRuleError(..., "PASS_REQUIRED")`, so `POST /api/rsvp` (HTTP 409), the mobile RSVP route (409), the embed and an organiser's manual add are all refused. The message names the group page's path once the group is published; an unpublished group's address is never revealed. The event's own page links to the published group page (or says no registration is needed at a walk-in-only event), and the mobile API reports `registrationOpen: false` and, from contract 1.3.0, an `eventGroup` link.

**Joining a group** (`groupIneligibility`): adding a live event that isn't **Public** to a published group also needs `events.publish`, because the group page lists it (`LIVE_GROUP_AUDIENCE_ERROR`). An event must not already be in a group, not be cancelled or ended, use individual registration, be **Public** or **Hidden link**, have no registrations other than crew, and have no questions of its own. While grouped, the server also refuses Undo restore of a deleted registration (except onto the same pass), adding the event's own questions, and switching to team, invite-only or approval registration. An event can leave, and a group can be deleted, only while no event has registrations other than crew; detached events stay as ordinary events. Cloning a grouped event makes an ordinary copy.

### Publishing

`setEventGroupPublished` (owners and admins) needs at least one **open** event in the group, the same rule as the public page; with **Activities need main entry** on, at least one open main-entry event too. Unpublishing closes the group page, new bookings and lost-pass requests; existing passes keep scanning and manage links keep working.

### Short links

A group can have a short link, `/{shortCode}`, with the same 7-character code shape as an event's ([Events and websites](/features/events-and-websites#short-links)). Owners and admins create, copy and regenerate it on the group's dashboard page (`ShortLinkControl` takes an `eventId` or a `groupId`; `createEventGroupShortLink` and `regenerateEventGroupShortLink` check `canManageEvents`, use the `action` rate limit, and are audited as `EVENT_GROUP_SHORT_LINK_CREATED` and `EVENT_GROUP_SHORT_LINK_REGENERATED`). The code is stored in `EventGroup.shortCode` (unique).

- It redirects to `/:orgSlug/g/:groupSlug` **only while the group is published**. For an unpublished group it gives the same not-found as an unknown code, so a group's address is never revealed. It follows slug changes, regenerating stops the old code at once, and deleting the group frees it.
- Events and groups share one namespace: the actions never give a group a code an event uses, or the reverse, and `lib/shortLinkResolve.ts` checks events first.
- The mobile API's `GET /api/mobile/v1/public/short/:code` resolves event codes only; a group's code is `NOT_FOUND` there.
- A resolved group code counts a short-link visit for the group page after the redirect is sent (`recordGroupShortLinkVisit`), only for a published group. See [Page visits and analytics](#page-visits-and-analytics).

### Scanning

Every surface that reads a ticket code uses one resolver, `lib/core/passScan.ts`:

1. The value is first tried as an ordinary ticket token, so existing tickets behave as before.
2. Otherwise, if it has the scan-code shape, it is looked up as a `Pass.scanCode` whose group is this event's group (and so the same organisation).
3. The pass resolves to this event's own registration, which goes through the normal status gate and `commitCheckInProjection`. Other events of the group are untouched.
4. A valid pass with no registration here answers **Not registered for this event** (`NOT_REGISTERED`, 409 on the mobile API and the station), unless the event takes walk-ins.
5. An unknown code, or a pass of another group or organisation, gets the unknown-ticket answer, so a scan never reveals whether a pass exists elsewhere. Events outside any group never resolve passes.

| Surface | Where |
| --- | --- |
| Desk and mobile scan/preview | `resolveRsvpForToken` in `lib/core/checkin.ts` |
| PIN door station | `previewToken` in `app/api/check-in/station/route.ts` |
| Check-in lists | `checkInToListForUser` in `lib/core/checkinLists.ts` |
| Offline roster | `passScanCodeHash` on pass rows (raw `passScanCode` only in the mobile roster, deprecated). In the mobile roster an ordinary registration's `passScanCodeHash` repeats its `scanCodeHash` (contract 1.12.0); see [offline mode](/features/tickets-and-check-in#offline-mode) |
| Printed badges | `badgeQrValue`: the pass scan code for a pass registration, otherwise the registration's own check-in code |

**Main-entry note.** At an **activity**, staff see **Not checked in at main entry today** when the group has a published main entry running today (in the group's time zone) and the pass has no check-in there today (on a per-day main entry, today's day check-in). It never blocks entry, shows whether or not **Activities need main entry** is on, and appears on the desk, the PIN station (one boolean) and as `notAtMainEntryToday: true` on mobile `CheckInResult` and `CheckInPreview` (contract 1.2.0). Groups with no main entry today, main entries themselves and tickets without a pass cost no extra query; otherwise it is one indexed query scoped to this organisation, group and pass.

### Walk-in entry

At an open event the host scans each pass at the door and each scan adds the person and checks them in. Settings live on the event's **Check-in** tab. The same settings also apply to one-off events outside a group, which add walk-ins by name instead of by pass ([On-the-spot registration](/features/walk-ins)):

| Setting | Default | Who | Meaning |
| --- | --- | --- | --- |
| **Entry** (`entryMode`) | Registration only | `events.manage` | `REGISTRATION_ONLY`, `WALK_IN` (no online registration), or `BOTH` |
| **Places held for walk-ins** (`walkInPlaces`) | none | `events.manage` | `BOTH` only: online registration stops at `capacity - walkInPlaces` |
| **Door station can add walk-ins** (`stationCanAdmitWalkIns`) | off | `events.manage` | Lets the PIN station add walk-ins |
| **Door station can add walk-ins when full** (`stationCanOverrideCapacity`) | off | `events.manage` | Lets the station override capacity, and is also what allows the station's waitlist override |

Outside a group, team events stay registration only (`walkInSettingRefusal`), and an event that leaves a group goes back to the defaults. Changes take the `Event` row lock and are audited (`EVENT_ENTRY_MODE_UPDATED`, `EVENT_STATION_WALK_INS_UPDATED`).

`admitWalkIn` runs in one transaction under `SELECT … FOR UPDATE` on the `Event` row: re-read the settings and resolve the code as this group's pass; an existing confirmed registration is simply checked in (so a repeat scan says "Already checked in"); otherwise walk-ins must be allowed and the event published; with room, create a `CONFIRMED` registration with `isWalkIn = true` (or confirm a waitlisted one) and check it in with `commitCheckInProjectionTx` in the same transaction; when full answer **Full: 20 of 20 places taken.** (`CAPACITY_FULL`) and write nothing. A capacity override is allowed at the desk only for registration managers (`events.manage`, `guests.manage` or `MANAGE_REGISTRATIONS`, re-read under the lock by `deskManagesRegistrations`) and at the station only with `stationCanOverrideCapacity`, and is audited as `EVENT_WALK_IN_CAPACITY_OVERRIDE` in the same transaction. Webhooks and the live ticket update follow after commit; a `settings-changed` check-in rolls the whole admission back.

- **Places.** Walk-ins use any free place up to the capacity. In `BOTH`, online registration (and staff confirmations of online registrations: approve, promote, re-accept, Undo restore) stops at the online share (`lib/eventPlaces.ts`), so held places stay for the door. Automatic promotion after a cancellation (`promoteOldestWaitlistedTx`) only happens when there is a free place and, in `BOTH`, online room. `updateEvent` refuses only lowering the capacity below the confirmed places, and in `BOTH` with held places the capacity must stay above `walkInPlaces`.
- **Undo.** Undoing a walk-in's last check-in deletes the registration inside the undo transaction (audited `EVENT_WALK_IN_REMOVED`, `registration.status_changed` with `CANCELLED`), freeing the place; outside `WALK_IN` events the freed place then moves the waitlist. The PIN door station undoes only check-ins a station made in the last 10 minutes (`STATION_UNDO_WINDOW_MS`), and deletes the registration only when a door station added the walk-in within that window; otherwise the station's undo keeps the registration.
- **Offline and mobile.** Walk-ins need a connection; offline, a pass not in the roster says so and nothing is queued. The mobile API never adds a pass walk-in and answers `NOT_REGISTERED`; its **Add walk-in** route (contract 1.7.0) is for one-off events outside a group.

### Organiser side of bookings

- **Check in all.** At the desk, the confirm window for a pass registration lists **Also in this booking** (RSVP ids, names, statuses, check-in state; the mobile DTO does not include it). `checkInBookingForUser` needs `CHECK_IN`, is rate limited once, and checks in each person through `commitCheckInProjection` (one row, history entry, live update and webhook each, per day on per-day events), never overriding: anyone not confirmed is skipped and listed. The loop (`checkInBookingInContext`) is shared with the PIN station, whose `checkInBooking` action takes only the scanned code (never an RSVP id, so it can't walk bookings), uses today's day, and returns masked names. Offline, since roster version 4, each pass row carries a `bookingKey`, a truncated SHA-256 of the booking id with the event id, so the offline desk can queue the companions as ordinary check-ins.
- **Guests · People and CSV.** Registration managers see **Booked by**, **Minor**, **Walk-in**, the contact and guardian, and the group's answers in question order. The **Any answer** filter (`answer=<fieldId>|<option>`) works on the group's choice questions and is carried to exports (the export audit records only that a filter was used). A missing `answer` parameter defaults to empty, like `q` and `day` (`viewParam` in `lib/savedViews.ts`), and `GuestsPeople` uses only a well-formed `<fieldId>|<option>` value, so an old or edited link never breaks the list. Before #161 the parameter defaulted to `all` and the list showed "Invalid input.". The attendee CSV of a grouped event appends **Pass holder**, **Booking contact**, **Booking contact email**, **Minor**, **Parent or guardian**, **Guardian phone**, one column per group question, then **Walk-in**, then **Age** (a child's age; `Removed` after personal details were removed). Guests · People shows a child's **Age** under **Answers**.
- **Personal data export.** A signed-in user's export includes the event-group bookings their account made, and bookings made signed out whose contact email is their verified email (`loadPassBookings` in `lib/personalData/exportLoaders.ts`); another account's booking that names their address is not exported to them, and their account deletion leaves it alone. Each pass's age is included where one was given; a booking they made for someone else's address omits later statuses and check-ins.

### Removing personal details

After the group and every one of its events have ended, owners and admins can run **Remove personal details** (`removeGroupPersonalData`). It needs `events.manage` and `guests.removeData`, which no custom role holds, and a sign-in within the last 10 minutes, checked before the rate limit (`app/actions/event-groups.ts`). In one transaction under the group row lock (and the member events `FOR SHARE`, so an end-date change can't slip past) it clears each pass's minor flag, age and guardian details, each booking's consent record, and every `PassAnswer`, keeping bookings, passes, registrations and every check-in record. It is idempotent, sets `EventGroup.personalDataRemovedAt` and `PassBooking.dataRemovedAt` so exports and Guests · People say "Removed" instead of blanks, and is audited as `EVENT_GROUP_PERSONAL_DATA_REMOVED` with counts only. It is never automatic. What it removes is declared by the [personal data registry](/features/personal-data): each model's `retention.eventGroup` handler (`lib/personalData/groupRetention.ts`), run through `countRetention` and `runRetention`; `lib/core/groupPersonalData.ts` keeps the access rule, the end check, the locks and the audit. An organisation's [retention policy](/features/retention-policies) can also remove a group's guest details automatically, but only if the owner turned one on.

### Page visits and analytics

The group's dashboard page (`/dashboard/:orgSlug/groups/:groupId`, owners and admins only) has three analytics sections: page visits, **How the group is going**, and the group form's **Registration form** and **Where people stop**. All are described in full on [Analytics](/features/analytics#event-group-analytics).

- **Page visits** (migration `20270111000000_event_group_page_analytics`). The published group page renders `GroupPageVisitBeacon`, which sends `POST /api/visits` with the group id `g` instead of an event id. The beacon is never rendered for the organisation's owners and admins, on the published page or the preview (`loadGroupPageForViewer`), and the server counts a group only while it is published. Do Not Track, Global Privacy Control, crawlers and the super-admin switch apply as for events.
- **Bookings are credited, once each.** The registration form sends the tab's remembered visit source with the booking as `visit`. `bookGroupPassesAction` takes it off before the strict booking schema and credits it in `after()`, only when a booking was created. One booking counts as one sign-up, however many people or events it holds. The group's events get no visit counts from the group page.
- **Storage.** The counts go to `EventGroupPageDailyStat` and `EventGroupTrafficSource` (cascading from `EventGroup`) through Redis keys `yuyu:pa:g:*`, flushed every minute with the event counts. Organisation analytics adds a group's page when any of its events is in the period.
- **Registration form** (migration `20270116000000_group_form_analytics`). The group's events register through the group's form, so their own form cards would stay empty; a grouped event's Analytics tab shows a note pointing to the group's page instead. The group form is counted like an event's form, on the group: `GroupRegistrationForm` sends steps to `POST /api/form-events` with `g`, question keys and fixed built-in codes only (event choice, minor, guardian, parent's phone, consent, and one shared **Children** entry for every child), and `bookGroupPassesAction` counts the outcome of a request carrying `funnel: true`, once per booking request, with "already registered" counted apart from new bookings. The flag is taken off before the rate limits and the strict booking schema, and counting runs in `after()`, so it never blocks or changes a booking. Owners and admins, previews of an unpublished group, Do Not Track, Global Privacy Control and crawlers are not counted. Counts go through Redis keys `yuyu:fga:*` into `EventGroupFormDailyStat` and `EventGroupFormFieldDailyStat` (cascading from `EventGroup`). See [Event group forms](/features/analytics#event-group-forms).
- **How the group is going** (`loadGroupAnalytics`) shows bookings, passes, places and walk-ins; a funnel from pass to main-entry check-in to activity; walk-ins against pre-booked places; bookings over time; people per booking; children, minors and age buckets; each event's places, waitlist, check-ins and activity uptake; and check-ins per day. It shows counts only, with buckets of 1–4 people shown as "fewer than 5", crew left out, and draft and cancelled events listed but left out of totals. Cancellations are not counted, because a cancelled place is deleted.

### Who can manage groups

Organisation **owners and admins** only (`canManageEvents`); members and co-organisers can't open groups, and on a grouped event's dashboard they see only that registration runs through a group. Creating a group needs a verified email. The actions in `app/actions/event-groups.ts` authenticate, check the role, rate limit (`create` for new groups, `action` for the rest) and call the cores, which scope every group, event and question id by the caller's organisation, so another tenant's ids behave like unknown ones.

### Locking

All paths that could race lock the same rows, always group first, then events in id order, so they never deadlock:

- Adding or removing an event locks the `EventGroup` row, then the `Event` row, and re-checks eligibility under both. Deleting a group locks the group, then every member event in id order.
- Bookings and manage-page adds take `FOR SHARE` on the `EventGroup` row first (`lockGroupShared`), then their events. Walk-in paths lock only the one `Event` row and take no group lock.
- The `Pass` row (`lockPassTx`, `FOR NO KEY UPDATE`) is always taken after the event locks: manage-page adds after their events, and a pass cancellation (through `cancelRsvpForUser`) after the `Event` row `FOR UPDATE`.
- `reserveRsvp`, `updateEvent`, the event question builder and Undo restore take `Event` `FOR UPDATE` before reading `eventGroupId`.
- Bookings and manage-page adds lock their events `FOR NO KEY UPDATE`; check-in commits take `FOR KEY SHARE`; walk-in admission and walk-in undo take `FOR UPDATE`.

## Invariants

- **A grouped event registers only through its group.** Keep the `PASS_REQUIRED` check under the `Event` lock in `reserveRsvp`; never let a new registration path skip it.
- **The QR code opens nothing.** The scan code is for staff check-in only; pages use the view token, changes need the manage token. Never log, audit or send any of the three.
- **A scan never reveals a pass elsewhere.** Unknown codes and other groups' passes answer exactly like an unknown ticket.
- **Never split a booking; never jump the waitlist.** Count places per event under the locks and refuse rather than partially confirm.
- **Bookings never block the door.** Booking locks are `FOR NO KEY UPDATE`, check-in reads `FOR KEY SHARE`; keep the 40/20 caps checked before any lock.
- **Walk-ins are admitted under the `Event` row lock**, created and checked in in one transaction, and overridden only by registration managers or an allowed station.
- **Personal data removal keeps attendance.** Never delete registrations or check-in history in it.
- **Group analytics are counts only.** Never select names, contact emails, scan codes, tokens, guardian details or answers into `loadGroupAnalytics`, and keep small buckets hidden.
- **Counting never touches a booking.** Strip `visit` and `funnel` in `bookGroupPassesAction` before anything reads the request, count only in `after()`, and never count owners and admins. A child's part of the form reports only the shared `b:children` (or a group question's key), never anything per child.

## Making changes

**Add a group setting**: add the `EventGroup` column with a CHECK if bounded, extend `eventGroupInputSchema` and `GROUP_SETTING_DEFAULTS`, write it in `updateEventGroup` under the group lock, add it to the `EVENT_GROUP_UPDATED` audit metadata, and extend `tests/unit/event-group-rules.test.ts`.

**Add a new scanning surface**: call `resolvePassScanCode` after the ordinary ticket lookup, map `not-registered` to `NOT_REGISTERED`, and add a case to `tests/integration/pass-scan.db.test.ts` for another group's pass.

**Show more on the pass page**: add fields to `getPassView` only, never the contact's email, the manage link or other passes in the booking.

## Testing

| Test | Covers |
| --- | --- |
| `tests/unit/event-group-rules.test.ts`, `pass-tokens.test.ts`, `group-pass-guards.test.ts`, `group-pass-pages.test.ts`, `grouped-event-registration.test.ts` | Eligibility and limits, secret formats, `PASS_REQUIRED`, reserved slugs, private pass pages |
| `tests/unit/group-booking-places.test.ts`, `group-pass-action-limits.test.ts`, `pass-manage-link-rate-limit.test.ts`, `activity-overlap.test.ts` | Never-split rule, print links, booking and manage-link limits, overlaps |
| `tests/integration/event-groups.db.test.ts`, `group-passes.db.test.ts`, `group-booking-children.db.test.ts`, `family-units.db.test.ts`, `group-pass-guards.db.test.ts` | Tenant isolation, eligibility under the lock, bookings and waitlists under concurrency, registering children (ages, the parent's phone, consent once, legacy bookings), families as one unit, repeat emails, lost passes |
| `tests/integration/group-short-links.db.test.ts`, `tests/unit/short-link-actions.test.ts`, `short-link-resolve.test.ts` | Group short links: roles and other organisations, unpublished to published, slug change, regeneration, event and group code clashes, deletion |
| `tests/integration/group-booking-door-locks.db.test.ts`, `group-booking-concurrency.db.test.ts`, `group-pass-main-entry-race.db.test.ts`, `group-pass-waitlist-order.db.test.ts` | Caps before any lock, check-in never waiting for a booking, bursts on a small pool, the main-entry race, waitlist order |
| `tests/integration/pass-scan.db.test.ts`, `main-entry-note.db.test.ts`, `walk-in-entry.db.test.ts`, `booking-checkin.db.test.ts`, `booking-checkin-anywhere.db.test.ts` | Scanning everywhere, the note, walk-ins (10 scans for 5 places admit 5), Check in all at the desk and station |
| `tests/integration/group-personal-data.db.test.ts`, `account-export-bookings.db.test.ts` | Removing personal details, the personal data export |
| `tests/unit/event-group-analytics.test.ts`, `tests/integration/event-group-analytics.db.test.ts`, `tests/e2e/group-analytics.spec.ts` | How the group is going: suppression, uptake, the funnel and timeline; organisation scoping, crew and cancelled events left out, no names or secrets |
| `tests/unit/group-booking-visit-credit.test.ts`, `tests/integration/group-page-analytics.db.test.ts`, `tests/e2e/group-page-visits.spec.ts` | Group page visits: the `g` body, owners and admins never counted, unpublished groups never counted, one credit per created booking |
| `tests/unit/form-analytics.test.ts`, `form-funnel-tracker.test.ts`, `tests/integration/group-form-analytics.db.test.ts`, `tests/e2e/group-form-funnel.spec.ts` | Group registration form counting: the `g` body, the group form's built-in codes, children as one `b:children`, booking outcomes counted once with "already registered" apart, owners and admins and unpublished groups never counted, the two cards on the group page and the note on a grouped event's Analytics tab |
| `tests/e2e/guest-answer-filter.spec.ts` | Guests · People on a grouped event opens with **Any answer** and filters by an answer (#161) |
| `tests/e2e/event-groups.spec.ts`, `group-passes.spec.ts`, `group-booking-children.spec.ts`, `phone-country-code.spec.ts`, `walk-in-entry.spec.ts`, `station-check-in-all.spec.ts` | Organiser screens, the form-first group page, registering with children, phone country codes, the pass and manage page, walk-ins, Check in all |

```bash
npx vitest run tests/unit/event-group-rules.test.ts tests/unit/pass-tokens.test.ts tests/unit/group-booking-places.test.ts
npm run test:integration -- tests/integration/group-passes.db.test.ts tests/integration/pass-scan.db.test.ts tests/integration/walk-in-entry.db.test.ts
npx playwright test tests/e2e/group-passes.spec.ts tests/e2e/walk-in-entry.spec.ts
```

## Known limits

- **Crew and pass registrations.** Adding a crew member checks for an existing registration by `guest:<email>` and by account, not by pass, so a booking contact added to a grouped event's crew gets a crew ticket as well as their pass registration. Organisers can remove one of them.
- **Attendance confirmation** ("Are you still coming?") isn't available for grouped events: it asks one question per registration and email, which doesn't fit people sharing a contact's email.
- **Custom emails** go one per address, so for a pass registration the name is the booking's contact and the ticket link is the pass page.

## Further reading

- [EVENT_GROUPS.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/EVENT_GROUPS.md): the design contract
- [Tickets and check-in](/features/tickets-and-check-in) for the commit, fast scan, offline mode and stations
- [Per-day check-in](/features/daily-check-in) for multi-day main entries
- [Registration and RSVP](/features/registration-and-rsvp) for `reserveRsvp` and the waitlist rule
- [Mobile API](/api/mobile-api) for `NOT_REGISTERED`, `notAtMainEntryToday` and the `eventGroup` link
