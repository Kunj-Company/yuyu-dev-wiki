# Now and next screen

`/:orgSlug/:eventSlug/now` is a read-only screen for venue TVs and monitors: the clock in the event's time zone, what runs now in each programme track with a progress bar, what is next, and live delays (roadmap 2027, item 4.3). It is for one-off events with a programme. Events that aren't public can use a **display link** instead.

The ideas to keep: **the screen follows the event page's visibility**, **a display link is a bearer capability for one live event**, and **the screen polls a small, never-cached JSON answer that carries programme fields only**.

## Key files

| Path | Role |
| --- | --- |
| `lib/nowScreen.ts` | Pure, shared with the browser: `buildNowScreenData`, `nowAndNext`, `sessionProgress`, `minutesUntil`, filters (`parseNowScreenFilters`, `trackMatchesFilters`), `normaliseNowScreenNotice`; `NOW_SCREEN_POLL_MS` (30 s), `NOW_SCREEN_NOTICE_MAX` (200), `NOW_SCREEN_SESSIONS_PER_TRACK` (4), `NOW_SCREEN_MAX_FILTERS` (10) |
| `lib/nowScreenServer.ts` | `resolveNowScreenEvent` (the event page's access rule), `resolveDisplayLinkEvent`, `loadNowScreenData`, the ETag and headers |
| `lib/nowScreenToken.ts` | Display tokens: 32 random bytes, stored as a hex SHA-256 digest |
| `lib/core/nowScreen.ts`, `app/actions/nowScreen.ts` | `setNowScreenNoticeForUser`, `createDisplayLinkForUser`, `revokeDisplayLinkForUser` |
| `app/[orgSlug]/[eventSlug]/now/page.tsx`, `app/display/[token]/page.tsx` | The two screen pages |
| `app/api/now/[orgSlug]/[eventSlug]/route.ts`, `app/api/display/[token]/route.ts` | The JSON the screen polls |
| `components/nowScreen/NowScreen.tsx`, `NowScreenSettings.tsx` | The screen and the dashboard settings card |
| `lib/kioskPath.ts` | `isKioskPath`: the screen and the station page render without site chrome |
| `prisma/migrations/20270201141300_event_now_screen/migration.sql` | `EventNowScreen` |

## How it works

### Data

`EventNowScreen` has one row per event (primary key `eventId`, cascades from `Event`):

| Column | Meaning |
| --- | --- |
| `notice` | One line shown on every screen, at most 200 characters (CHECKs `EventNowScreen_notice_length`, `EventNowScreen_notice_single_line`) |
| `displayTokenHash`, `displayTokenCreatedAt` | The display link's digest (unique) and when it was made. Both null or both set (CHECK `EventNowScreen_display_token_shape`) |

### Who can see a screen

- **The public address** uses `resolvePublicEventAccess`, the event page's own rule: live public and approval-required events for anyone, invite-only events for invited signed-in guests, previews for organisers who can edit the page or programme. Drafts, hidden, cancelled and unreleased events are not found.
- **A display link** (`/display/:token`) opens the screen without signing in, whatever the event's privacy, but only while the event is live (published with its website released). Replacing or turning it off makes screens using it say "This screen is no longer available" at their next update.

### What it shows

Only published sessions and published speakers' names. Each track shows the running session and the upcoming ones (up to four per track); a session that runs over shows **Running N min over** and stays on until it really ends, and later sessions show how late they start next to their planned time ([Programme and live delays](/features/events-and-websites#programme-and-live-delays)). `?track=` (a track's name or id) and `?room=` (a track's name) narrow the screen, ignoring case and repeatable, at most 10 values; in Yuyu a track is the room, stage or stream, so both match tracks.

### Polling

The screen polls `GET /api/now/:orgSlug/:eventSlug` (or `GET /api/display/:token`) every 30 seconds with `If-None-Match`; an unchanged programme costs a `304`.

- **Answer:** event title, time zone and dates, the notice, and tracks with their running and upcoming sessions (titles, types, speaker names, live times). Never people, emails or links.
- **Headers:** `private, no-cache, no-store`, `X-Robots-Tag: noindex`. Refusals are one short JSON `404` (or `429` with `Retry-After: 60`) that never says which case it was.
- **Rate limit:** `nowScreen`, 240 a minute per address, counted in memory while Redis is unavailable so screens keep working.
- **Client:** moves on by itself between polls using the server's clock, keeps the last programme with a note when offline, offers **Full screen**, and keeps the display awake with the Screen Wake Lock API where allowed. It renders no page-visit beacon, so screens never count as visits.

### Settings

On the dashboard **Programme schedule** page:

| Setting | Who | Audit |
| --- | --- | --- |
| Notice | `PUBLISH_AND_SCHEDULE` (owners and admins always) | `EVENT_NOW_SCREEN_NOTICE_SET` (`cleared`, `length`) |
| Create or replace the display link | Members with `events.publish` (never a co-organiser grant); `action` rate limit | `EVENT_DISPLAY_LINK_CREATED` (`replaced`) |
| Turn the display link off | Same | `EVENT_DISPLAY_LINK_REVOKED` |

The new link's path is shown to the organiser once; only its digest is stored, and audit rows never contain it.

### Headers and crawlers

`/display/:token` and `/api/display/:token` send `Referrer-Policy: no-referrer`; `proxy.ts` lists `/display/:token` among the pages that must never be stored (`isNoStorePage`); both screen pages are `noindex`; `robots.txt` disallows `/display/`; and `display` is a reserved organisation slug.

## Invariants

- **Programme fields only** in the polled answer: no attendee data, no links, no tokens.
- **Same visibility as the event page** at the public address; display links only for a live event.
- **The display token is a capability**: shape-checked before lookup, stored as a digest, never logged or audited.
- **The server's clock decides** what is "now"; the device clock only animates between polls.

## Testing

| Test | Covers |
| --- | --- |
| `tests/unit/now-screen.test.ts`, `tests/unit/kiosk-path.test.ts` | Now and next with delays and overruns, filters, notice normalisation, kiosk paths |
| `tests/integration/now-screen.db.test.ts` | Visibility, display links, permissions, ETags |
| `tests/e2e/now-screen.spec.ts` | The live screen and a display link |

## Further reading

- [Session check-in](/features/session-check-in), which uses the same live windows for room mode
- [Personal agenda](/features/personal-agenda), the guest's own view of the programme
- Yuyu's [FEATURES.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/FEATURES.md) ("Now and next screen")
