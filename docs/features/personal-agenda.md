# Personal agenda

Guests star the programme sessions they want to see and get **My agenda**: their sessions at live times, with clashes marked, on the ticket page, in the account area, in their calendar feed and in the Yuyu app (roadmap 2027, item 4.1). It is off by default; an organiser turns it on per event.

The ideas to keep: **a star belongs to a registration**, not to a person or a browser; **stars are personal bookmarks**, so organisers see only counts and nothing is audited; and **turning agendas off hides them without deleting anything**.

## Key files

| Path | Role |
| --- | --- |
| `lib/core/agenda.ts` | `resolveAgendaHolder`, `setAgendaStar`, `addAgendaStars` (importing browser stars), `loadAgendaProgramme`, `loadAgendaView`, `loadTicketAgendaStars`, `loadAccountAgendas`, `loadSessionStarCounts`, `updateAgendaSettingsForUser`; `agendaOpenEventWhere` |
| `lib/agenda.ts` | Pure, shared with the browser: `agendaClashes`, the `localStorage` keys (`yuyu:agenda:<org>:e:<event>`), `AGENDA_IMPORT_LIMIT` (200) |
| `lib/agendaPage.ts` | `programmeAgendaState` for the programme and session pages |
| `lib/mobile/agenda.ts` | Mobile DTOs for one registration's agenda |
| `app/actions/agenda.ts` | `toggleAgendaStar`, `keepLocalAgendaStars`, `loadSavedTicketAgenda`, `saveAgendaSettings` |
| `app/api/mobile/v1/me/registrations/[rsvpId]/agenda/route.ts`, `[sessionId]/route.ts` | Mobile read, star and unstar |
| `components/agenda/*` | `StarButton`, `ProgrammeAgenda`, `AgendaPanel`, `AgendaKeepOffer`, `AgendaSettings` |
| `prisma/migrations/20270207160000_personal_agenda`, `20270207160100_agenda_switch` | `AgendaItem`; `EventPage.agendaEnabled` (default false) |

## How it works

### Data

`AgendaItem` is keyed by `(rsvpId, sessionId)`, with `createdAt`, and cascades from both the `RSVP` and the `EventSession`. Nothing else is stored.

### Who holds an agenda

Any registration for a **one-off event** that isn't declined: confirmed, waitlisted, pending approval, crew and children's own tickets. `resolveAgendaHolder` finds it:

| Actor | Registration |
| --- | --- |
| Signed-in person, by event | Their own earliest non-declined registration for the event, never a child's |
| Signed-in person, by `rsvpId` (mobile) | That registration, only if it is theirs |
| Ticket holder (ticket saved in this browser) | The ticket's registration, even an account's: the ticket link already shows the ticket |

With neither, stars live only in the browser (`localStorage`). They are offered back when the person registers (**Add to my agenda**) and on the ticket page (**You starred N sessions in this browser**); `addAgendaStars` adds at most 200 and only published sessions of that event. Series dates have no programme and no agenda.

### When stars work

Only while the event is live (published, website released) **and** `EventPage.agendaEnabled` is on (`agendaOpenEventWhere`). While it is off, guests see no stars, no **My agenda** and no starred sessions in their calendar feed, the mobile agenda answers `open: false`, and new stars are refused. Existing rows stay and come back when it is turned on again. **Unstarring always works.** An unpublished session drops out of the agenda but keeps its row; a deleted one is gone.

### My agenda and clashes

The ticket page and **Account → Registrations → My agenda** (upcoming live events with agendas on and at least one star, soonest first, at most ten) list starred sessions at their live times (`effectiveEventProgram`), with **Running N min late**, **Running N min over** for an overrunning session, and **Clashes with …** from `agendaClashes`. Clashes use live times and count a session's own overrun; sessions that only touch don't clash.

### Calendar and organisers

- The personal calendar feed lists starred, published sessions of the person's **confirmed** registrations, with `UID` `yuyu-session-<id>` like the programme feed, at most 500 ([Calendar feeds](/features/calendar-feeds)).
- The dashboard schedule editor shows **N starred** beside each session for anyone who can open it (declined registrations don't count). Counts only, never who. With session check-in on, the Analytics tab's **Session attendance** also shows how many who starred a session were checked in ([Session check-in](/features/session-check-in#analytics)).

### Settings, limits and privacy

| Item | Value |
| --- | --- |
| Switch | **Offer personal agendas** on the dashboard **Programme schedule** page: `PUBLISH_AND_SCHEDULE` (owners and admins always), audited as `EVENT_AGENDA_UPDATED` with the switch only |
| Rate limits | `agenda` 120/min per signed-in person or per ticket; ticket holders also share `agendaIp`, 3,000/min per address, sized for a venue network |
| Audit | Starring is not audited (a personal bookmark) |
| Personal data | In the export as `registrations[].starredSessions` (title, planned start, when starred); deleted with a cancelled registration and when a registration is anonymised |
| Mobile API | Contract 1.8.0 (see below) |
| Adoption | Super admin → Adoption shows **Personal agendas** |

### Mobile API (1.8.0)

| Method | Path | Behaviour |
| --- | --- | --- |
| `GET` | `/me/registrations/:rsvpId/agenda` | `{ open, sessions }`: starred, published sessions at live times, each with `clashesWith` |
| `PUT` | `/me/registrations/:rsvpId/agenda/:sessionId` | Star; answers the updated agenda. Idempotent. Unknown, unpublished or another event's session is `NOT_FOUND`; agendas closed is `CONFLICT` |
| `DELETE` | `/me/registrations/:rsvpId/agenda/:sessionId` | Unstar, also when the event is no longer live |

Anyone else's registration is `NOT_FOUND`. See [Mobile API](/api/mobile-api).

## Invariants

- **Stars are keyed by registration.** Resolve the holder server-side; never take a registration id without checking it belongs to the caller or the ticket.
- **The ticket token stays secret.** It finds a registration; nothing returns, logs or audits it.
- **Counts only for organisers.** No surface shows who starred a session.
- **Switching off never deletes.** Only unstarring, a deleted session or the registration's own lifecycle removes rows.

## Testing

| Test | Covers |
| --- | --- |
| `tests/unit/agenda.test.ts`, `tests/unit/agenda-rate-limit.test.ts` | Clashes with delays and overruns, local storage parsing, the two rate-limit keys |
| `tests/integration/agenda.db.test.ts` | Holder resolution, the switch, imports, counts, the calendar feed, the mobile routes |
| `tests/e2e/personal-agenda.spec.ts` | Starring on the programme, keeping browser stars after registering, My agenda |

## Further reading

- [Events and websites](/features/events-and-websites#programme-and-live-delays) for live times
- [Now and next screen](/features/now-and-next), the venue view of the same programme
- Yuyu's [FEATURES.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/FEATURES.md) ("Personal agenda") and [MOBILE_API.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/MOBILE_API.md#personal-agenda)
