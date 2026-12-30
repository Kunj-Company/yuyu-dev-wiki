# On-the-spot registration

On-the-spot registration lets a one-off event **outside an event group** take people at the door: check-in staff add a walk-in at the desk, the PIN door station or the mobile app, and guests can register themselves on their phone through a **door registration QR**. Grouped events keep their own pass-scan walk-ins ([Event groups](/features/event-groups)); the entry mode, held places and station switches below are shared with them. Off unless an organiser turns it on.

## Key files

| Path | Role |
| --- | --- |
| `lib/walkInRules.ts` | Pure rules: `ENTRY_MODES`, `effectiveEntryMode`, `allowsWalkIns`, `takesOnlineRegistration`, `onlinePlaceLimit`, `walkInRoom`, `walkInSettingRefusal` (team events), `takesStandaloneWalkIns`, the door window (`DEFAULT_DOOR_OPENS_MINUTES = 60`, `MAX_DOOR_OPENS_MINUTES = 1440`, `doorRegistrationState`), `asksAtDoor` |
| `lib/core/walkInSettings.ts` | `setEntryModeForUser`, `setStationWalkInsForUser`, `createDoorLinkForUser`, `setDoorWindowForUser`, `turnOffDoorLinkForUser` (all `events.manage`) |
| `lib/core/standaloneWalkIns.ts` | `addStandaloneWalkIn` (desk, station and app), `loadWalkInForm`, `walkInPersonSchema`, `resolveDoorPage`, `registerAtDoor` |
| `lib/core/standaloneWalkInsDesk.ts` | `addWalkInForUser`, `loadWalkInFormForUser`: the signed-in desk and the mobile app (`CHECK_IN`, `checkinUser` limit) |
| `lib/doorRegistrationKey.ts` | `generateDoorKey`, `hashDoorKey`, `isDoorKeyShape`, `walkInAttendeeKey` |
| `app/actions/walk-in.ts` | Desk and settings Server Actions |
| `app/api/check-in/station/route.ts` | The PIN door station, including its walk-in action |
| `app/[orgSlug]/[eventSlug]/door/page.tsx`, `app/api/door-registration/route.ts` | The public door form and its JSON endpoint |
| `app/api/mobile/v1/orgs/[orgSlug]/events/[eventId]/check-in/walk-ins/route.ts` | Mobile API 1.7.0 |
| `prisma/migrations/20270204150000_standalone_walk_ins/migration.sql` | `RSVP.registeredAtDoor`, `EventDoorRegistration`, the `RSVP_walk_in_shape` and `RSVP_door_registration_shape` CHECKs |

## How it works

### Entry mode

**Check-in → Check-in settings → Entry** sets `Event.entryMode`:

| Mode | Online registration | Walk-ins |
| --- | --- | --- |
| `REGISTRATION_ONLY` (default) | Yes | No |
| `WALK_IN` | No: the event page says "No online registration – register at the door when you arrive", the RSVP endpoints refuse, the mobile public DTO reports `registrationOpen: false`, and the page carries no structured-data offer | Yes |
| `BOTH` | Yes, up to the capacity minus **Places held for walk-ins** (`Event.walkInPlaces`), which also bounds manual adds and automatic promotion | Yes, up to the full capacity, including the held places |

- Team events stay registration only, and an event that takes walk-ins can't switch to team registration (`WALK_INS_NOT_FOR_TEAMS`).
- The settings need `events.manage` (owners, admins, custom roles with it). Co-organisers see them read-only.
- Switching back to registration only also turns off the door link. An event that leaves a group goes back to the defaults; the migration reset any walk-in settings left on events outside a group.

### Ask at the door

A registration question can be marked **Ask at the door** (`settings.askAtDoor`, offered in the question builder while the event takes walk-ins). Only those questions are asked at the desk, at the station and on the door form; required ones must be answered, the others are skipped.

### Add walk-in: `addStandaloneWalkIn`

One transaction, used by the signed-in desk (`source: "online"`), the mobile app (`"mobile-manual"`) and the station (`"venue-station"`):

