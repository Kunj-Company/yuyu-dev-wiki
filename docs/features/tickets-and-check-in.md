# Tickets and check-in

Every RSVP carries two separate opaque values: the ticket token (`checkInToken`), which is the attendee's own ticket link, and a check-in code (`scanCode`), which is what the ticket's QR holds and which only lets authorised staff check its holder in (see [Ticket token and check-in code](#ticket-token-and-check-in-code)). Check-in sets `RSVP.checkedInAt` (the projection) and appends an immutable `CheckInEvent` row (the history), from one of five sources: the organiser desk, an offline replay, a PIN-locked door station, or the mobile app (scan or manual). An open ticket page "tears" its QR stub live when that happens. This page covers that write path, the desk, fast scan mode, the realtime fan-out, offline mode, door stations, custom check-in lists and badge printing. Two modules build on it and have their own pages: [per-day check-in](/features/daily-check-in) for multi-day events, and [event groups](/features/event-groups), whose pass QR codes, walk-ins and **Check in all** use the same commit. The one rule to remember: **all entry check-ins go through `commitCheckInProjection`** (or its in-transaction form `commitCheckInProjectionTx`).

## Key files

| Path | Role |
| --- | --- |
| `lib/checkInMutations.ts` | `commitCheckInProjection(Tx)`, `commitUndoCheckInProjection(Tx)`, `commitUndoCheckInProjectionDetailed`: the only writers of `RSVP.checkedInAt` and of per-day check-ins |
| `lib/core/checkin.ts` | Desk cores: `previewCheckInByTokenForUser`, `checkInByTokenForUser`, `...ByRsvpIdForUser`, `undoCheckInForUser`, `lookupAttendeesForCheckInForUser`, `downloadOfflineCheckInRosterForUser`, `syncOfflineCheckInsForUser`, `loadRecentCheckInsForUser`, `fastScanForUser`, `checkInBookingForUser`, `previewWalkInForUser`, `admitWalkInForUser` |
| `lib/checkIn.ts` | `parseCheckInPayload` (QR or pasted ticket URL), `gateCheckInForStatus` (eligibility rules shown to the desk) |
| `lib/core/passScan.ts` | `scannedTicketWhere` (a scanned value to a registration lookup: check-in code or, for older QR codes, ticket token), `badgeQrValue` (what a QR holds), `isOwnScannedCode`, and `resolvePassScanCode`: an event-group pass QR to this event's registration (see [Event groups](/features/event-groups#scanning)) |
| `prisma/migrations/20270212070000_ticket_scan_code/migration.sql` | `ticket_scan_code()`, `RSVP.scanCode`, its CHECK and unique index |
| `lib/checkInDays.ts`, `lib/checkInDayState.ts` | Per-day check-in rules and the desk/station day (see [Per-day check-in](/features/daily-check-in)) |
| `lib/ticketCheckInEvents.ts` | `publishTicketCheckedIn`, `subscribeTicketCheckedIn`: Redis pub/sub or in-process `EventEmitter` |
| `lib/ticketCheckInState.ts`, `lib/ticketStreamRegistry.ts` | Token shape check, `findTicketCheckIn`, the minimal check-in state; bounds on open live streams |
| `app/api/ticket/[token]/events/route.ts`, `status/route.ts`, `download/route.tsx` | SSE stream, status poll, printable ticket (`sharp` + `qrcode`) |
| `components/ticket/ticketCheckInWatcher.ts` | Client watcher behind `useTicketCheckIn`: SSE with backoff, polling fallback |
| `lib/offline-checkin.client.ts` | IndexedDB roster and queue (`yuyu-offline-checkin`, stores `rosters` and `queue`), hash matching, purge and sign-out clean-up |
| `lib/checkInStation.ts`, `lib/stationPin.ts`, `lib/stationPrivacy.ts` | Station PIN hash and encryption, signed proof cookie, automatic switch-off; PIN digit normalisation; masking for station answers |
| `app/actions/checkin-station.ts`, `app/api/check-in/station/route.ts` | Set, rotate, reveal and disable the PIN; the station API |
| `components/checkin/fastScan.ts`, `FastScanStatus.tsx` | Fast scan rules and result screen |
| `lib/checkInListMutations.ts`, `lib/core/checkinLists.ts`, `lib/checkInLists.ts` | Custom lists: `commitListCheckIn`, `commitUndoListCheckIn`, list cores and gate |
| `lib/core/sessionCheckIn.ts`, `lib/sessionCheckIn.ts`, `app/api/check-in/station/lists/route.ts` | Session lists, room mode and lists at the door station (see [Session check-in](/features/session-check-in)) |
| `lib/idCardPrint.ts` | Badge layout maths, paper presets, templates, merge fields |
| `lib/eventDashboard/doorOps.ts`, `app/api/events/[eventId]/analytics/live/route.ts` | Door analytics read from check-in history: **How the door ran** and the **Live now** card's route (see [Analytics](/features/analytics#event-analytics-tab)) |
| `app/ticket/[token]/page.tsx` | Attendee ticket page (redirects a pass registration to its pass page). It also offers **Add to calendar** (`/api/ticket/:token/calendar`), **My agenda**, **Share that you're going** (`/api/ticket/:token/share-card`) shows a **Speaker** chip on a speaker ticket, and gives a confirmed guest of an online event **Join online event** (see [Online meeting links](#online-meeting-links)); see [Calendar feeds](/features/calendar-feeds), [Personal agenda](/features/personal-agenda), [Share kits](/features/share-kits) and [Speaker portal](/features/speaker-portal#speaker-tickets) |
| `lib/onlineJoinLink.ts` | `onlineMeetingUrl`, `ticketJoinUrl` (who gets **Join online event**) and `withoutMeetingLink` (blanks an online event's stored location for public answers) |
| `app/[orgSlug]/[eventSlug]/check-in/page.tsx` | Public PIN-locked station page |
| `components/checkin/*` | Desk UI (`EventCheckInClient`, `CheckInQrScanner`, `CheckInListDesk`, `IdCardPrintDialog`, ...) |

## How it works

### The single write path

```ts
// lib/checkInMutations.ts
function statusesFor(force: boolean): readonly RsvpStatus[] {
  return force ? (["CONFIRMED", "WAITLISTED", "PENDING_APPROVAL"] as const) : (["CONFIRMED"] as const);
}

async function wholeEventCheckInTx(tx: Prisma.TransactionClient, params: CheckInParams): Promise<CheckInCommitResult> {
  const updated = await tx.rSVP.updateMany({
    where: { id: params.rsvpId, checkedInAt: null, status: { in: [...statusesFor(params.force)] } },
    data: { checkedInAt: params.checkedInAt },
  });
  if (updated.count === 1) {
    await tx.checkInEvent.create({
      data: {
        rsvpId: params.rsvpId,
        actorUserId: params.actorUserId,
        action: "CHECKED_IN",
        source: params.source,
        occurredAt: params.checkedInAt,
      },
    });
    return { state: "checked-in", checkedInAt: params.checkedInAt };
  }
  // ...re-read: "missing", "already-checked-in" or "ineligible"
}
```

Eligibility lives **inside** the conditional write, so a status change or cancellation that races the scan can never be admitted from a stale preview. Zero rows updated means the commit re-reads and returns `already-checked-in`, `ineligible` or `missing`.

Before writing, `commitCheckInProjectionTx` re-reads the event's check-in mode (per-day setting, dates, time zone, day start) with `SELECT ... FOR KEY SHARE` (`lockCheckInMode`). Turning per-day check-in on or off and editing the event take the `Event` row `FOR UPDATE`, which conflicts with it, so a scan that raced such a change writes nothing and returns `settings-changed` ("Check-in settings changed. Try again."). `FOR KEY SHARE` does not conflict with the `FOR NO KEY UPDATE` an event-group booking holds while it counts places, so a door scan never waits for a booking. For a per-day event the commit writes one `RsvpDayCheckIn` row instead; see [Per-day check-in](/features/daily-check-in#check-in-and-undo).

Only on a real transition, after commit, it calls `publishTicketCheckedIn` and `emitWebhookEvent({ type: "checkin.created" })` (with a `day` for per-day events). The `...Tx` forms run inside a caller's transaction (walk-in admission uses this) and return an `afterCommit()` callback for those side effects. `commitUndoCheckInProjection` mirrors the commit: conditional clear, a `CHECK_IN_UNDONE` history row, then `checkin.undone`. Undoing the last check-in of a walk-in registration also deletes that registration inside the same transaction (see [Walk-in entry](/features/event-groups#walk-in-entry)); `commitUndoCheckInProjectionDetailed` reports `walkInRemoved`.

`CheckInSource` is `"online" | "offline-sync" | "venue-station" | "mobile-scan" | "mobile-manual" | "api"` (`api` for a [machine API](/api/machine-api#writes) or MCP check-in, which also records `CheckInEvent.actorApiClientId`) and must match the `CheckInEvent_known_source` CHECK constraint (and `RsvpDayCheckIn_known_source`, which also allows `enable-backfill`).

Callers apply `gateCheckInForStatus(status, force)` first to give the desk a useful message: `CONFIRMED` passes, `WAITLISTED` needs Override (`force`), `PENDING_APPROVAL` and `REJECTED` are blocked. The commit's `force` list is the database-level backstop.

### Ticket token and check-in code

A QR code is photographed, printed on a badge and shown at the door, so it is not the link that opens the ticket. Every registration has two values:

| Value | Where it is | What it allows |
| --- | --- | --- |
| Ticket token (`RSVP.checkInToken`) | The guest's own ticket link, `/ticket/:token`, sent by email and shown under Account → Registrations | Everything on the ticket page |
| Check-in code (`RSVP.scanCode`, `yyp_t_` plus 27 base64url characters) | The QR: the ticket page, the downloaded ticket image, Apple and Google wallet passes, printed badges and ID cards | Being checked in by that event's authorised check-in staff. It opens no page and reads nothing |

- The code comes from the database function `ticket_scan_code()`, the column's default, so every insert path gets one. The `RSVP_scan_code_shape` CHECK and the unique index `RSVP_scanCode_key` keep the column to well-formed, distinct codes. Removing a registration (or a team) and restoring it with Undo keeps its code.
- **Lookups are separate.** Check-in resolves a scanned value through `scannedTicketWhere` (`lib/core/passScan.ts`): the desk (scan, typed code, fast scan), the PIN station, check-in lists and rooms, crew shift scans and the mobile check-in routes. Event and organisation binding and the status rules are unchanged.
- **Tickets issued earlier keep working.** A QR printed, downloaded or saved to a wallet before check-in codes existed holds the ticket token, so check-in accepts the ticket token as well. The two shapes never overlap, so one indexed lookup resolves either. The ticket token is not rotated: such an older copy still contains the ticket link and should be treated like it.
- **Staff surfaces carry the check-in code or its hash**: desk and station results (`checkInQrToken`), badge print batches and offline rosters. Organisers with the registration-management or export permission still see ticket links (**Copy ticket**, the "Ticket URL" CSV column), which are separate permissions from `CHECK_IN`.
- The code's shape also satisfies the event-group pass code shape, so a client that hashes pass-shaped scans finds it among a roster's `passScanCodeHash` values. `isTicketScanCodeShape` tells the two apart, so a ticket's code is never resolved as a pass or offered walk-in entry.
- Check-in codes are never logged, audited, sent to webhooks, integrations or the machine API, or put in error messages.

### Desk

`/dashboard/:orgSlug/event/:eventId/check-in` uses the cores in `lib/core/checkin.ts`, which require organisation owner/admin or the exact `CHECK_IN` grant (`canAccessEvent(..., EventPermission.CHECK_IN)`) and apply the `checkinUser` rate limit (300 a minute per operator, never per venue IP, because every gate device shares the venue network). Preview then confirm (`previewCheckInByTokenForUser` → `checkInByTokenForUser`) keeps scanning fast while the commit re-checks everything. Recent check-ins are keyset-paged.

What the desk also does, each covered on its own page:

- **Pass QR codes.** A scan that matches no registration by check-in code or ticket token is tried as an event-group pass (`resolvePassScanCode`), resolving to this event's own registration for that pass. A pass with no registration here answers **Not registered for this event** (`NOT_REGISTERED`), unless the event takes walk-ins.
- **Main-entry note.** At an activity in a group, a small **Not checked in at main entry today** note on the confirm dialog and result panel; it never blocks entry.
- **Check in all.** For a pass registration the confirm window lists **Also in this booking**, and `checkInBookingForUser` checks in each confirmed companion through the ordinary commit (never an override).
- **Walk-ins.** At a grouped event that takes walk-ins, `previewWalkIn` / `admitWalkIn` add and check in a pass holder under the `Event` row lock. Only registration managers can override a full event.
- **Add walk-in.** At a one-off event outside a group that takes walk-ins, **Add walk-in** registers, confirms and checks in someone by name, optional email and the Ask at the door questions (`addWalkInForUser`), under the same lock and override rule.
- **Crew shifts.** At an event with volunteer shifts, a **Crew shifts** tab (`?mode=shifts`) checks crew in and out of their current shift; it never changes entry check-in.
- **Event day.** On a per-day event the desk picks the day (`?day=`), and results, counts, Recent and Undo are per day.

The first four are in [Event groups](/features/event-groups); **Add walk-in** in [On-the-spot registration](/features/walk-ins); crew shifts in [Volunteer shifts](/features/volunteer-shifts); the last in [Per-day check-in](/features/daily-check-in).

### Fast scan mode

A per-device switch, **Fast scan**, on the signed-in desk and the PIN door station (off by default, stored in `localStorage` under `yuyu.checkIn.fastScan`, never on the server). With it on, each scan makes one call with no confirm tap: `fastScan` (`fastScanForUser`) at the desk, the station's `fastScan` action at the station.

- A ticket, or a pass registered here, is checked in as a confirmed preview would be. At an event that takes walk-ins (at the station, only with **Door station can add walk-ins**) a pass goes through `admitWalkIn`.
- Fast scan **never** uses the waitlist override or the capacity override; those stay in the normal flow.
- The result shows for `FAST_SCAN_RESULT_MS` (1.2 s) as **Checked in**, **Added and checked in**, **Already checked in**, **Full** with the count, **Not registered** or **Not checked in** with the reason. Each result has its own icon, words, tone and vibration pattern, so it never relies on colour alone, and is announced as an `aria-live` status. Sound has its own per-device switch.
- The same code is ignored for `FAST_SCAN_REPEAT_MS` (4 s), and scans are ignored while a result is on screen or a request is in flight. A typed code is never held back.
- A live count ("18 of 20 checked in") and **Undo last scan** (the ordinary undo) stay on screen. Badge printing needs the normal flow.

The rules are pure functions in `components/checkin/fastScan.ts`, covered by `tests/unit/fast-scan.test.ts`.

### Live ticket tear

```mermaid
sequenceDiagram
  participant Desk as Desk, station or app
  participant Core as commitCheckInProjection
  participant DB as PostgreSQL
  participant Bus as Redis pub/sub or EventEmitter
  participant SSE as /api/ticket/token/events
  participant Phone as Ticket page
  Phone->>SSE: open stream, ticketEvents limit 60 per min per IP
  SSE-->>Phone: event state, checkedIn false
  Desk->>Core: rsvpId, source, force, day
  Core->>DB: re-read mode FOR KEY SHARE, conditional update and history insert
  Core-->>Bus: after commit, publish on yuyu:ticket-checkin:rsvpId
  Core-->>Core: emitWebhookEvent checkin.created
  Bus-->>SSE: message
  SSE-->>Phone: event checked-in, tear the QR
```

- Channels are `yuyu:ticket-checkin:` + RSVP id. The ticket token never enters Redis, its monitoring or logs. The message is `{ checkedInAt }`, plus `day` (`YYYY-MM-DD`) on per-day events.
- With `REDIS_URL`, one lazily created subscriber connection per process is shared with per-channel reference counting. Without Redis, an `EventEmitter` stored on `globalThis` under `Symbol.for("yuyu.ticketCheckInEmitter")` is used, which only reaches viewers on the same instance.
- Publishing is fire-and-forget and never throws; a failed Redis publish falls back to local dispatch.
- The SSE route sends a `: ping` every 25 s, closes after 10 minutes, and sets `X-Accel-Buffering: no`. The client watcher re-checks `/status` every 15 s while the stream is open and polls every 4 s when SSE is unavailable.
- Open streams are bounded per process (`lib/ticketStreamRegistry.ts`): at most 4 per ticket (a further one replaces the oldest), 200 per client address unless `TICKET_STREAMS_PER_ADDRESS` says otherwise (a further one gets 429 and the page falls back to its status check), and 5,000 in all (a new stream replaces the oldest of the busiest address).
- `/status` returns only `{ checkedIn, checkedInAt }` (`ticketStatus`, 120/min per IP); malformed or unknown tokens get an empty 404. On a [per-day](/features/daily-check-in#surfaces) event both routes describe today's check-in and add `day` and `days`.
- `/ticket/:token` for an event-group pass registration redirects to the pass page (`/pass/:viewToken`), whose QR works at every event in the group.

### Offline mode

`downloadOfflineCheckInRosterForUser` returns the roster to `CHECK_IN` holders only. Since roster version 5 the web desk's rows carry hashes (SHA-256, hex) instead of the values themselves, and since version 6 (`OFFLINE_ROSTER_VERSION`) there are three: `scanCodeHash` (the check-in code, which new QR codes hold), `ticketTokenHash` (the ticket token, which QR codes issued earlier hold) and `passScanCodeHash`. The desk hashes each scan with Web Crypto (`hashOfflineCode`) before matching (`matchOfflineAttendee`). Offline, a badge is printed only for a pass or a scanned check-in code (`offlineBadgeQr`), never from a ticket token. A roster saved before version 6 holds no hash of the new codes, so a new QR answers "The saved list is out of date. Connect and select Refresh roster.": staff must download the roster again after the upgrade. The mobile roster (`includeRawScanCodes`) also carries raw fields, deprecated in mobile contract 1.4.0 in favour of the hashes: `passScanCode`, and `ticketToken`, which since contract 1.12.0 holds the check-in code and never the ticket token ([Mobile API](/api/mobile-api#offline-roster-and-sync)).

`lib/offline-checkin.client.ts` keeps the roster and a queue of pending check-ins in IndexedDB. Rosters live 24 hours: `purgeExpiredOfflineRosters` deletes every expired one when a desk loads, and `clearOfflineCheckInRosters` removes all of them at sign-out (`lib/signOut.client.ts`), so the next person on a shared device can't read them. Queued check-ins hold only registration ids and times, so they stay and sync later.

`syncOfflineCheckInsForUser` replays the queue through `commitCheckInProjection` with source `offline-sync`. It refuses duplicates in the batch, RSVPs from another event, and times outside the event window (from 24 h before the start to the earlier of now + 5 min and 1 h after the end). A queued check-in whose scan time is not before the latest undo of the same registration (and day, on per-day events) in the door log (`CheckInEvent` with `CHECK_IN_UNDONE`) is not applied: it is returned in `failed` with `OFFLINE_CHECK_IN_UNDONE_LATER` ("This check-in was undone after it was scanned offline, so it wasn't applied. Check the guest in again if they are here.") and is also listed in `completedMutationIds`, so the web desk drops it from its queue. The scan time is the device's clock. The web desk shows each failed item's reason with the guest's name. The mobile sync route leaves such an item out of `completedMutationIds`, so the Yuyu app keeps it queued with the reason (no contract change). Items already on record are answered from one set-based read, with no transaction. Each remaining write is charged against the per-user `checkinSync` bucket (300 a minute, kept apart from `checkinUser` so a backlog never refuses live scans); items over the allowance stay queued with a message. The web desk sends at most 200 items per call (`OFFLINE_SYNC_BATCH`).

The roster also says whether the event is grouped (`isGrouped`) and takes walk-ins (`walkIns`), gives pass registrations a per-event `bookingKey` for offline **Check in all**, and carries per-day state for per-day events. Walk-ins always need a connection.

### PIN-locked door stations

`/:orgSlug/:eventSlug/check-in` lets volunteers without an account check people in.

- **Managing the PIN.** `createOrRotateCheckInStation`, `revealCheckInStationPin` and `disableCheckInStation` need `events.manage` (`requireOrgPermission(..., "events.manage")`) and a recent sign-in (`hasRecentAuthentication`). PINs are 8 digits from `crypto.randomInt`, stored as a bcrypt hash (`checkInStationPinHash`) plus an AES-256-GCM copy (`checkInStationPinEncrypted`) so admins can reveal it. New copies are written in the `v3` form, with a domain-separated key and the event id as associated data, so a stored copy only decrypts for its own event; `v1` and `v2` copies are still read and are replaced at the next rotation (`lib/checkInStation.ts`, `lib/aesGcm.ts`). `normalizeStationPin` accepts ASCII, Arabic-Indic, Extended Arabic-Indic and Devanagari digits and keeps the first eight.
- **When it works.** There are no opening hours: the PIN works whenever the station is on. A station switches itself off 7 days after the event ends (`STATION_AUTO_OFF_AFTER_END_MS`, `isStationExpired`). While it is off this way, a new PIN can't be set (`STATION_EXPIRED_MESSAGE`), though an admin can still turn the station off to delete the stored PIN. Because the check is derived from the end date on every request, moving the end date later switches the station back on by itself, with the same PIN, until 7 days after the new end.
- **Unlock.** `POST /api/check-in/station` with `action: "unlock"` sets an HMAC-signed proof cookie (`yuyu.check-in-station.v2`, `SameSite=Strict`) bound to event id, `checkInStationSecretVersion` and expiry. The proof works for 24 hours (`CHECK_IN_STATION_SESSION_MS`); the cookie itself lives 30 days longer (`STATION_DEVICE_REMEMBERED_MS`, `stationProofCookieExpiresAt`) only so the device can be recognised at its next unlock. An expired proof never opens the station: the page, the API and `proxy.ts` all check the expiry. Rotating or disabling bumps the version and invalidates every proof. Successful unlocks are audited as `CHECK_IN_STATION_UNLOCKED` (event and organisation only).
- **Wrong-PIN limits** (`lib/rateLimit.ts`, `app/api/check-in/station/route.ts`). Every unlock attempt is first counted per client address across all events (`checkinStationUnlockIp`, 30 a minute). Then, for the current PIN version:
  - a new device is limited per address and event (`checkinStationPin`, 5 attempts a minute) and its wrong PINs count against the address cap (`checkinStationPinIpFailures`, 10 an hour) and the event ceiling (`checkinStationPinFailures`, 50 an hour from every address together);
  - a device that unlocked this event with the current PIN before (a correctly signed proof for the same event and PIN version, even one that expired up to 30 days ago: `earlierStationUnlockKey`) and a signed-in account with the event's `CHECK_IN` access each get their own allowance, keyed by device or account and PIN version (5 attempts a minute, 10 wrong PINs an hour), and are neither counted towards nor refused by the event ceiling or the address limits. The PIN is still required, and a new PIN forgets every device. The Yuyu Android app's station mode keeps its station cookie only while the station screen is open and sends no web session, so it gets neither allowance.

  Each attempt is reserved atomically before bcrypt and given back when the PIN is right, so parallel guesses can't overshoot. When the event ceiling is reached the station refuses new devices for up to an hour. Devices that are already unlocked keep working, and **setting a new PIN reopens it at once**. The lock is audited (`CHECK_IN_STATION_PIN_LOCKED` with the version), raises an operations alert, and the Check-in tab says to change the PIN. A 429 carries `Retry-After: 60` and `Cache-Control: no-store`.
- **Every station looks alike until unlocked.** An unknown event, a station that is off or expired, and a draft, offline or cancelled event are answered by the API exactly like a wrong PIN: the same limiters (keyed by a digest of the requested slugs), the same requester lookup (its answer ignored where there is no station), one bcrypt comparison against a fixed hash, and a 401. Other actions without a valid proof get the same 401. The station page (`app/[orgSlug]/[eventSlug]/check-in/page.tsx`) checks the proof's signature before any database read and, without a valid proof, shows every address under an existing organisation the same PIN form with the same status and no event details; the unlock API decides. An unknown organisation is a 404, as for every organiser page.
- **After unlock.** Each request is limited per unlocked device (`checkinStation`, 300 a minute), not per venue IP. It commits with source `venue-station` and `actorUserId: null`.
- **The day.** The station never accepts a day from the browser (the strict body schema has no `day`, so sending one is a 400); on per-day events it always uses today's operating day.
- **What it shows.** Search (`lookup`, 12 results) matches names, or one whole email address exactly (case-insensitive), so masked emails can't be rebuilt from substrings. Emails are masked (`lib/stationPrivacy.ts`) except for the guest whose code this request scanned. Registration answers other than the organiser's door details (`checkInDetails`) are returned only for that scanned guest too, and the badge QR (`checkInQrToken`) only when the request itself supplied one of that guest's codes (`isOwnScannedCode`), or for a pass (the pass scan code). The value returned is always the check-in code, also when an older QR holding the ticket token was scanned, so a badge printed from that scan no longer carries the ticket link. Booking companions show masked names, status and check-in state only.
- **Overrides.** The station accepts `force` (the waitlist override) only when the event's **Door station can add walk-ins when full** switch (`stationCanOverrideCapacity`) is on; otherwise it hides the switch and refuses.
- **Undo at the station.** The station undoes only a check-in a door station made in the last 10 minutes (`STATION_UNDO_WINDOW_MS`, passed as `stationSince`). `commitUndoCheckInProjectionTx` checks it under the registration's row lock inside the undo transaction, for whole-event and per-day check-ins alike; anything else gets a 409 with `STATION_UNDO_REFUSED` ("The door station can only undo check-ins it made in the last 10 minutes. Ask an organiser to undo this one at the check-in desk."). Undoing a walk-in at the station deletes its registration only when a door station added it within that window. Recent check-ins and search results at the station carry `stationMayUndo`, and the station shows **Undo** only on those rows. Desk, mobile and machine API undo have no such window.
- **Lists and rooms.** `POST /api/check-in/station/lists` checks guests into the organisers' lists an admin opened at the station and, with **Door station can check in to sessions**, into the session running in a room. It takes only a scanned or typed code, never an RSVP id, under the same proof, rules, limit and undo window ([Session check-in](/features/session-check-in#door-station)).
- **Request hygiene.** The route checks same-origin and `application/json` first (`refuseCrossSiteJsonMutation`, 403 or 415) and reads at most 16 KiB of body (`readBoundedJson`, 413 beyond).

### Online meeting links

For an online event, `Event.location` holds the meeting link, which organisers may expect only their guests to get. It appears in one place: the guest's own ticket page, which is a private bearer link served with `referrer: no-referrer`.

- `ticketJoinUrl` returns the link only for a `CONFIRMED` registration of an online event that is not cancelled and has not ended, and only when the location passes `safeHttpUrl` (http or https). The ticket page then shows a primary **Join online event** button (`target="_blank"`, `rel="noopener noreferrer"`, an sr-only "(opens in a new tab)") and makes **Add to calendar** secondary.
- Waitlisted and pending registrations see "Online event" and are told the link comes with confirmation. Declined registrations see "Online event" only. An older online event whose location is plain text shows that text to confirmed guests only.
- The public event page says "Online event" and, when there is a meeting link, "The joining link is on your ticket". `EventWebsiteShell` is a server component and passes no location to a client component.
- The other public surfaces say "Online" or send an empty location. Structured data, public calendar links and feeds, and the group page use `publicEventLocation`. The organisation page's event list (a client component), `GET /api/search` and the anonymous mobile reads use `withoutMeetingLink`.

### Custom check-in lists

Lists such as "Swag" or "Lunch – Day 1" use separate models: `CheckInList`, `CheckInListRecord` (unique per list and RSVP) and `CheckInListEvent` history. `commitListCheckIn` locks the RSVP row `FOR UPDATE`, share-locks the list `FOR SHARE` (so it cannot be archived mid-scan), applies `gateListCheckIn` (the entry gate plus an optional `requiresEntryCheckIn`) and writes record and history. It **never** touches `RSVP.checkedInAt`, `CheckInEvent` or the realtime channel. Pass QR codes resolve through `resolvePassScanCode` here too. On a per-day event a list can be tied to one day (`CheckInList.eventDay`), and "Only after entry check-in" then means entry on that day. Setting up lists needs `EDIT_DETAILS`; scanning into them needs `CHECK_IN` (`lib/core/checkinLists.ts`).

**Session lists.** With **Track attendance at sessions** on, every published programme session gets a list of its own (`CheckInList.sessionId`), kept in step with the programme by `syncSessionCheckInLists` and never edited by hand. Room mode (`?room=<trackId>`) sends each scan to the session running in that room now, chosen on the server. Organisers' own lists can also be opened at the PIN door station (`CheckInList.stationEnabled`), and the Yuyu app checks guests into lists and rooms from mobile contract 1.9.0. See [Session check-in](/features/session-check-in).

### Badge printing

`lib/idCardPrint.ts` holds the print model: blank paper or pre-printed cards (`stock`), templates (Classic, Bold, Minimal), `ID_CARD_PAPER_PRESETS` (A6 and other stocks), `fitTextSizePt` for shrinking long names, `normalizeIdCardPrintSettings`, and the <code v-pre>{{team}}</code> merge field (`ID_CARD_TEAM_MERGE_FIELD`). Each desk keeps a working copy of the design in its browser, and **Save for all desks** makes it the event's shared design (`EventBadgeDesign`), which every desk and the PIN door station print with. **Print badges in bulk** prints filtered print runs of up to 5,000 badges. Both are on [Badges & bulk printing](/features/badges). The QR is generated locally. Its value is `badgeQrValue`: the registration's check-in code, or for a pass registration the pass scan code, so the badge works at every event in the group. It is never the ticket token. Fast scan skips badge printing.

### Door analytics

The event Analytics tab reads check-in history; it never writes it. Two parts come from here:

- **How the door ran** (`loadDoorOps`) counts every `CheckInEvent` of the event in PostgreSQL. It shows check-ins and undos per minute, the busiest minute and the best five minutes, and the source folded into check-in desk, Yuyu app, door station or offline sync. It also counts staff, and adds a row per day on per-day events and per check-in list (from `CheckInListEvent`). `CheckInEvent` has no event id, so the history is reached through the event's registrations. A walk-in whose only check-in was undone is deleted with its registration, so its two history rows fall out of the count.
- **Live now** polls `GET /api/events/:eventId/analytics/live` every 15 seconds while the tab is visible, from two hours before the start until the end. It shows checked in against going (today's day on per-day events), arrivals in the last 15 minutes and the last hour, and open list progress. The route answers only `canViewAnalytics` viewers and returns counts only. It is limited per user (`analyticsLive`) before any lookup, and gives every refusal the same empty `404`.

Session lists are left out of **How the door ran** and **Live now**; the tab's **Session attendance** card counts them instead ([Session check-in](/features/session-check-in#analytics)).

Staff names (never emails) appear only to organisation owners and admins. Walk-in admission and the undo that deletes a walk-in name their status-history reason (`walk-in`, `walk-in-undo`) with `setRsvpChangeReason` in the same transaction; see [Registration and RSVP](/features/registration-and-rsvp#status-history).

## Invariants

- **One entry write path.** Every write to `RSVP.checkedInAt` and `RsvpDayCheckIn` goes through `commitCheckInProjection(Tx)` / `commitUndoCheckInProjection(Tx)`. Never `update` the column directly. Covered by `tests/integration/check-in.db.test.ts` (one history entry for concurrent scans and undo, eligibility in the write) and `tests/unit/ticket-check-in-publish.test.ts`.
- **Eligibility in the `WHERE` clause.** Do not move the status check into a prior read.
- **Mode re-checked in the commit.** The day is resolved before the transaction; the commit re-reads the mode `FOR KEY SHARE` and refuses with `settings-changed` if it no longer fits. Anything that changes the per-day setting, dates or time zone must take the `Event` row `FOR UPDATE` explicitly.
- **New sources need the constraint.** Add a value to `CheckInSource` and to `CheckInEvent_known_source` (and `RsvpDayCheckIn_known_source`) in a migration, together.
- **Publish after commit, best effort.** A realtime or webhook failure must never fail a check-in.
- **A QR never holds the ticket token.** Every QR Yuyu draws (ticket page, downloaded image, wallet pass, badge, desk and station results) comes from `badgeQrValue`. Only check-in surfaces resolve a scanned value with `scannedTicketWhere`; the ticket page and every ticket action look up `checkInToken` alone, so a check-in code opens and changes nothing. `tests/unit/ticket-qr-value.test.ts` fails when a QR is fed from the ticket token or a registration is looked up by its check-in code outside check-in.
- **Channels keyed by RSVP id.** Ticket tokens, check-in codes and pass scan codes are never logged: never log them, never use them as channel names, and return only check-in state from `/status` and `/events`.
- **Rosters only for `CHECK_IN` holders, hashed on the web.** The web offline desk never receives raw ticket tokens, check-in codes or pass codes, and no roster, web or mobile, carries a ticket token. Stations never receive rosters, exports, PINs or proofs.
- **The station decides its own day and override.** Never accept a day from the station client, and accept `force` only with `stationCanOverrideCapacity`.
- **A missing station looks like a wrong PIN.** Keep the same limiters, requester lookup, bcrypt work and status code for unknown, off, expired and unpublished stations, and the same PIN form on the page. Check the proof's signature before any database read.
- **The station undoes only its own recent check-ins.** Pass `stationSince` from every station undo path, and check it under the registration's row lock in the undo transaction.
- **An undo outlasts an older offline scan.** Offline sync never applies a queued check-in scanned before the latest undo of the same registration and day.
- **Fast scan never overrides.** No waitlist or capacity override without the confirm step.
- **Lists are independent of entry.** List check-ins never change entry state, and entry check-in never writes list records.
- **The meeting link stays on the ticket.** Never send an online event's `location` to a public page's client component, a public API answer or a feed: use `publicEventLocation` or `withoutMeetingLink`. Only `ticketJoinUrl` decides who sees the link. Covered by `tests/unit/online-join-link.test.ts`, `search-route.test.ts` and `mobile-public-online-location.test.ts`.
- **Shared singletons on `globalThis`.** The in-process emitter must be shared between the Server Action and route-handler bundles, so it lives under a `Symbol.for` key.

## Making changes

**Add a new check-in surface** (for example a kiosk API)

1. Authenticate and authorise (or verify a capability) at the boundary, rate limit per operator or device rather than per venue IP, and resolve the RSVP scoped to the event (try `resolvePassScanCode` when the event is grouped).
2. Call `gateCheckInForStatus` for a user-facing message.
3. Resolve the day with `deskCheckInDay` or `stationCheckInDay` and commit with `commitCheckInProjection({ rsvpId, actorUserId, source, checkedInAt, force, day })`. Handle `settings-changed`.
4. If you need a new `source`, extend `CheckInSource` and the CHECK constraints in one migration (see [Change the schema](/guides/change-the-schema)).
5. Add tests mirroring `tests/unit/check-in-station-route.test.ts` and an integration case in `check-in.db.test.ts`.

**Show more on the live ticket**: don't. The SSE payload is deliberately `{ checkedInAt }` (plus `day` on per-day events). Render extra data server-side on reload instead.

**Return more from the station**: only for the guest the request scanned; mask everyone else, and never return another guest's email, ticket token or scan code (`tests/integration/check-in-station-hardening.db.test.ts`).

**Add a list feature**: change `gateListCheckIn` in `lib/checkInLists.ts` and keep the lock order in `commitListCheckIn` (RSVP `FOR UPDATE`, then list `FOR SHARE`).

## Testing

| Test | Covers |
| --- | --- |
| `tests/unit/ticket-check-in-events.test.ts`, `ticket-check-in-publish.test.ts`, `ticket-check-in-routes.test.ts`, `ticket-check-in-watcher.test.ts`, `use-ticket-check-in.test.ts` | Live ticket |
| `tests/unit/check-in-station.test.ts`, `check-in-station-actions.test.ts`, `check-in-station-route.test.ts`, `station-pin.test.ts` | Stations |
| `tests/integration/check-in-station-hardening.db.test.ts`, `station-auto-off.db.test.ts` | PIN ceiling under parallel guesses, a new PIN reopening, unlock audit, "no station" like a wrong PIN, search and answer limits, the override switch, automatic switch-off |
| `tests/integration/station-undo-and-lockout.db.test.ts`, `tests/unit/offline-sync-attention.test.ts` | The station page's answers and no database read for a bad proof, the known-device and staff allowances, the station undo window for whole-event, per-day and list check-ins, `stationMayUndo`, walk-in removal, offline replay after an undo, the web desk's failure message |
| `tests/unit/fast-scan.test.ts`, `tests/integration/fast-scan.db.test.ts` | Fast scan results, repeats, count; no override, walk-ins until full, the station |
| `tests/unit/ticket-qr-value.test.ts`, `tests/integration/ticket-scan-code.db.test.ts` | The QR never holds the ticket token; check-in codes at the desk, station, lists, rooms and crew shifts; older QR codes; Undo keeps the code |
| `tests/unit/offline-pass-match.test.ts`, `tests/integration/offline-sync-cost.db.test.ts`, `pass-scan.db.test.ts` | Hash matching, older rosters, per-item sync charging, no raw tokens in the web roster |
| `tests/unit/check-in-lists.test.ts`, `check-in-details.test.ts`, `check-in-refresh.test.ts`, `id-card-print.test.ts` | Lists, desk details, badges |
| `tests/integration/check-in.db.test.ts`, `check-in-lists.db.test.ts` | Concurrency and eligibility against PostgreSQL |
| `tests/unit/event-analytics-door.test.ts`, `event-analytics-live-route.test.ts`, `tests/integration/event-analytics-door.db.test.ts`, `tests/e2e/door-analytics-live.spec.ts` | Door analytics: peaks, sources, staff names for admins only, the live route's empty `404`s and per-user limit |
| `tests/e2e/check-in-lists.spec.ts`, `fast-scan.spec.ts`, `public-smoke.spec.ts` | Desk, fast scan and ticket flows |

```bash
npx vitest run tests/unit/ticket-check-in-publish.test.ts tests/unit/check-in-station-route.test.ts tests/unit/fast-scan.test.ts
npm run test:integration -- tests/integration/check-in.db.test.ts tests/integration/check-in-station-hardening.db.test.ts tests/integration/offline-sync-cost.db.test.ts
npx playwright test tests/e2e/check-in-lists.spec.ts tests/e2e/fast-scan.spec.ts
```

Release testing should exercise the live tear with and without Redis and behind the production reverse proxy (nginx needs `proxy_buffering off` for `text/event-stream`).

## Further reading

- [FEATURES.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/FEATURES.md) (tickets and check-in), [SECURITY.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/SECURITY.md) and [TESTING.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/TESTING.md)
- [Per-day check-in](/features/daily-check-in) and [Event groups](/features/event-groups) (pass scanning, walk-ins, Check in all)
- [On-the-spot registration](/features/walk-ins), [Badges & bulk printing](/features/badges), [Wallet passes](/features/wallet-passes), [Volunteer shifts](/features/volunteer-shifts)
- [Realtime](/architecture/realtime) for the SSE and Redis details
- [Permissions](/architecture/permissions) for `CHECK_IN` and `EDIT_DETAILS`
- [Registration and RSVP](/features/registration-and-rsvp), [Crew](/features/crew)
