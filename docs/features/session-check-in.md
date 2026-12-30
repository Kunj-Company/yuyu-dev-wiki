# Session check-in

Session check-in records who came to each programme session: a talk, a workshop, a panel (roadmap 2027, item 4.2). It is built on [custom check-in lists](/features/tickets-and-check-in#custom-check-in-lists) rather than a new mechanism: each published session gets an ordinary list with `CheckInList.sessionId` set, and the web desk, **room mode**, the PIN door station and the Yuyu app check guests into those lists. It is off by default; an event that never turns it on sees no change.

The ideas to keep: **one writer keeps session lists in step with the programme**, **room mode picks the session on the server from its own clock and the live programme**, and **the door station reaches only the lists an organisation admin allowed**.

## Key files

| Path | Role |
| --- | --- |
| `lib/core/sessionCheckIn.ts` | `syncSessionCheckInLists` (the only writer of session lists), `syncSessionCheckInListsAfterProgrammeChange`, the switches (`setSessionCheckInForUser`, `setStationSessionCheckInForUser`, `setCheckInListStationForUser`), room mode (`loadRoomWindows`, `checkInToRoomForUser`), the desk list read (`loadCheckInDeskListsForUser`) and the station (`loadStationListTargets`, `stationListCheckIn`, `stationMayUseList`) |
| `lib/sessionCheckIn.ts` | Pure rules: `ROOM_LEAD_MINUTES` (15), `roomSessionWindows`, `pickRoomSession`, `nextRoomSession`, `sessionListName` (title cut to 60 characters), request schemas |
| `lib/checkInLists.ts` | `MAX_SESSION_CHECK_IN_LISTS` (500) and the list gate |
| `lib/core/checkinLists.ts` | List cores shared with organisers' own lists, including `checkInToListForUser`; refuses hand edits of a session list (`SESSION_LIST_MANAGED`) |
| `app/api/check-in/station/lists/route.ts` | Lists and room mode at the PIN door station |
| `app/api/mobile/v1/orgs/[orgSlug]/events/[eventId]/check-in/lists/…`, `check-in/rooms/[trackId]/route.ts` | Mobile lists and room mode (contract 1.9.0) |
| `lib/mobile/checkInLists.ts` | Mobile DTOs |
| `lib/eventDashboard/sessionAttendance.ts`, `components/event-dashboard/analytics/SessionAttendanceCard.tsx` | **Session attendance** on the Analytics tab |
| `components/checkin/QuickScanDesk.tsx`, `SessionDeskPicker.tsx`, `components/event-dashboard/check-in/SessionCheckInSettings.tsx` | Room-mode desk, session picker, settings |
| `prisma/migrations/20270208180000_session_check_in/migration.sql` | The columns and constraints below |

## How it works

### Data model

| Column | Meaning |
| --- | --- |
| `Event.sessionCheckIn` | **Track attendance at sessions**. Off by default |
| `Event.stationSessionCheckIn` | **Door station can check in to sessions** (room mode at the station). Off by default |
| `CheckInList.sessionId` | The session a list tracks: nullable, unique, `ON DELETE CASCADE` from `EventSession`. Null for an organiser's own list |
| `CheckInList.stationEnabled` | One of the organiser's own lists the station may use. CHECK `CheckInList_station_custom_only` keeps it false on session lists |

- The partial unique index `CheckInList_eventId_active_name_key` (open names unique per event, ignoring case) now covers organisers' own lists only (`WHERE NOT archived AND sessionId IS NULL`), because session titles repeat.
- The list source CHECKs (`CheckInListRecord_known_source`, `CheckInListEvent_known_source`) now also accept `venue-station`.
- Session lists don't count towards the 30-list cap for organisers' lists. An event tracks up to 500 sessions, earliest first; the switch says when some were left out.

### Keeping lists in step

`syncSessionCheckInLists` runs under the `Event` row lock (the same lock list creation takes) when the switch changes and after `saveSession` (create, rename, publish, hide):

| Session | Switch on | Switch off |
| --- | --- | --- |
| Published, no list | Create the list, **Only after entry check-in** on | Nothing |
| Published, list | Open it (restore if archived), name = title | Archive |
| Draft or hidden | Archive | Archive |
| Deleted | The list and its check-ins go with it (cascade) | Same |

Archiving never deletes a check-in. A failed run after a programme change is logged without detail and caught up by the next change. Organisers never rename, archive, restore or reorder a session list by hand; they may toggle **Only after entry check-in** for one session on its desk.

### Room mode

A programme track is the room, stage or stream, so room mode works on a track. A device set to a room (`?room=<trackId>` on the web, `POST …/check-in/rooms/:trackId` in the app) sends each scan to the session running there **now**, worked out on the server on every scan:

- A session's window runs from 15 minutes before its live start to its live end. Live times carry delays through the track as on the programme page ([Programme and live delays](/features/events-and-websites#programme-and-live-delays)), and an overrunning session stays open until it really ends.
- Only published sessions with an open list count.
- Where two windows overlap, the session that starts latest wins; ties go to the smaller session id (`pickRoomSession`).
- With nothing open, the scan is refused with `NO_SESSION` and the name of the next session. The client's clock is never used.

### Door station

`POST /api/check-in/station/lists` reaches organisers' own lists with **At the door station** and, when **Door station can check in to sessions** is on, the session running in a room:

- the same station proof, published-event and 7-day auto-off rules, generic `401`, same-origin JSON guard and per-device `checkinStation` limit as `/api/check-in/station` ([PIN-locked door stations](/features/tickets-and-check-in#pin-locked-door-stations));
- `checkIn` with a `listId` or `trackId` and a scanned or typed ticket or pass code only, never an RSVP id, so the station cannot add people it found by name;
- `undo` with a `listId` and `rsvpId`, only on a list the station may use, and only for a list or room check-in a door station made in the last 10 minutes (one conditional delete in `commitUndoListCheckIn` with `stationSince`; otherwise 409 with "The door station can only undo check-ins it made in the last 10 minutes. Ask an organiser to undo this one at the check-in desk.").;
- the waitlist override only with the station's override switch;
- answers with the list, the guest's name, the time and the session title; no email, ticket token or answers. Station check-ins have no actor.

### Mobile API (1.9.0)

Lists and room mode reach the Yuyu app for people with `checkIn`, through the same cores as the web desk: `GET …/check-in/lists` (organisers' own open lists, then open session lists by live start, with counts, and each room's current and next session), `POST …/check-in/lists/:listId` with `…/undo`, `…/lookup` and `…/guests`, and `POST …/check-in/rooms/:trackId`. App check-ins are recorded as `mobile-scan` or `mobile-manual`. Setting up lists and the switches stays on the web, and offline list check-in is not available. Endpoint details are in [Mobile API](/api/mobile-api#organiser).

### Permissions

| Action | Who |
| --- | --- |
| Turn session check-in on or off; **Only after entry check-in** on a session | `events.manage`, or the event's `EDIT_DETAILS` grant |
| Station switches (sessions, a list at the station) | `events.manage` only |
| Check guests in to a session or room (web desk and app) | `events.manage`, `guests.manage` or the event's `CHECK_IN` grant |
| Session attendance on Analytics | `canViewAnalytics` |

Audit actions: `SESSION_CHECK_IN_ENABLED` / `SESSION_CHECK_IN_DISABLED`, `EVENT_STATION_SESSIONS_UPDATED`, `CHECK_IN_LIST_STATION_UPDATED`. List check-ins themselves are `CheckInListEvent` history rows, as for any list.

### Analytics

**Session attendance** (`loadSessionAttendance` in `lib/eventDashboard/sessionAttendance.ts`) shows, per open session list (or archived one with check-ins), the guests checked in; when [personal agendas](/features/personal-agenda) are on, also how many starred the session and how many of those came. Counts only. Session lists stay out of **Check-in lists**, **How the door ran** and **Live now**, which describe organisers' own lists. The attendee export adds a `Session: <title>` column per session list after the organisers' lists, in programme order.

## Invariants

- **Only `syncSessionCheckInLists` writes session lists**, under the `Event` row lock.
- **List check-ins never touch entry check-in** (`RSVP.checkedInAt`, `CheckInEvent`, the live ticket).
- **Room mode is server-decided.** Never accept a session id or a time from the client for a room scan.
- **The station never checks in by RSVP id** and reaches only what an admin enabled.
- **No new personal data.** Session check-ins are `CheckInListRecord` and `CheckInListEvent` rows, handled like any list check-in.

## Testing

| Test | Covers |
| --- | --- |
| `tests/unit/session-check-in.test.ts` | Room windows, overlaps and ties, list names |
| `tests/integration/session-check-in.db.test.ts`, `tests/integration/check-in-lists.db.test.ts` | Syncing with the programme, switches, room mode, the station route, export columns |
| `tests/integration/check-in-lists-mobile.db.test.ts`, `tests/unit/mobile-check-in-lists-dto.test.ts` | Mobile lists and rooms, DTOs |
| `tests/e2e/session-check-in.spec.ts` | Turning it on and scanning into a room |

## Further reading

- [Tickets and check-in](/features/tickets-and-check-in) for lists, stations and the entry write path
- Yuyu's [SESSION_CHECK_IN.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/SESSION_CHECK_IN.md), the design contract
