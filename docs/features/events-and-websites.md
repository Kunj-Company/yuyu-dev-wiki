# Events and websites

An `Event` is the unit almost everything else hangs off: registrations, teams, crew, check-in, judging, emails and the public website. This page covers the event record itself and how it reaches the public: the publication switch, the event website (`EventPage` and its content models), the programme with live delays, recurring series, short links, the embed and discovery, and the organiser's event dashboard. If you touch anything that decides whether an event is visible or open for sign-ups, read [Invariants](#invariants) first.

## Key files

| Path | Role |
| --- | --- |
| `app/actions/event.ts` | `createEvent`, `updateEvent`, `publishEvent`, `cloneEvent`, `deleteEvent`, `updateEventSlug`, `uploadEventCoverImage` |
| `app/actions/event-website.ts` | `saveEventPage`, `showCrewSection`, highlights, speakers, sponsors, FAQs, resources, venue, tracks, sessions, `deleteWebsiteContent` |
| `lib/core/eventProgramme.ts` | `setEventSessionDelayForUser` (shared with the mobile API), `eventWebsiteContextForUser`, `revalidateEventWebsitePaths` |
| `lib/eventProgram.ts` | `effectiveEventProgram` (per-track delay cascade), `carriedLateness`, `conflictingTrackSessionIds` |
| `app/actions/series.ts` | `createEventSeries`, `updateEventSeriesMeta`, `deleteEventSeries` |
| `app/actions/schedule.ts` | `saveScheduleItem`, `setScheduleDelay` (series occurrence running order) |
| `lib/schedule.ts` | `effectiveSchedule`, `liveOccurrence`, `scheduleForOccurrence` |
| `lib/recurrence.ts` | `isSupportedRecurrenceRule`, `buildRecurrenceIcs`, `materializeInstances` (bounded RRULE expansion in the series' time zone via the `rrule` package) |
| `app/actions/shortLink.ts` | `createEventShortLink`, `regenerateEventShortLink` |
| `lib/shortLink.ts` / `lib/shortLinkResolve.ts` | Code generation and shape check; `resolveShortCode`, `resolveShortLinkSegment` |
| `lib/publicEventAccess.ts` | `resolvePublicEventAccess(ForUser)`: the single rule for who may view a public event page |
| `lib/eventVisibility.ts` | `listedEventAudienceWhere`, `isDiscoverableEvent`, `shouldIndexPublicEvent` |
| `lib/slug.ts` | `slugifyTitle`, `withSlugSuffix`, `isReservedEventSlug` |
| `lib/eventDashboard/tabs.ts` | `EVENT_TABS`, `resolveTab`, `activeEventTab` for the event dashboard |
| `app/dashboard/[orgSlug]/event/[eventId]/(overview)/page.tsx` | Event dashboard: renders only the open tab's panel |
| `app/[orgSlug]/[eventSlug]/*` | Public event page, `schedule`, `sessions/[sessionSlug]`, `speakers/[speakerSlug]`, `check-in`, `feedback`, `projects`, `results`, `team`, OG and Twitter images |
| `components/event/EventWebsiteShell.tsx` | Public event website renderer (sections, links, venue map) |
| `app/[orgSlug]/i/[instanceId]/*` | Public page and schedule for a series occurrence |
| `app/[orgSlug]/g/[groupSlug]/*` | Public event-group page (see [Event groups](#event-groups)) |
| `app/[orgSlug]/layout.tsx`, `app/[orgSlug]/page.tsx` | Organisation page; falls back to short-link resolution when no organisation matches |
| `app/embed/[orgSlug]/[eventSlug]/page.tsx` | Framable event card (renders the canonical event page) |
| `proxy.ts`, `lib/env.ts` | `frame-ancestors` from `ALLOWED_EMBED_ORIGINS`; env validation of that list |

## How it works

### Event states and the publication switch

`EventStatus` is `DRAFT`, `PUBLISHED`, `HIDDEN` or `CANCELLED` (the dashboard labels the first three Draft, Live and Offline). Public visibility needs **two** flags: `Event.status = PUBLISHED` and `EventPage.isPublished = true` (the "website released" flag). Every writer keeps them in step:

- `createEvent` creates the page row in the same `prisma.event.create` with `isPublished: data.status === PUBLISHED`.
- `updateEvent` locks the event row (`SELECT ... FOR UPDATE`), applies the update and upserts `EventPage.isPublished` from the new status in the same transaction.
- `publishEvent` locks the row, sets `PUBLISHED` only if it was not already, and upserts the page with `isPublished: true` (creating it for clones or older drafts that have none). Only the caller that actually changed the status writes `EVENT_PUBLISHED` and emits `event.published`.
- `saveEventPage` creates a missing page row released exactly when the event is already published; it never changes the release flag on an existing row.

```ts
// app/actions/event.ts (publishEvent)
const previousStatus = await prisma.$transaction(async (tx) => {
  const [locked] = await tx.$queryRaw<Array<{ status: EventStatus }>>`SELECT "status" FROM "Event" WHERE "id" = ${event.id} FOR UPDATE`;
  if (!locked) return null;
  if (locked.status !== EventStatus.PUBLISHED) {
    await tx.event.update({ where: { id: event.id }, data: { status: EventStatus.PUBLISHED } });
  }
  await tx.eventPage.upsert({
    where: { eventId: event.id },
    create: { eventId: event.id, isPublished: true },
    update: { isPublished: true },
  });
  return locked.status;
});
```

Readers check both flags: `resolvePublicEventAccessForUser` (public pages, the feedback form, mobile public API), `reserveRsvp` and `submitRsvpCore` in `lib/rsvpCore.ts`, `resolveShortCode`, and the team cores' `isOpenForRegistration`.

`updateEvent` also enforces capacity, team, group, walk-in and per-day rules under the same lock (an explicit `FOR UPDATE`, because check-in commits read dates and time zone under `FOR KEY SHARE`):

- Only **lowering** the capacity is checked against the current confirmed count (`countConfirmedForCapacity`, units on team events), so an audited capacity override at the door never blocks editing anything else.
- On a "Registration and walk-in" event the capacity must stay above the places held for walk-ins.
- `registrationMode` cannot change once any RSVP exists, and `teamMaxSize` cannot drop below the largest team.
- An event in an event group must stay individual, public or link-only.
- With [per-day check-in](/features/tickets-and-check-in), new dates or a new time zone must keep every existing day check-in inside the event's days. An event that no longer spans several days, with nobody checked in by day, stops per-day check-in.

Saving the form also clears any mobile "close sign-ups" snapshot (`registrationManuallyClosedAt` and the two `...BeforeManualClose` fields).

Creating events, series, clones and cover images requires a verified email (`isUserEmailVerified`). Creation needs `events.create` (`canCreateEvents`), publishing `events.publish` (`canPublishEvents`), and cloning, slug changes and deletion `events.manage` (`canManageEvents`; cloning also `events.create`). Owners and admins hold all three; a [custom role](/features/custom-roles) may. On a published event, changing its privacy or whether it is listed publicly also needs `events.publish`, as the status does (`changesLiveAudience` in `lib/core/events.ts`, checked before the save and again under the row lock), and so does changing a published series' privacy (`app/actions/series.ts`); drafts are ordinary editing. Without **Publish events** the Details and series forms grey these controls out on a live event or series. Event slugs `g` and `i` are reserved (`isReservedEventSlug`), because `/:orgSlug/g/...` and `/:orgSlug/i/...` are the group and occurrence routes. `deleteEvent` deletes the event and writes `EVENT_DELETED` in one batch transaction, so the audit record exists exactly when the delete happened.

### Who can see a public page

`resolvePublicEventAccessForUser(viewerUserId, { status, privacyType, websiteReleased, ... })`:

1. A viewer with the `EDIT_DETAILS` or `PUBLISH_AND_SCHEDULE` capability on the event (or series) may **preview** it in any state.
2. Otherwise the event must be `PUBLISHED` and released, or the result is `allowed: false`.
3. `INVITE_ONLY` events additionally need a signed-in user with a verified email that matches an `EventInvite` (or `SeriesInvite`) row. Knowing the URL is not an invite.

`EventPrivacyType` is `PUBLIC`, `HIDDEN_LINK`, `APPROVAL_REQUIRED` or `INVITE_ONLY`. Listing (organisation page, Discover, search, sitemap indexing) uses `listedEventAudienceWhere`: `PUBLIC`, or `APPROVAL_REQUIRED` with `listedPublicly = true`. `updateEvent` forces `listedPublicly` to false for any other privacy type. The public feedback form follows the same audience rule (see [Feedback, certificates and reports](/features/feedback-certificates-reports)).

### Event website

`EventPage` (one per event) holds the release flag, tagline, logo, accent colour and about HTML, plus the switches for [personal agendas](/features/personal-agenda) (`agendaEnabled`), [share kits](/features/share-kits) (`shareKitsEnabled`, `shareKitBackground`) and the [speaker portal](/features/speaker-portal) (`speakerEditsLive`, `speakerTickets`). Content lives in separate models, each scoped by `eventId`:

| Content | Models |
| --- | --- |
| Sections and their order | `EventPageSection` (`EventPageSectionType`: `HERO`, `ABOUT`, `HIGHLIGHTS`, `SCHEDULE`, `SPEAKERS`, `SPONSORS`, `VENUE`, `FAQ`, `RESOURCES`, `CREW`) |
| Highlights, FAQs, resources | `EventHighlight`, `EventFaq`, `EventResource` |
| Venue | `EventVenue`, `EventVenueRoom` |
| Programme | `EventScheduleTrack`, `EventSession`, `EventSessionSpeaker`, `EventSpeaker`; speaker portal additions `EventSpeakerRevision`, `EventSpeakerQuestion`, `EventSpeakerAnswer` and speaker slides on `EventResource` |
| Sponsors | `EventSponsor` (`SponsorTier`) |

Content items carry `ContentVisibility`; only published items render publicly. Website actions resolve the caller with `EDIT_DETAILS` (page settings, highlights, speakers, sponsors, resources, FAQs, venue) or `PUBLISH_AND_SCHEDULE` (tracks and sessions) through the event collaborator rules, then call `revalidateEventWebsitePaths`. Uploaded images (logos, speaker photos, sponsor logos, covers) must be this organisation's uploads in the right category (`isOrganisationUploadUrl(url, orgId, "event-covers" | "event-page-logos" | ...)`), and a replaced or removed image is deleted after the save (`releaseUploads`); see [Storage and media](/features/storage-and-media).

When the page renders, speaker, sponsor, resource, crew and venue links are checked again with `safeHttpUrl`, so a stored value that is not an `http` or `https` link is shown without a link. The venue map is a Google Maps embed with `referrerPolicy="strict-origin-when-cross-origin"`, so Google receives only the site's origin, never the page URL of an unlisted event.

`saveEventPage` accepts every section type once. It tolerates a form that predates `CREW` (one fewer section) and leaves the saved `CREW` row untouched in that case.

### Programme and live delays

Planned session times are never rewritten. `setEventSessionDelayForUser` stores `EventSession.delayMinutes` (0 to 1440), audited as `EVENT_SESSION_DELAY_SET`. A session's delay is how late it runs (it overran). `effectiveEventProgram` sorts sessions and carries that lateness to later sessions **in the same track only**, and only as far as it reaches: a session starts at the later of its planned start and the previous session's effective end (`carriedLateness`), so a break, or the night between two days, absorbs a delay. Sessions without a track share a `"legacy-default-track"` bucket. `conflictingTrackSessionIds` reports same-track overlaps, which the dashboard shows as warnings rather than refusing.

Live times feed every programme feature: the [Now and next screen](/features/now-and-next), [personal agendas](/features/personal-agenda) and their clash marks, room mode in [session check-in](/features/session-check-in), and the [programme calendar feed](/features/calendar-feeds). A track is the room, stage or stream in all of them. Talks can come from a [call for speakers](/features/call-for-speakers), and each speaker can have a [speaker portal](/features/speaker-portal).

### Recurring series

`createEventSeries` builds an ICS string (`DTSTART` plus `RRULE`) with `buildRecurrenceIcs`, expands it with `materializeInstances` and, in one transaction, creates the `EventSeries` and its `EventInstance` rows. Each occurrence has its own RSVP list (`RSVP.eventInstanceId`), running order (`EventScheduleItem`) and public page `/:orgSlug/i/:instanceId`. Series capacity, privacy and status live on `EventSeries`.

- **Accepted rules** (`isSupportedRecurrenceRule`): `DAILY`, `WEEKLY`, `MONTHLY` and `YEARLY`, with only `INTERVAL`, `COUNT` (up to 500), `UNTIL`, `BYDAY`, `BYMONTHDAY`, `BYMONTH`, `BYSETPOS` and `WKST`, each once and in range. Other rules get a field error.
- **Bounded expansion.** Expansion defaults to 48 occurrences within 366 days (hard cap 500). The period walk is folded into one bounded pass that stops after 50,000 periods or 250 ms, so a rule whose parts never match (30 February) cannot stall the server. A rule that yields no dates is refused with a message that explains the one-year window.
- **Time zones and daylight saving.** The rule is expanded in the series' own wall-clock time, then each occurrence is converted to its real instant, so a weekly 18:00 stays at 18:00 local time across daylight-saving changes. A time in the spring-forward gap moves forward by the gap (02:30 becomes 03:30). A repeated autumn time resolves to the first of the two. Existing occurrences are not rewritten.
- **Running orders per occurrence.** Items are entered once, as times on one date. `scheduleForOccurrence` shows them at the same local times on every date, in the series' time zone. `setScheduleDelay` (0 to 1440, so negative delays are refused) records the delay against the occurrence in progress, or else the next one (`EventScheduleItem.delayInstanceId`, `liveOccurrence`), and the delay counts only on that occurrence. Breaks absorb delays as in the one-off programme. Audited as `EVENT_SCHEDULE_DELAY_SET` with the occurrence id.

Series stay individual: the series validators refuse team settings, and crew, judging, attendance confirmation, per-day check-in and event groups are one-off-event features.

### Event groups

An event group puts several one-off events (the days and workshops of a conference) behind one public page, `/:orgSlug/g/:groupSlug`, where one booking registers people for several events and each person gets a pass with one QR code. Each grouped event keeps its own places, waitlist, guest list and check-in, and refuses registrations outside the group (`PASS_REQUIRED`). Once the group is published, the grouped event's own page links to the group page instead of a closed registration button; an unpublished group keeps the closed state, so it is never revealed. The rules, passes, walk-in entry and scanning are specified in Yuyu's [docs/EVENT_GROUPS.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/EVENT_GROUPS.md) (core in `lib/core/eventGroups.ts`, `lib/core/groupPasses.ts`, `lib/core/walkInEntry.ts`).

### Short links

`Event.shortCode` is an optional unique 7-character code served at `/:code`. `generateShortCode` uses `crypto.randomInt` and guarantees at least one uppercase letter, so a code can never equal an organisation slug (always lowercase).

- `createEventShortLink` is idempotent: it writes with `updateMany({ where: { shortCode: null } })` so concurrent creates cannot overwrite each other, retries on a `P2002` collision, and returns the winner's code. `regenerateEventShortLink` overwrites unconditionally, retiring the old code. Both are owner/admin only (`canManageEvents`) and audited (`EVENT_SHORT_LINK_CREATED` / `_REGENERATED`; `regenerateEventShortLink` writes `_CREATED` when the event had no code yet and `_REGENERATED` otherwise).
- Resolution happens in `app/[orgSlug]/layout.tsx` and `page.tsx` when no organisation matches the segment. `resolveShortLinkSegment` checks the shape, applies the `shortLink` rate limit (30/min per IP) and calls `resolveShortCode`, which returns a path only for a `PUBLISHED` event with a released page, or for a published [event group](/features/event-groups#short-links) (`resolveShortLinkTarget` checks events first, then `EventGroup.shortCode`). Malformed, unknown, unreleased and rate-limited lookups all return `null`, which renders the same 404 as an unknown organisation. Audience rules (invite-only, approval) are left to the destination page.
- Event groups have their own codes (`createEventGroupShortLink`, `regenerateEventGroupShortLink`) in the same namespace: the actions never give a group a code an event uses, or the reverse.
- When an event code resolves, `resolveShortLinkSegment` counts a short-link visit after the redirect is sent (`recordShortLinkVisit` in `after()`, best effort, skipped for Do Not Track, Global Privacy Control, crawlers and when counting is off). Group codes are not counted. See [Analytics](/features/analytics#page-visits).

### Embed, discovery and public pages

`/embed/:orgSlug/:eventSlug` renders the canonical event page component plus a credit, so it inherits every access check. `proxy.ts` builds `frame-ancestors` from `ALLOWED_EMBED_ORIGINS`; `lib/env.ts` rejects entries that are not exact HTTPS origins without paths.

**Page visits.** The live event page and its `/schedule` page render `PageVisitBeacon` when the event is published with a released website and the viewer is not previewing (organisers who can edit the event preview it, so they are not counted). The beacon posts one cookieless view to `POST /api/visits`; see [Analytics](/features/analytics#page-visits).

`/discover`, `/search` and `GET /api/search` list only events that pass `isDiscoverableEvent`. `shouldIndexPublicEvent` uses the same rule for crawler indexing, and for the schema.org JSON-LD on event, session, group, series-date and organisation pages ([Structured data](/features/structured-data)).

**Calendars and following.** Public events and programmes have `.ics` feeds and an **Add to calendar** menu ([Calendar feeds](/features/calendar-feeds)); organisation and event pages carry a **Follow** button ([Follow an organisation](/features/followers)).

### Event dashboard

`/dashboard/:orgSlug/event/:eventId` has the tabs Overview, Guests, Event page, Emails, Check-in, Judging, Feedback, Analytics and Settings (`EVENT_TABS`). Judging appears only on events that use judging. The server page renders **only the open tab's panel**: the tab bar navigates to `?tab=` and shows a skeleton while the server renders that panel, so a large event no longer loads every registration for every tab. Deep links and `?sub=` work as before, the old ids `details`, `registration` and `invites` map to their new homes, and an unknown or hidden `?tab=` opens Overview (`activeEventTab`). The Analytics tab is described in [Analytics](/features/analytics#event-analytics-tab).

The event header chip (`EventManageHeader`, on the overview, check-in desk and schedule) comes from `eventRelativeDay` in `lib/eventRelativeDay.ts`: while the event runs it reads "Today", or "Today · Day 2 of 3" on a multi-day event, using the event's time zone and its check-in day start (04:00 by default), the same operating days as [per-day check-in](/features/daily-check-in). Before the event it counts calendar days to the start, and after it days since the end.

The Judging tab's ranking, Progress and Judges aggregates are cached per event on large hackathons; see [Hackathon judging](/features/hackathon-judging#judging-aggregate-cache).

## Invariants

- **Publication is one switch.** `Event.status = PUBLISHED` and `EventPage.isPublished` change together in one transaction. Never write one without the other. Enforced by the three writers above; covered by `tests/unit/event-publishing.test.ts`, `tests/integration/publish-event.db.test.ts` and `tests/e2e/event-visibility.spec.ts`.
- **Every public reader checks both flags.** A new public surface (page, API, feed) must go through `resolvePublicEventAccess` or replicate `status === PUBLISHED && page.isPublished === true` for anonymous visitors.
- **Listings use `listedEventAudienceWhere`.** Combine it with `AND` so it does not clash with a search `OR`. Do not hand-roll a `privacyType: PUBLIC` filter.
- **Short codes never reveal hidden events.** Every failure mode of resolution returns the same 404. Covered by `tests/integration/short-links.db.test.ts` (resolution for every non-published status) and `tests/e2e/short-links.spec.ts`.
- **Capacity edits run under the event lock.** `updateEvent` takes `FOR UPDATE` before counting, like every other capacity change (see [Registration and RSVP](/features/registration-and-rsvp)).
- **Planned programme times are immutable.** Delays are stored separately and applied per track (or per occurrence for series) at read time.
- **Repeat rules are validated and expansion is bounded.** New rule parts must be added to `RULE_PARTS` deliberately, and expansion must stay inside the period and time guard.
- **Render-time link checks stay.** Stored website links go through `safeHttpUrl` when rendered, even though they were validated on save.
- **Webhooks fire after commit.** `event.published` and `event.cancelled` are emitted with `emitWebhookEvent` after the transaction, and only on a real status change.

## Making changes

**Add a field to the event form**

1. Add the column in `prisma/schema.prisma` with a migration (see [Change the schema](/guides/change-the-schema)).
2. Extend `createEventSchema` / `updateEventSchema` in `lib/validators.ts`.
3. Write it in `createEvent` and inside the `updateEvent` transaction. If it affects whether people can register, also read it under the lock in `reserveRsvp`.
4. Copy or deliberately skip it in `cloneEvent`.
5. Add a unit test next to `tests/unit/event-create-timezone.test.ts` or `event-publishing.test.ts`.

**Add a website content type**

1. Add the model with `eventId` and `ContentVisibility`; add an `EventPageSectionType` value if it needs its own section (record the new enum value in the release rollback notes).
2. Add a `save...` action in `app/actions/event-website.ts` that resolves context with `EDIT_DETAILS`, validates with Zod, checks upload URLs, calls `releaseUploads` for replaced images and calls `revalidateEventWebsitePaths`. Add any new image column to `IMAGE_COLUMNS` in `lib/uploadCleanup.ts`.
3. Extend `deleteWebsiteContent` and the public page renderer, filtering to published items and passing links through `safeHttpUrl`.
4. `saveEventPage` validates the section list against `Object.values(EventPageSectionType)` and allows exactly one missing type (forms opened before `CREW` existed). A new section type means older open forms send two fewer, so revisit that `.min(...)` bound and keep the "missing row is left untouched" behaviour.

**Add a new public surface for events**: start from `resolvePublicEventAccess` and return `notFound()` on `allowed: false`. Never return a different status code for "exists but hidden".

**Add an event dashboard tab**: add it to `EVENT_TABS` in `lib/eventDashboard/tabs.ts` and a case in `activePanel` in the overview page, loading only that panel's data.

## Testing

| Test | Covers |
| --- | --- |
| `tests/unit/event-publishing.test.ts` | Status and release written together |
| `tests/unit/public-event-access.test.ts`, `security-visibility.test.ts` | Access and listing rules |
| `tests/unit/short-link.test.ts`, `short-link-actions.test.ts`, `short-link-resolve.test.ts` | Code shape, actions, resolution |
| `tests/unit/event-program.test.ts`, `event-session-delay-actions.test.ts`, `event-session-track-actions.test.ts`, `event-website-release-actions.test.ts` | Programme and website actions |
| `tests/unit/recurrence-safety.test.ts`, `recurrence-timezone.test.ts`, `format-recurrence.test.ts` | Rule checks, bounded expansion, daylight saving |
| `tests/unit/schedule.test.ts`, `tests/integration/series-schedule.db.test.ts` | Series running orders and per-occurrence delays |
| `tests/unit/event-dashboard-active-tab.test.ts` | Tab resolution for the event dashboard |
| `tests/integration/publish-event.db.test.ts`, `short-links.db.test.ts`, `collaborator-permissions.db.test.ts` | Publication, short links, grants refused for publish and short links |
| `tests/e2e/event-visibility.spec.ts`, `short-links.spec.ts`, `series-occurrence.spec.ts` | Browser flows |

```bash
npx vitest run tests/unit/event-publishing.test.ts tests/unit/short-link-resolve.test.ts tests/unit/recurrence-timezone.test.ts
npm run test:integration -- tests/integration/publish-event.db.test.ts tests/integration/short-links.db.test.ts tests/integration/series-schedule.db.test.ts
npx playwright test tests/e2e/event-visibility.spec.ts tests/e2e/short-links.spec.ts
```

Integration tests need a disposable `TEST_DATABASE_URL`; see [Testing](/reference/testing).

## Further reading

- [FEATURES.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/FEATURES.md) and [ROUTES.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/ROUTES.md) in the repo handbook
- [EVENT_GROUPS.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/EVENT_GROUPS.md) for event groups, passes and walk-in entry
- [Permissions](/architecture/permissions) for `EDIT_DETAILS` and `PUBLISH_AND_SCHEDULE`
- [Registration and RSVP](/features/registration-and-rsvp)
- [Webhooks](/api/webhooks) for `event.published` and `event.cancelled`
