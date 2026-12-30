# Volunteer shifts

Volunteer shifts build on the [event crew](/features/crew): organisers plan who on the crew works when and where, crew see their shifts on their crew ticket (and, when allowed, sign up for open ones), the check-in desk checks crew in and out of their current shift, and organisers get coverage, clash warnings, meals per day and an hours report. One-off events only, and nothing changes for an event until someone adds a shift. There is no pay, rate or cost anywhere.

## Key files

| Path | Role |
| --- | --- |
| `lib/crewShifts.ts` | Pure rules: limits (`MAX_SHIFTS_PER_EVENT = 500`, `MAX_SHIFT_MINUTES = 24 * 60`, `MAX_PEOPLE_NEEDED = 500`, `MAX_HOURS_OVERRIDE_MINUTES`), coverage, clashes, meals per day, hours |
| `lib/core/crewShifts.ts` | Every shift core: board, create/edit/delete, assign and take off, check-in and check-out from the board and the desk, hours, the sign-up switch, **Send shift schedule**, the ticket's sign-up and withdraw |
| `app/actions/crew-shifts.ts` | Thin Server Actions |
| `app/api/exports/events/[eventId]/crew-hours/route.ts` | The hours CSV |
| `lib/crewShiftEmails.ts`, `lib/email/crewShifts.ts` | The two crew emails, rebuilt at delivery |
| `components/event-dashboard/panels/GuestsShifts.tsx`, `components/event-dashboard/shifts/*` | Guests → Shifts |
| `components/checkin/ShiftCheckInDesk.tsx` | The desk's **Crew shifts** tab |
| `components/ticket/TicketCrewShifts.tsx` | **My shifts** on the crew ticket |
| `prisma/migrations/20270204130000_volunteer_shifts/migration.sql` | Tables, `Event.crewShiftSignupEnabled`, the `MANAGE_VOLUNTEERS` grant |

## How it works

### Data model

| Model / field | Notes |
| --- | --- |
| `CrewShift` | `title` (1–120), `role` (up to 120, groups the board), `place` (up to 160), `description` (up to 1,000, plain text), `startsAt`, `endsAt`, `peopleNeeded`. CHECKs `CrewShift_times` (ends after it starts, at most 24 hours later) and `CrewShift_people_needed` (1–500). Cascades with the event; at most 500 per event, counted under the `Event` row lock |
| `CrewShiftAssignment` | `shiftId`, `crewMemberId`, `eventId`, `status` (`CrewShiftAssignmentStatus`: `ASSIGNED`, `SIGNED_UP`, `CANCELLED`), `checkedInAt`, `checkedOutAt`, `hoursOverrideMinutes` (0–1,440), `removedByOrganiserAt`. Unique per (shift, crew member) |
| `Event.crewShiftSignupEnabled` | Crew may sign up for open shifts from their ticket. Default `false` |
| `EventPermission.MANAGE_VOLUNTEERS` | The co-organiser grant for the rota |

Both foreign keys of an assignment carry `eventId`:

```sql
-- prisma/migrations/20270204130000_volunteer_shifts/migration.sql
ALTER TABLE "CrewShiftAssignment" ADD CONSTRAINT "CrewShiftAssignment_shiftId_eventId_fkey"
  FOREIGN KEY ("shiftId", "eventId") REFERENCES "CrewShift"("id", "eventId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CrewShiftAssignment" ADD CONSTRAINT "CrewShiftAssignment_crewMemberId_eventId_fkey"
  FOREIGN KEY ("crewMemberId", "eventId") REFERENCES "EventCrewMember"("id", "eventId") ON DELETE CASCADE ON UPDATE CASCADE;
```

So a shift and a crew member of different events can never be paired, whatever the application does. Further CHECKs: a check-out needs a check-in and is not before it (`CrewShiftAssignment_check_out`), the override is 0–1,440 (`_hours_override`), and only a `CANCELLED` row can be marked as removed by an organiser (`_removed`). Removing a crew member or a shift deletes its assignments.

