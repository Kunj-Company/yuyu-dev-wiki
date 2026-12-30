# Per-day check-in

A one-off event that runs over several days can check people in once **per day** instead of once for the whole event: someone who came on Day 1 is scanned again on Day 2, and each day keeps its own count, history and undo. The setting (`Event.dailyCheckIn`) is off by default; single-day events, and multi-day events that leave it off, check in exactly as described in [Tickets and check-in](/features/tickets-and-check-in). Recurring series are out of scope (each occurrence already has one date), and custom check-in lists stay separate, though each list can be tied to one day.

The one idea to keep: `RSVP.checkedInAt` still means "has come in". On a per-day event it is the earliest day check-in still on record, so every reader of it (the cancel guard, team rules, broadcasts, dashboards, certificates, older apps) keeps working. "Checked in today" is never stored on the registration, so nothing resets overnight.

## Key files

| Path | Role |
| --- | --- |
| `lib/checkInDays.ts` | Pure day rules with no server imports, shared with the offline client: `operatingDayOf`, `eventCheckInDays`, `currentCheckInDay`, `resolveCheckInDay`, `dailyCheckInIneligibility`, `isFutureCheckInDay`, `eventOperatingDayRange`, `MAX_CHECK_IN_DAYS` (31), `DEFAULT_CHECK_IN_DAY_START_MINUTE` (240) |
| `lib/eventRelativeDay.ts` | `eventRelativeDay`: the dashboard header chip ("Today · Day 2 of 3") from the same operating days |
| `lib/checkInDayState.ts` | `deskCheckInDay`, `stationCheckInDay`, per-day times and stats, a list's entry day |
| `lib/core/checkInDays.ts` | `setDailyCheckInForUser` (the setting), `eventDayCheckInGuard` (used by `updateEvent`) |
| `lib/checkInMutations.ts` | `dayCheckInTx`, `dayUndoTx` behind `commitCheckInProjection(Tx)` and `commitUndoCheckInProjection(Tx)` |
| `lib/offline-checkin.client.ts` | `offlineRosterDay`, `offlineRosterNeedsRefresh`, per-day queue de-duplication |
| `prisma/migrations/20261225000000_daily_check_in/migration.sql` | `RsvpDayCheckIn`, the `Event` columns, `CheckInEvent.day`, `CheckInList.eventDay` |

## How it works

### Data model

| Model / field | Meaning |
| --- | --- |
| `Event.dailyCheckIn` | The setting, default `false` |
| `Event.checkInDayStartMinute` | When a new check-in day starts, in minutes after local midnight in the event's time zone. Default 240 (04:00); the `Event_check_in_day_start_range` CHECK keeps it in 0–720 |
| `RsvpDayCheckIn` | One entry check-in for one registration on one day: `eventId`, `rsvpId`, `day` (a `DATE`), `checkedInAt`, `actorUserId`, `source`. Unique on (`rsvpId`, `day`); cascades from `Event` and `RSVP`; `RsvpDayCheckIn_known_source` allows the entry sources plus `enable-backfill` |
| `CheckInEvent.day` | The day a check-in or undo applied to; `NULL` for whole-event check-ins |
| `CheckInList.eventDay` | Ties a custom check-in list to one event day |

### Days

- **Operating day.** A calendar date in the event's time zone that begins at `checkInDayStartMinute`. With the default 04:00, someone scanned at 01:30 after an evening session counts for the evening before. Days come from wall-clock parts, never from adding 24 hours, so clock changes can't shift them.
- **The event's days** run from Day 1, the local date the event starts on, to the operating day just before the end, each labelled like "Day 2 · Sun 7 Mar". At most 31. An event that starts before the day-start time gets no phantom Day 1 on the previous date.
- **Eligibility.** The setting can be turned on only when the event has 2 to 31 days. An event that crosses midnight once (18:00 to 02:00) is still one day with the default day start.
- **Today** (`currentCheckInDay`) clamps to the event: before Day 1 counts as Day 1, after the last day as the last day.
- **The header chip.** The event overview, check-in desk and schedule headers use `eventRelativeDay`, which reads "Today" on every day of a running event, or "Today · Day 2 of 3" when it spans several operating days, with or without the per-day setting. Before the event it counts calendar days to the start, after it days since the end.
- **Choosing a day.** `resolveCheckInDay` returns `null` for events without the setting, today when no day is requested, and refuses a day the event doesn't have ("Pick a day of this event.").
- **No future days.** A check-in for a day after today's operating day is refused ("You can't check in for a future day."): on the desk and mobile against the current time, in offline sync against the item's scan time. Viewing, searching and undoing a day are not limited.

