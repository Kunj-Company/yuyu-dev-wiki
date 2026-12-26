# Calendar feeds and Add to calendar

Every public event and programme can be put into a calendar app, and a signed-in person can subscribe to one private feed of their own registrations (roadmap 2027, item 3.2). Nothing needs turning on: the public feeds exist for every public event, and nothing changes for an organisation that never links to them.

The ideas to keep: **every entry has a stable `UID` and a database-maintained `SEQUENCE`**, so calendars update rather than duplicate; **public feeds show exactly what the public pages show**; and **the personal feed link is a bearer capability**, stored only as a digest and never linking to a ticket.

## Key files

| Path | Role |
| --- | --- |
| `lib/calendarFeeds.ts` | Loaders for every feed and download: `loadOrganisationFeed`, `loadProgrammeFeed`, `loadEventCalendar`, `loadInstanceCalendar`, `loadTicketCalendar`, `loadPersonalFeed` (with starred agenda sessions); limits and refresh constants |
| `lib/calendarInvite.ts` | iCalendar writer: `createCalendarDocument`, `createCalendarInvite`, `calendarUid`, `escapeCalendarText`, line folding; `googleCalendarEventUrl`, `outlookCalendarEventUrl`, `calendarSubscribeLinks` (`webcal://` and Google's add-by-URL) |
| `lib/calendarLinks.ts` | `addToCalendarLinks`, `publicEventLocation` (online events say "Online", never the stored location) |
| `lib/calendarPaths.ts` | Public paths and `calendarFeedRewrite`, the proxy's map from public `.ics` addresses to route handlers |
| `lib/calendarResponse.ts` | `calendarResponse`: `text/calendar`, strong `ETag`, `304`, cache headers; `calendarNotFound` |
| `lib/calendarFeedToken.ts` | Personal feed tokens: 32 random bytes, base64url, stored as a hex SHA-256 digest |
| `lib/core/calendarFeeds.ts` | The personal link: `createPersonalCalendarFeedForUser`, `revokePersonalCalendarFeedForUser`, `revokePersonalCalendarFeed` (inside account recovery), `loadPersonalCalendarFeedStatus` |
| `app/actions/calendar-feed.ts` | Account Server Actions, thin wrappers over the core |
| `app/api/calendar/{organisation,programme,event,instance,personal}/…/route.ts` | Route handlers behind the rewritten public addresses |
| `app/api/ticket/[token]/calendar/route.ts` | The ticket page's `.ics` download |
| `components/calendar/AddToCalendarMenu.tsx`, `SubscribeCalendarMenu.tsx`, `components/account/CalendarFeedCard.tsx` | The menus and the account card |
| `prisma/migrations/20270204120000_calendar_feeds/migration.sql` | `Event.calendarSequence`, `PersonalCalendarFeed`, the sequence trigger |

## How it works

### Feeds and downloads

| Public address | Contents | Access and caching |
| --- | --- | --- |
| `/:orgSlug/calendar.ics` | Exactly the organisation page's public listing (published, released events that are public or approval-required with **listed publicly**; published public series dates), from one month back to twelve months ahead, at most 500 events and 500 series dates | Public, `public, max-age=900, stale-while-revalidate=300` |
| `/:orgSlug/:eventSlug/schedule.ics` | Published sessions of a published, released, non-invite-only event at their live times (delays included), with type, track, published speakers and the session page link; at most 1,000 | Public, as above |
| `/:orgSlug/:eventSlug/event.ics`, `/:orgSlug/i/:instanceId/event.ics` | One event or series date | The event page's own access rule (an invited signed-in guest gets an invite-only event; an organiser previews a draft). Public caching, except `private, no-store` for a preview or an invite-only event |
| `/cal/:token.ics` | The owner's confirmed registrations (`RSVP.userId`, never matched by email) that ended at most a month ago or are still to come, at most 500 (the most recently made, past that), plus starred agenda sessions | `private, no-store`, `Referrer-Policy: no-referrer` |
| `/api/ticket/:token/calendar` | One confirmed registration, linking to the event page, never back to the ticket | `private, no-store`; limited per address with `ticketDownload` before the token is looked up |

- **Routing.** `proxy.ts` matches the public addresses with `calendarFeedRewrite` and rewrites them to `/api/calendar/…`. So `/cal/` needs no `app/cal` folder (which would shadow an organisation with that slug), and feeds get their own content and cache headers. Slugs are lower case, so `/Acme/calendar.ics` is not a feed.
- **Rate limit.** Rewritten feed requests use their own per-address bucket, `calendarFeed` (600 a minute), because calendar services fetch many feeds from a few shared addresses.
- **Refusals.** Every refusal is the same empty `404` with `no-store`.
- **ETags.** A feed body has no generation time in it, so the strong `ETag` changes only when an entry does, and a matching `If-None-Match` gets `304`.
- **Refresh hint.** Feeds suggest a six-hour refresh (`REFRESH-INTERVAL`, `X-PUBLISHED-TTL`; `FEED_REFRESH_MINUTES`).
- **Robots.** `/cal/` is disallowed in `robots.txt`, and `cal` is a reserved organisation slug.

### Stable entries

- **`UID`** is built from the row id alone (`calendarUid`: `yuyu-event-<id>`, `yuyu-instance-<id>`, `yuyu-session-<id>`), so a change of slug never duplicates entries. Programme and personal feeds share the session `UID`.
- **`SEQUENCE`** is `Event.calendarSequence`. The `Event_calendar_sequence` trigger (function `bump_event_calendar_sequence`, `BEFORE UPDATE ON "Event"`) adds 1 when the start, end, location, online flag or status really changes (`IS DISTINCT FROM`), and overrides any application write to the column. Every path that edits an event, including the mobile and machine APIs and event groups, therefore bumps it without remembering to.

### Add to calendar

The event page's registration card, a series date's page, the ticket page and the registration confirmation show a menu with **Google Calendar**, **Outlook.com**, **Microsoft 365** and **Download .ics file**. The web links carry title, times, public location and the event page link (the ticket page uses the guest's own copy of the event). None carries a ticket link. The confirmation email keeps its Google link and attached invite.

### The personal feed link

**Account → Registrations → Subscribe in your calendar** (`CalendarFeedCard`) shows the link once.

- `createPersonalCalendarFeedForUser` makes or replaces the one `PersonalCalendarFeed` row per account (upsert on `userId`); only the new digest is kept, so the old link `404`s at once. **Turn off** deletes the row.
- Both actions are limited per user (`calendarFeedManage`, 20 an hour) and audited as `CALENDAR_FEED_CREATED`, `CALENDAR_FEED_REPLACED` and `CALENDAR_FEED_TURNED_OFF`, never with the token. They are listed in the account's recent security activity (`lib/accountSecurity.ts`).
- **Account recovery ends it.** Changing or resetting the password and **Sign out everywhere** call `revokePersonalCalendarFeed` inside their own transaction, like the account's other user-bound credentials.
- `lastUsedAt` is written at most once an hour (`FEED_LAST_USED_INTERVAL_MS`), and the card shows it.
- Live events link to the event page; cancelled ones are marked cancelled without a link; drafts and offline events drop out.

## Invariants

- **No ticket links in any calendar output.** Not in the feeds, the downloads, the web links or the ticket's own `.ics`.
- **The personal token is a capability.** Stored only as a 64-hex digest (CHECK `PersonalCalendarFeed_token_hash_shape`), shown once, never logged, audited or put in an error. Personal registrations are matched by `userId` only.
- **Public feeds mirror public pages.** Use the same predicates as the organisation and event pages; never widen a feed beyond what its page lists.
- **Leave `calendarSequence` to the trigger.** Application writes to it are overridden.

## Testing

| Test | Covers |
| --- | --- |
| `tests/unit/calendar-feeds.test.ts`, `tests/unit/proxy-calendar-feeds.test.ts`, `tests/unit/ticket-calendar-route.test.ts` | iCalendar output, escaping and folding, rewrites, headers, the ticket download |
| `tests/integration/calendar-feeds.db.test.ts`, `calendar-feed-recovery.db.test.ts` | Feed contents and visibility, the sequence trigger, the personal link and its revocation on recovery |
| `tests/e2e/calendar-feeds.spec.ts` | The menus and feeds on live pages |

## Further reading

- [Personal agenda](/features/personal-agenda) for starred sessions in the personal feed
- [Auth and sessions](/architecture/auth-and-sessions) for the other credentials account recovery ends
- Yuyu's [FEATURES.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/FEATURES.md) ("Calendar feeds")