`CANCELLED` rows stay, so the board shows who was taken off (by an organiser) and who withdrew (themselves). They never count towards coverage, clashes, meals or hours. Assigning someone again revives the row with its times cleared. Crew can't sign back up for a shift an organiser took them off.

### The board (Guests → Shifts)

- Shifts grouped by the local day they start on (event time zone), then by role, with a day filter.
- **Coverage** per shift ("4 of 6", "6 of 6", "7 of 6"). Organisers may assign more people than needed.
- **Clashes**: overlapping active assignments of the same crew member are marked on both shifts and in the assign list. Back-to-back shifts do not clash. Organisers may still double-book; crew signing themselves up are refused.
- **Meals per day**: one meal per crew member with an active shift starting that day, with food preferences grouped as on Guests → Crew.
- **Hours**: scheduled (the sum of active shifts) and recorded (the organiser's override when set, otherwise check-in to check-out; a missing check-out counts until the shift's scheduled end, or now while it runs).
- **CSV** (`GET /api/exports/events/:eventId/crew-hours`): name, email, crew role, shifts, scheduled hours, recorded hours, shifts with recorded hours; every cell spreadsheet-safe; audited as `EVENT_CREW_HOURS_EXPORTED` with the row count. Every refusal is the same empty `404`.
- Shift times must fall within the event, or up to three days before (set-up) or after (pack-down).

### Crew ticket: My shifts

A confirmed crew ticket (`/ticket/:token`) shows the holder's active shifts. With **Crew can sign up for open shifts** on, it also lists open shifts that have not started and still need people, with places left; never who else is on a shift.