### Check-in and undo

```mermaid
sequenceDiagram
  participant S as Desk, station, app or sync
  participant C as commitCheckInProjectionTx
  participant DB as PostgreSQL
  S->>C: rsvpId, source, day
  C->>DB: lockCheckInMode, Event FOR KEY SHARE
  alt mode or day no longer fits
    C-->>S: settings-changed, nothing written
  else per-day event
    C->>DB: lock RSVP row, re-check status
    C->>DB: insert RsvpDayCheckIn ON CONFLICT DO NOTHING
    C->>DB: if inserted, move RSVP.checkedInAt to the earliest day and write CheckInEvent with the day
    C-->>S: checked-in or already-checked-in for that day
  end
```

- **Check in for a day.** Two devices scanning the same person on the same day queue on the row lock: exactly one gets "Checked in", the other "Already checked in" with that day's time. Day 1 and Day 2 are independent.
- **Undo a day.** Lock the registration, delete that day's row, recalculate `RSVP.checkedInAt` from the days left, and write a `CheckInEvent` undo with the day. Undoing Day 2 never touches Day 1. The PIN door station may undo a day's check-in only when a door station made it in the last 10 minutes, checked under the same row lock ([PIN-locked door stations](/features/tickets-and-check-in#pin-locked-door-stations)).
- **Settings re-checked in the commit.** The day is resolved before the transaction, so both commits first read the per-day setting, dates, time zone and day start `FOR KEY SHARE`. Turning the setting on or off and editing the event take the `Event` row `FOR UPDATE` (every writer of these columns does so explicitly), so a racing scan either commits first or returns `settings-changed`: "Check-in settings changed. Try again." on the desk and station, 409 `CONFLICT` on the mobile API, and a failed offline sync item that stays queued.
- **Side effects after commit only.** The live ticket update and `checkin.created` / `checkin.undone` (with `day`, date and number, fixed at commit time from the locked event) are published only for a real change.

### The setting

**Check-in → Check-in settings → Separate check-in for each day**, with **New day starts at**. `setDailyCheckInForUser` needs the event's `EDIT_DETAILS` grant (owners and admins always have it), runs under the `Event` row lock, and is audited as `EVENT_DAILY_CHECK_IN_UPDATED` (enabled, day start, number backfilled).

- **Turning it on** is allowed only for eligible events. Existing check-ins are copied to the day they happened (`source = enable-backfill`).
- **Turning it off** is allowed only while nobody has a check-in after Day 1 ("People have checked in on later days, so separate check-in for each day can't be turned off."). The Day 1 rows are then removed.
- **Changing the day start** is refused if an existing day check-in would fall outside the new days.
- **Editing the event** (`updateEvent`, under the same lock, `eventDayCheckInGuard`): a change of dates or time zone that would leave a day check-in outside the event's days is refused, and so is one that would remove a day an active check-in list is tied to. An edit that makes the event no longer eligible (a single day, or more than 31 days) switches the setting off when nobody has a day check-in, and is refused otherwise.

### Surfaces

| Surface | Behaviour |
| --- | --- |
| Check-in desk | **Checking in for** with an **Event day** picker (`?day=` in the URL). It defaults to today; each device remembers its last choice only until the operating day changes, and a warning stays up while the desk is on another day. Results name the day, counts show the day plus **Any day**, Recent and Undo are per day |
| PIN door station | Never accepts a day from the browser (400); always today's operating day, so a public device can't back-date or pre-date entry |
| Offline desk | The roster carries the event's days, its own day and each person's check-in per day; each row's `checkedInAt` is that day's, so an older app only blocks same-day repeats. A queued item keeps the day the desk was on; items are de-duplicated per person and day. An item scanned before the latest undo of that person on that day is not applied (see [Offline mode](/features/tickets-and-check-in#offline-mode)). A roster saved before the event's check-in mode changed asks to be downloaded again |
| Check-in lists | **Create one for each day** makes "Lunch · Day 1", "Lunch · Day 2"; **Only after entry check-in** means entry on the list's day, or today for a list without a day |
| Mobile API | Contract 1.1.0: optional `day` in check-in, preview, undo, lookup and sync; the day in results; per-day stats; the event's days; guests' per-day check-ins (see [Mobile API](/api/mobile-api)) |
| Live ticket | `/status` and `/events` report today's check-in and add `day` and `days`; other events return exactly what they did |
| Reports and exports | The report keeps "checked in" as anyone who came on any day and adds a count per day. The attendee CSV keeps **Checked In At** (first entry, UTC ISO) and adds `Check-in: Day 2 (2027-03-07)` columns in the event's zone with its offset. The machine API attendee list and the personal data export include per-day check-ins |
| Guests · People | Filter checked in or not checked in for one day (`day=`, kept in saved views) |
| Webhooks | `checkin.created` / `checkin.undone` gain `day` for per-day events only (see [Webhooks](/api/webhooks)) |
| Walk-ins and passes | A pass QR resolves to the registration first, then the day rules apply; a walk-in is checked in for the desk's day or the station's today inside the transaction that creates it (see [Event groups](/features/event-groups#walk-in-entry)) |
| Undo snapshots | Deleting a registration or team keeps its day check-ins; restoring keeps only days the event still has, and gives a check-in left without a day one `enable-backfill` row |

## Invariants

- **`RSVP.checkedInAt` keeps its meaning.** It is the earliest remaining day check-in; never store "checked in today" on the registration.
- **Only the commit functions write day rows.** `RsvpDayCheckIn` is written and deleted only by `commitCheckInProjection(Tx)` / `commitUndoCheckInProjection(Tx)`, plus the backfill in `setDailyCheckInForUser` and undo-snapshot restore.
- **Writers of the mode take `FOR UPDATE`.** Any code that changes `dailyCheckIn`, the dates, time zone or day start must lock the `Event` row `FOR UPDATE` explicitly, or a racing scan could commit against the old mode.
- **Days are scoped by the authorised event.** A day row takes its `eventId` from the registration row; a requested day is a strict `YYYY-MM-DD` that must be one of the event's days.
- **The station never chooses a day.** Today's operating day is decided on the server.
- **No future days**, on every surface, offline included.

## Making changes

**Add a per-day view or export**: read day rows with `dayCheckInTimes` / `loadCheckInStats` in `lib/checkInDayState.ts` and label days with `eventCheckInDays`, so a moved event or a changed day start labels the same way everywhere. Keep the whole-event columns byte-for-byte unchanged for events without the setting.

**Change the day rules**: edit `lib/checkInDays.ts` only (the offline client imports it), and extend `tests/unit/check-in-days.test.ts` with clock-change and midnight-crossing cases.

## Testing

| Test | Covers |
| --- | --- |
| `tests/unit/check-in-days.test.ts`, `check-in-day-picker.test.ts` | Operating days, clock changes, midnight-crossing events, day start, the 31-day cap, clamping, remembered days |
| `tests/unit/offline-daily-check-in.test.ts`, `daily-check-in-surfaces.test.ts` | Stale rosters, today in the event's zone, queue de-duplication; webhook payloads, ticket state, the guest day filter |
| `tests/integration/daily-check-in.db.test.ts`, `daily-check-in-races.db.test.ts` | Two devices on the same day, Day 1 and Day 2, undo races, the setting's rules and the `updateEvent` guard |
| `tests/integration/daily-check-in-desk.db.test.ts`, `daily-check-in-mobile.db.test.ts`, `daily-check-in-surfaces.db.test.ts` | Desk and station, the mobile fields and sync, webhooks, ticket, report, CSV, machine API, export, undo snapshots |
| `tests/e2e/daily-check-in.spec.ts` | A group pass holder checked in on Day 1 and Day 2 at the desk, with an undo on Day 2 leaving Day 1 intact |

```bash
npx vitest run tests/unit/check-in-days.test.ts tests/unit/offline-daily-check-in.test.ts
npm run test:integration -- tests/integration/daily-check-in.db.test.ts tests/integration/daily-check-in-desk.db.test.ts
npx playwright test tests/e2e/daily-check-in.spec.ts
```

## Further reading

- [DAILY_CHECK_IN.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/DAILY_CHECK_IN.md): the design contract
- [Tickets and check-in](/features/tickets-and-check-in) for the write path, offline mode and stations
- [Event groups](/features/event-groups) for passes and walk-ins on multi-day events
- [Mobile API](/api/mobile-api) and [Webhooks](/api/webhooks) for the `day` fields