1. `SELECT … FOR UPDATE` on the `Event` row, and the status-history reason `walk-in`.
2. Re-read the event. The station may add only with **Door station can add walk-ins** (`stationCanAdmitWalkIns`). The event must be published.
3. Validate the Ask at the door answers.
4. With an email, refuse an address that already holds a registration for the event (`findPersonRegistrationTx`): "Search for them to check them in."
5. Count confirmed places (crew, sponsor staff passes and speaker tickets excluded through `takesCapacity`). When there is no room, an override is accepted only from someone who may override (below); otherwise the answer is **Full** with the count.
6. Create a `CONFIRMED` RSVP with `isWalkIn: true`, attendee key `guest:<email>` or a random `walkin:` key when no email was given, and the answers.
7. Check them in through `commitCheckInProjectionTx` (a per-day event takes the desk's chosen day or the station's today). If the check-in can't commit, the whole transaction rolls back, so a walk-in never exists without its check-in.
8. With an email, queue the usual `rsvp-confirmation` ticket email.

After commit: `registration.created` and `checkin.created` webhooks and the live ticket update. A rush that can't get the lock in time answers "busy" and writes nothing, so a retry is safe. Undoing the check-in of a walk-in added at the desk deletes the registration, as for pass walk-ins (`EVENT_WALK_IN_REMOVED`). The PIN door station undoes only check-ins a station made in the last 10 minutes, and deletes a walk-in's registration only when a door station added it in that window; an older walk-in, or one added at a desk or in the app, keeps its registration ([PIN-locked door stations](/features/tickets-and-check-in#pin-locked-door-stations)). Walk-ins need a connection; nothing is queued offline.

**Who may override capacity.** At the desk and in the app: organisation `events.manage` or `guests.manage`, or the `MANAGE_REGISTRATIONS` grant on the event, re-checked under the lock. At the station: only with **Door station can add walk-ins when full** (`stationCanOverrideCapacity`). An override is audited as `EVENT_WALK_IN_CAPACITY_OVERRIDE` with the counts and `viaStation`.

### Door registration QR

`EventDoorRegistration` (one row per event, `eventId` is the primary key) holds `keyHash` (hex SHA-256, CHECK, unique), `opensMinutesBefore` (0 to 1,440, default 60, CHECK) and `keyCreatedAt`.

- **Create door registration QR** makes `/:orgSlug/:eventSlug/door?k=<key>` with a 256-bit base64url key. The link and QR (with **Download QR code (PNG)** and **Copy link**) are shown once; only the digest is stored. **Replace link** stops the old QR at once, **Turn off** deletes the row. All need `events.manage`, because the link lets anyone at the venue register.
- The form works from **Opens (minutes before the start)** until the event ends, while the event is published with its page released and takes walk-ins, even after online registration closed. Before the window, after the end or when full, the page says so.
- `POST /api/door-registration` is same-origin JSON only, capped at 64 KiB, and is rate limited **before** the key is looked up (`registrationRateLimit` with a `doorKey`, `lib/rateLimit.ts`): `rsvpIp` per client address a minute, then every attempt against the address's own door caps (`doorRegistrationIpHourly`, 600 an hour, and `doorRegistrationIpDaily`, 3,000 a day, across all links), `rsvpEmail` and the mailbox's hourly and daily caps when an email is typed, and the door link's caps (`doorRegistrationKeyHourly`, 1,200 an hour, and `doorRegistrationKeyDaily`, 6,000 a day, from every address together, keyed by a digest of the key). The link's counts rise only when a registration is made (`recordDoorRegistration` in `registerAtDoor`), so a request that registers nobody costs the link nothing. Door registrations do not count against `rsvpIpDaily`. Past a cap the form sends guests to the registration desk, where **Add walk-in** is not affected, and **Replace link** starts a new count. Two one-time operator alerts go out: the registration that fills a link's window (the event id and the window) and an address's first refusal in one of its own windows (the window only). An unknown, malformed, replaced or turned-off key, another event's key, and an event that isn't live all share one 404.
- While there is a free place, the guest gets a confirmed walk-in registration with `registeredAtDoor: true`, not checked in. Without an email the answer carries the new ticket token so their ticket page opens, to show at the desk. With an email the answer is always `{ ticketToken: null, emailed: true }` and the ticket goes only to that address; an address already registered is sent its existing ticket and nothing new is made. So the answer never says whether an address is registered.
- Undoing such a guest's check-in keeps the registration. Joining, leaving or deleting a group deletes the event's door link.
- The page is `force-dynamic`, `noindex`, `Referrer-Policy: no-referrer` and never cached (`proxy.ts`); `robots.txt` disallows `/*/*/door?`.

### Data shape

```sql
-- prisma/migrations/20270204150000_standalone_walk_ins/migration.sql
ALTER TABLE "RSVP" ADD CONSTRAINT "RSVP_walk_in_shape"
  CHECK (NOT "isWalkIn" OR "passId" IS NOT NULL OR ("eventId" IS NOT NULL AND NOT "isCrew" AND "guardianRsvpId" IS NULL)) NOT VALID;
ALTER TABLE "RSVP" ADD CONSTRAINT "RSVP_door_registration_shape"
  CHECK (NOT "registeredAtDoor" OR ("isWalkIn" AND "passId" IS NULL)) NOT VALID;
```

`RSVP_walk_in_shape` replaces `RSVP_walk_in_needs_pass`: a walk-in has a pass (grouped events) or is a one-off event registration that is neither crew nor a child.

### Permissions

| Action | Who |
| --- | --- |
| Entry mode, held places, station switches, door link | `events.manage` |
| Add walk-in (desk, app) | `CHECK_IN` on the event, or `events.manage` / `guests.manage` |
| Add walk-in over capacity (desk, app) | The above **and** `MANAGE_REGISTRATIONS` (or `events.manage` / `guests.manage`), re-checked under the lock |
| Add walk-in (station) | An unlocked station with **Door station can add walk-ins**; over capacity also needs **…when full** |
| Door form | Anyone holding the door key |

### Audit actions

`EVENT_ENTRY_MODE_UPDATED`, `EVENT_STATION_WALK_INS_UPDATED`, `EVENT_WALK_IN_CAPACITY_OVERRIDE`, `EVENT_WALK_IN_REMOVED`, `EVENT_DOOR_REGISTRATION_LINK_CREATED` (whether it replaced one), `EVENT_DOOR_REGISTRATION_WINDOW_UPDATED`, `EVENT_DOOR_REGISTRATION_LINK_TURNED_OFF`. Never a key or a ticket token.

### Mobile API (1.7.0)

`GET …/check-in/walk-ins` says whether this person can add walk-ins at the event, with the Ask at the door questions, places taken, capacity, `full` and `canOverride`. `POST …/check-in/walk-ins` takes `name`, optional `email`, `answers`, `overrideCapacity` and, on per-day events, `day`; it answers `201` with the check-in result, the counts and whether a ticket was emailed. Both need `checkIn`. The ticket token is never returned. See [Mobile API](/api/mobile-api).

## Invariants

- **Every admission takes the `Event` row lock and recounts.** Never decide capacity outside the transaction.
- **A walk-in is created and checked in together**, or not at all.
- **The door key is a bearer capability.** Store only its digest; never log, audit or echo it. Unknown keys and events that aren't live look the same.
- **The door form never reveals whether an address is registered.**
- **Not for team events, children or offline use.**

## Testing

| Test | Covers |
| --- | --- |
| `tests/unit/walk-in-rules.test.ts`, `tests/unit/standalone-walk-ins.test.ts` | Entry modes, places, door window, answer validation |
| `tests/integration/standalone-walk-ins.db.test.ts` | Desk, station and door admission under the lock, overrides, duplicates, door keys, CHECKs |
| `tests/integration/walk-in-entry.db.test.ts` | The shared settings and grouped walk-ins |
| `tests/e2e/standalone-walk-ins.spec.ts` | Desk and door form end to end |

```bash
npx vitest run tests/unit/walk-in-rules.test.ts tests/unit/standalone-walk-ins.test.ts
npm run test:integration -- tests/integration/standalone-walk-ins.db.test.ts
```

## Further reading

- [FEATURES.md, "On-the-spot registration"](https://github.com/twilighty-abhi/yuyu/blob/main/docs/FEATURES.md#on-the-spot-registration)
- [Tickets & check-in](/features/tickets-and-check-in), [Event groups](/features/event-groups), [Registration & RSVP](/features/registration-and-rsvp)