- **Sign up** locks the crew member row (`FOR NO KEY UPDATE`, which never blocks an organiser's insert), then the shift row (`FOR UPDATE`), and refuses when the shift has started, is full, or overlaps one of the person's own active shifts. Concurrent sign-ups for the last place, or for two overlapping shifts, each succeed exactly once.
- **Withdraw** works only for a shift the person signed up for themselves, before it starts and before any check-in, while the event is not cancelled. It does not need the sign-up switch.
- The ticket token is the capability; an account-linked crew ticket also needs that account signed in. Both actions are rate limited per client address and per ticket (`action` bucket, the ticket fingerprinted) and audited with the shift id only.

### Check-in desk: Crew shifts

Events with at least one shift get a **Crew shifts** tab (`…/check-in?mode=shifts`). Scanning a crew ticket, or picking a crew member from search:

1. a running shift they are checked in to and not out of: offers **Check out**;
2. a shift that is running or starts within the hour, with no check-in: checks them in to it (the earliest);
3. a shift they never checked out of that ended within four hours: offers **Check out**;
4. otherwise nothing changes, and the desk names their next shift.

Guest tickets and other events' tickets are refused without naming anyone. Shift mode never changes entry check-in, and entry check-in never changes shifts. Desk scans use the per-operator `checkinUser` limit. Check-in and check-out are conditional updates, so a repeated scan keeps the first time.

The desk works only on a shift happening now (`deskMayChangeShiftAttendance` in `lib/crewShifts.ts`, checked in `setShiftAttendance` with `surface: "desk"`): check in from an hour before the start until the end, check out while the shift runs or within four hours after it, and **Undo** a check-in for 10 minutes after it (`SHIFT_DESK_UNDO_MS`), before a check-out. The desk's undo takes back only the check-in it read. Anything else, including undoing a check-out or an older check-in, answers "The check-in desk can only check crew in or out of a shift happening now. Ask a volunteer coordinator to change it from the Shifts board." and is done on the Shifts board.

### Emails

Both are sent only because an organiser asked:

| Outbox kind | Sent when | Notes |
| --- | --- | --- |
| `crew-shift-schedule` | **Send shift schedule**: one email to every crew member with an active shift that has not ended | In `BULK_OUTBOX_KINDS`. Crew whose earlier schedule is still `PENDING` or `PROCESSING` are skipped (presses serialise on the event row). At most 3 presses an hour per event (`crewShiftScheduleEvent`) |
| `crew-shift-change` | A shift saved with **Email the crew on this shift**, one per active assignment | Only when the title, role, place, time or details changed and the shift has not ended |

The `crewShiftEmail` limit (20 an hour per organiser and address) covers both. Payloads hold the address and ids only. At delivery the worker reads the shifts as they are then and drops the message when the crew member, shift or assignment is gone or cancelled, the address changed, the event was cancelled, the shift is over, or the organisation doesn't match. The crew ticket link is read at delivery, never stored in the payload. Both kinds have organisation email templates (group **Crew**) and are in `OUTBOX_KINDS_ADDED_AFTER_1_1`. Both are `event_messages` in email preferences, so they carry an unsubscribe link and are dropped for people who opted out.

### Permissions

| Action | Who |
| --- | --- |
| Guests → Shifts: everything on the board, the sign-up switch, **Send shift schedule**, the hours CSV | Organisation `events.manage`, or `MANAGE_VOLUNTEERS` on the event (`canManageVolunteers`) |
| Desk → Crew shifts (shifts happening now; undo within 10 minutes) | `CHECK_IN` on the event (or `events.manage` / `guests.manage`) |
| My shifts: sign up, withdraw | The crew ticket's holder |

Grants are exact: `MANAGE_REGISTRATIONS` does not manage shifts, and `MANAGE_VOLUNTEERS` does not add, edit or remove crew members (that stays in Guests → Crew with `MANAGE_REGISTRATIONS`, because it issues tickets). A coordinator with only `MANAGE_VOLUNTEERS` sees crew names, emails and crew roles, and food preferences only as grouped counts. `MANAGE_VOLUNTEERS` is refused on a series and is web-only: the mobile API leaves it out of `GET /me` collaborations.

Every core resolves the event inside the organisation named by the caller and re-scopes every shift, assignment and crew member id to that event, so foreign ids are "not found".

### Audit actions

`EVENT_CREW_SHIFT_CREATED`, `_UPDATED` (changed fields, how many emailed), `_DELETED`, `_ASSIGNED` (count added, count clashing), `_UNASSIGNED`, `_CHECKED_IN`, `_CHECKED_OUT`, `_CHECK_IN_UNDONE`, `_CHECK_OUT_UNDONE` (each with the surface), `_HOURS_SET`, `_SIGNUP_CHANGED`, `_SCHEDULE_SENT` (recipient count), `_SIGNED_UP`, `_WITHDRAWN`, and `EVENT_CREW_HOURS_EXPORTED`. Never names, emails or ticket tokens.

### Personal data

`CrewShift` holds none. `CrewShiftAssignment` is personal through its crew member: not in the personal export (the organiser's rota; the crew ticket itself is exported as a registration), kept when the crew member is anonymised (the times then name no one), deleted with the crew member.

## Invariants

- **A shift and its crew member always belong to the same event.** The composite foreign keys enforce it.
- **Cancelled assignments never count** towards coverage, clashes, meals or hours.
- **Crew can't undo an organiser's decision** from the ticket: no sign-up for a shift they were taken off, no withdrawal from an assigned shift.
- **Shift emails are never automatic**, and are rebuilt at delivery.
- **Shifts never touch guests**: attendee registrations, capacity and entry check-in are unchanged.

## Testing

```bash
npx vitest run tests/unit/crew-shifts.test.ts
npm run test:integration -- tests/integration/crew-shifts.db.test.ts
npx playwright test tests/e2e/volunteer-shifts.spec.ts
```

## Further reading

- [VOLUNTEER_SHIFTS.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/VOLUNTEER_SHIFTS.md)
- [Crew](/features/crew), [Tickets & check-in](/features/tickets-and-check-in), [Email & broadcasts](/features/email-and-broadcasts)
