# Analytics

Yuyu has four analytics surfaces: the event dashboard's **Analytics** tab, an organisation-wide **Analytics** page for owners and admins, cookieless **page visit** counts shown on both, and a super-admin **Adoption** page. Three of them are read models over data Yuyu already stores (registrations, check-ins, attendance replies, feedback, audit events). Only page visits collect anything new, and they are built to keep nothing about a visitor: only daily totals per event.

Every number leaves the server as a count or a time. No analytics surface selects names, emails, ticket tokens or typed answers.

## Key files

| Path | Role |
| --- | --- |
| `components/event-dashboard/panels/AnalyticsPanel.tsx` | The event Analytics tab. Refuses viewers without `canViewAnalytics`, then loads only the sections that have something to show |
| `components/event-dashboard/analytics/metrics.ts` | Pure helpers: funnel, sign-up timeline, `arrivalWindows` (shared with the PDF report, which re-exports it from `lib/eventReportPdf.ts`), `occurrenceTurnout` |
| `components/event-dashboard/analytics/AnalyticsSections.tsx` | The deeper cards: At the door, Check-in lists, Are you still coming?, Teams, What guests told you |
| `lib/eventDashboard/analytics.ts` | Loaders for those cards and for a series' **How each date went**: `loadCheckInTimes`, `loadCheckInSources`, `loadDayCheckIns`, `loadReturningGuests`, `loadRegistrationChoiceSummary`, `loadAttendanceOutcome`, `loadTeamMetrics`, `loadSeriesOccurrenceStats` |
| `app/dashboard/[orgSlug]/analytics/{layout,loading,page}.tsx` | Organisation analytics. The layout awaits `guardOrgRole(orgSlug, "ADMIN")` above the loading screen; the page checks `requireOrgRole` again |
| `lib/orgAnalytics.ts` | Organisation read model: `loadOrgAnalyticsRows`, `loadRepeatAttendance`, every query scoped by `organisationId` |
| `lib/orgAnalyticsMetrics.ts` | Pure helpers: ranges and sorts, UTC windows, turnout and fill, totals, month or year columns, repeat-attendance groups, CSV rows |
| `components/org-analytics/OrgAnalyticsSections.tsx` | The organisation page's cards and the **Every event** table |
| `app/api/exports/orgs/[orgSlug]/analytics/route.ts` | **Download CSV** |
| `components/analytics/PageVisitBeacon.tsx`, `visitSource.ts` | The client beacon and the tab's remembered visit source |
| `app/api/visits/route.ts` | `POST /api/visits`: receives one page view |
| `lib/pageAnalytics/normalize.ts` | Pure rules: the strict beacon body, value and referrer normalisation, entry sources, crawler and phone detection, Do Not Track and GPC, UTC days |
| `lib/pageAnalytics/record.ts` | Request side: `recordPageView`, `recordShortLinkVisit`, `recordRegistrationSource`, `isPageAnalyticsEnabled` |
| `lib/pageAnalytics/store.ts` | Short-lived counters: Redis (`yuyu:pa:*`) or an in-process map without Redis |
| `lib/pageAnalytics/flush.ts` | `flushPageAnalytics`: moves counters into PostgreSQL once a minute |
| `lib/pageAnalytics/read.ts` | `loadEventPageVisits`, `loadOrgPageVisits` |
| `components/analytics/PageVisitsCard.tsx` | The **Page visits** card on both dashboards |
| `components/super-admin/PageAnalyticsControl.tsx`, `app/actions/instance-settings.ts` | The super-admin switch (`setPageAnalyticsEnabled`) |
| `app/super-admin/adoption/page.tsx`, `lib/featureAdoption.ts` | The Adoption page |
| `prisma/migrations/20270110000000_page_analytics/migration.sql` | `EventPageDailyStat`, `EventTrafficSource`, `InstanceSetting.pageAnalyticsEnabled` |

## Event Analytics tab

The tab is one of the event dashboard's server-rendered panels (`?tab=analytics`, see [Events and websites](/features/events-and-websites)). It needs `canViewAnalytics`, which is the registrations capability: owner or admin, or a `MANAGE_REGISTRATIONS` grant on the event. Anyone else sees "You do not have permission to see registration numbers for this event."

It shows the key numbers, the registration funnel (each step a share of the previous one, never over 100%) and the sign-up timeline, then these cards, each only when it has something to show:

| Card | Shows | Source |
| --- | --- | --- |
| **At the door** | Once anyone is checked in: check-ins per time window (15, 30 or 60 minutes, wider for long days, at most 16 columns) with the busiest window; how people got in (desk, venue station, offline sync), each guest counted once by their latest check-in; on events with [per-day check-in](/features/daily-check-in), each day's count against everyone going and how many came on more than one day | `loadCheckInTimes`, `loadCheckInSources`, `loadDayCheckIns`, `loadReturningGuests` |
| **Check-in lists** | Collected and eligible for each open list | `loadCheckInLists` |
| **Are you still coming?** | Attendance confirmation replies set against the door ("38 of 40 who said yes were checked in"); hidden until someone was asked | `loadAttendanceOutcome` |
| **Teams** | On TEAM events: teams, solo registrants, how many have a place, average team size (never names or members, crew left out) | `loadTeamMetrics` |
| **What guests told you** | Choice questions (dropdown, single choice, checkboxes, yes/no) counted over confirmed guests, in the form's order. Typed-in "Other" answers become one count and never leave the loader; free-text questions are left out, as in the PDF report | `loadRegistrationChoiceSummary` |
| **Page visits** | See [Page visits](#page-visits) | `loadEventPageVisits` |

Check-in counts are over confirmed guests only: a waitlist override and other events' guests are left out.

**Series: How each date went.** A recurring series' dashboard page (`/dashboard/:orgSlug/series/:seriesId`) shows going, waitlist, checked in and turnout for the 12 latest finished dates and the next 3 (`loadSeriesOccurrenceStats`), to viewers with `canManageRegistrations`. Turnout is the share of people going who were checked in.

The post-event PDF report is unchanged and is described in [Feedback, certificates and reports](/features/feedback-certificates-reports).

## Organisation analytics

**Analytics** in the dashboard sidebar opens `/dashboard/:orgSlug/analytics`, for owners and admins only. The sidebar link is shown only to them; the segment layout awaits `guardOrgRole(ADMIN)` outside the loading screen, so a member gets a real redirect rather than a streamed 200, and the page calls `requireOrgRole(ADMIN)` itself.

- **Period** (`?range=`): `90d`, `12m` (default), `year` or `all`. An unknown value falls back to the default.
- **What counts**: every event and series date of the organisation that **started** in the period, in status `PUBLISHED` or `HIDDEN`. Drafts, cancelled events and future dates are left out. At most 2,000 events and 2,000 series dates are read per period, newest first, and the page says so when there were more.
- **Key numbers**: events and registrations, going and checked in, turnout and no-shows (finished events only), and feedback responses with the share of checked-in guests who replied (only at events with a feedback form).
- **Guests over time**: going and checked in per month by the events' start in UTC, or per year when the period spans more than 24 months, with a screen-reader table.
- **People who come back**: distinct people with a confirmed place at two or more events, and those checked in at two or more, counted in the database by registration key (account, or guest email), so close rather than exact. Crew are left out, and any "how many events" group under 5 people shows "fewer than 5".
- **Every event**: up to 100 rows (`?sort=date|going|turnout|fill|feedback`, missing values last), each linking to the event's Analytics tab.
- **Page visits** for the one-off events in the period (series dates have no counted page).

### Download CSV

`GET /api/exports/orgs/:orgSlug/analytics?range=` streams one row per event and series date in the period, newest first, with the columns `Start (UTC)`, `Event`, `Kind`, `Registrations`, `Going`, `Waitlist`, `Checked in`, `Turnout %`, `Capacity`, `Full %` and `Feedback responses`: counts and titles only.

- Owner or admin membership of the organisation. A missing session, a plain member, another organisation, an unknown organisation and a malformed slug or range all get the same empty `404`.
- `orgAnalyticsExport` rate limit: 20 an hour per user, answered with `429` and `Retry-After`.
- Audited as `ORG_ANALYTICS_EXPORTED` with the range and row count only. The action is on the super-admin Security page's list of sensitive audits.
- `private, no-store`.

Organisation analytics are on the web dashboard and this CSV only, not in the machine or mobile APIs.

## Page visits

Visits to a live event's public page and programme are counted first-party, without cookies, as daily totals. Counting is on unless the super-admin turns it off. The design record is in Yuyu's `docs/DECISIONS.md` (2026-12-24): third-party analytics scripts stay out because they would need a looser Content-Security-Policy and would see ticket and invitation URLs.

```mermaid
sequenceDiagram
  participant B as Browser (event page)
  participant V as POST /api/visits
  participant R as Redis counters
  participant S as runOutboxScheduler
  participant DB as PostgreSQL
  B->>V: event id, referring host, utm values
  V->>V: same-origin, size, pageView limit, strict body
  V->>V: skip DNT or GPC, crawlers, switch off, event not live
  V->>R: view, phone, entry source, visitor hash into HyperLogLog
  V-->>B: empty 204
  S->>R: take each event-day once
  S->>DB: add to EventPageDailyStat and EventTrafficSource
```

### The beacon

`PageVisitBeacon` is rendered on `/:orgSlug/:eventSlug` and its `/schedule` page only, and only when the event is `PUBLISHED` with a released website and the viewer is not previewing. A viewer who can edit the event (`EDIT_DETAILS` or `PUBLISH_AND_SCHEDULE`) is a preview, so organisers checking their own page are not counted. It is never rendered on ticket, pass, invitation, certificate, crew, team or submission pages.

On mount it sends nothing when the browser has Global Privacy Control or Do Not Track on. Otherwise it posts `{ e, i?, h?, s?, m?, c? }` with `credentials: "omit"` and `keepalive`:

| Field | Meaning |
| --- | --- |
| `e` | The event id |
| `i` | `true` for a move within the visit: a view, not an entry |
| `h` | The referring **host name** from `document.referrer`, never the full address |
| `s`, `m`, `c` | The page link's `utm_source`, `utm_medium` and `utm_campaign` |

The first view of an event in a browser tab is its **entry**. The beacon remembers how that visit began in `sessionStorage` (key `yy-visit-source:<orgSlug>/<eventSlug>`, gone when the tab closes); later views in the tab, including client-side moves that keep the original referrer, are sent with `i: true`. A referrer on the site's own host counts as a move, not a source.

### Receiving a view

`POST /api/visits` always answers an empty `204` with `Cache-Control: no-store`, whether or not the view was counted, and reads or sets no cookie. It accepts only a same-origin browser fetch (`isSameOriginMutation`, plus `Sec-Fetch-Site: same-origin` and an `Origin` equal to the `NEXT_PUBLIC_BASE_URL` origin, the same rule as `/api/client-errors`), refuses a declared or streamed body over 2 KiB, applies the `pageView` rate limit (120 a minute per client address, generous because venues share an address), and parses the body with a strict schema. It is recorded as `"same-origin"` in the route inventory in `tests/unit/same-origin-guard.test.ts`.

`recordPageView` then skips the view when the request carries `Sec-GPC: 1` or `DNT: 1`, the user agent looks like a crawler, link preview or script (or is missing or very short), counting is off, or the event is not published with a released website. Every function on the request side is best effort: a Redis or database failure only means a view is not counted.

**What is stored**:

- **Sources** are normalised on the server whatever the browser sent: lowercased, accents removed, anything outside `[a-z0-9._-]` turned into a hyphen, at most 64 characters. A visit's source is its `utm_source` (with medium and campaign) when it has one, otherwise the referring host (without `www.`, with redirect hosts such as `t.co` or `l.facebook.com` mapped to their site), otherwise direct. IP addresses and hosts with ports are not sources.
- **Distinct visitors**: a HyperLogLog per event and UTC day over `sha256(daily salt, client address, user agent, event id)`. The salt is random per UTC day, kept only in the counter store for two days, and never written to PostgreSQL, so a stored count cannot be linked to a person, a day or another event. A visitor who comes on two days counts twice in a total.
- **Phones**: views whose user agent looks like a phone.

### Short-link visits and registration credit

- **Short links.** When the public short-link redirect resolves an event code, `recordShortLinkVisit` counts a short-link visit after the redirect is sent (`after()` in `lib/shortLinkResolve.ts`). Event group codes are not counted.
- **Registrations.** The registration form reads the tab's remembered source and sends it as `visit` with `POST /api/rsvp`. Only when that request actually created a new registration for a one-off event (not a series date) does the route call `recordRegistrationSource` after the response, which normalises the source again and adds one registration to it. A malformed `visit` or a repeated address credits nothing and never changes the answer. See [Registration and RSVP](/features/registration-and-rsvp).

### Counters and the flush

Counts go to Redis first, so every replica adds to the same counters and a busy event page never contends on a database row. Without `REDIS_URL` an in-process store is used (development and tests). Redis keys, all under `yuyu:pa:`:

| Key | Holds | Expires |
| --- | --- | --- |
| `yuyu:pa:salt:<day>` | The day's random salt | 2 days |
| `yuyu:pa:c:<day>:<eventId>` | Views, phone views, short-link visits | 3 days |
| `yuyu:pa:sv:<day>:<eventId>`, `yuyu:pa:sr:<day>:<eventId>` | Entry views and registrations per source | 3 days |
| `yuyu:pa:u:<day>:<eventId>` | The visitor HyperLogLog | 3 days |
| `yuyu:pa:dirty` | Event-days with something to flush | — |

Every scheduler pass (`runOutboxScheduler`, after retention) calls `flushPageAnalytics` (see [Background jobs](/architecture/background-jobs)). Taking an event-day pops it from the dirty set and deletes its counters, so any number of replicas can flush at once and each count is added exactly once. The flush upserts `EventPageDailyStat` (adding views, taking the larger visitor count, since the HyperLogLog is kept for the day) and `EventTrafficSource`, both only `WHERE EXISTS` the event, so a deleted event's counts are dropped. A failed write restores that event-day for the next pass. Past 50 sources for one event and day, new sources are added to `other`. One pass handles at most 2,000 event-days and never fails the scheduler pass. If the scheduler stops for more than 3 days, the counts of that time expire uncounted; nothing else is affected.

### Data model

| Model / field | Meaning |
| --- | --- |
| `EventPageDailyStat` | One row per event and UTC day: `views`, `visitors`, `mobileViews`, `shortLinkVisits`. Primary key (`eventId`, `day`), cascades from `Event`, CHECK `EventPageDailyStat_counts_non_negative` |
| `EventTrafficSource` | One row per event, day, `source`, `medium` and `campaign`: entry `views` and `registrations`. CHECK `EventTrafficSource_value_shape` keeps each value to `[a-z0-9._-]{0,64}`; empty `source` means direct |
| `InstanceSetting.pageAnalyticsEnabled` | The switch, default `true` |

### The Page visits card

The event Analytics tab and organisation analytics show **Page visits** once anything has been counted, to the same people as the other numbers: page views, visitors, the share of entries that signed up ("Signed up during a visit"), short-link visits (event) or the phone share (organisation), a 30-day chart in UTC with a screen-reader table, and the top 8 sources with their sign-ups (the rest added up). When counting is off, the card says the numbers are from before.

### Turning it off

**Super admin → Settings → Page visits** turns counting off and on (`setPageAnalyticsEnabled`: `requireSuperAdminMfa`, the `action` rate limit, audited as `PAGE_ANALYTICS_SETTING_UPDATED` with the boolean). It stops counting at once on the server that saved it and within 30 seconds on the others (the setting is cached per process). Counts already made stay until their events are deleted. The built-in privacy policy has a **Page visit counts** section describing all of this (see [Branding and legal pages](/features/instance-branding-and-legal)).

## Super-admin Adoption page

`/super-admin/adoption` (**Adoption** in the super-admin top bar) is read-only and calls `requireSuperAdminMfa()` itself. `lib/featureAdoption.ts` counts from existing tables when the page opens; nothing is tracked for it, and it selects counts and group-bys only.

- **Headline numbers**: organisations with events, and those with an event or series date that started in the last 30 days; events in the last 90 days; active organisers (distinct people with audited organisation actions in the last 7 and 28 days); and Yuyu app users in the last 30 days (mobile sessions used).
- **Page visit counting**: whether it is on or off on this instance now, read straight from `InstanceSetting` (not through the 30-second cache), with a link to Settings → **Page visits**.
- **Features**: for 18 event features (registration questions, approval, invite only, teams, event groups, programme, co-organisers, crew, short links, guest emails, attendance confirmation, page visits counted, door station, check-in lists, per-day check-in, feedback, certificates, judging) and 4 organisation-wide ones (series, event groups, webhooks, API access), the organisations that have used each, their share, and use in the last 90 days. **Page visits counted** means a counted event with at least one `EventPageDailyStat` row.

Drafts and cancelled events are left out. See [Super admin](/features/super-admin).

## Invariants

- **Counts only.** No analytics loader returns names, emails, ticket tokens or typed answers. Typed "Other" answers are folded into one count inside the loader.
- **Event numbers follow `canViewAnalytics`**, series numbers `canManageRegistrations`, organisation analytics owner or admin. Keep every organisation query scoped by `organisationId`.
- **The visits endpoint never says why.** Every request gets the same empty `204`, and only live events are counted, so it reveals nothing about hidden events.
- **Nothing about a visitor is stored.** No cookie, no IP address or user agent in PostgreSQL, no full referring URL, and the daily salt never leaves the counter store.
- **The beacon stays off pages with bearer tokens in their URL**, and sends no path.
- **The numbers are a guide, not a billing figure.** Anyone can inflate an event's counts with forged requests up to the rate limit.

## Making changes

**Add an event analytics card**: add a `cache()`d loader to `lib/eventDashboard/analytics.ts` that takes an event the caller has already resolved and returns counts, render it from `AnalyticsPanel.tsx` only when it has data, and cover it in `tests/integration/event-analytics.db.test.ts`, including another event's rows being left out.

**Add a column to organisation analytics**: extend the row in `lib/orgAnalytics.ts` (keep the query scoped and bounded), the totals, sort and CSV helpers in `lib/orgAnalyticsMetrics.ts`, and `tests/unit/org-analytics.test.ts`. A new CSV column must stay a count or a title.

**Change what a page view carries**: change `pageViewBodySchema` in `lib/pageAnalytics/normalize.ts` and the beacon together, keep the body strict and small, and never add a path, full URL or identifier. A new stored value needs a database CHECK like `EventTrafficSource_value_shape` and a line in the built-in privacy policy (`lib/privacyPolicy.ts`, whose wording is pinned by `tests/unit/privacy-policy.test.ts`).

**Add an adoption feature**: add a `{ key, label, group, where }` entry to `lib/featureAdoption.ts` (keys must be unique) and a case to `tests/integration/feature-adoption.db.test.ts`.

## Testing

| Test | Covers |
| --- | --- |
| `tests/unit/event-dashboard-overview-metrics.test.ts`, `event-analytics-depth.test.ts` | Funnel, capacity and sign-up timeline; arrival windows shared with the PDF report, check-in sources, choice-answer counts with typed answers folded into "Other", the attendance sentence, series turnout |
| `tests/integration/event-analytics.db.test.ts` | The deeper loaders: latest check-in wins, waitlist overrides and other events left out, per-day counts, typed answers never returned, attendance replies, team counts without crew, series stats kept to their series |
| `tests/unit/org-analytics.test.ts` | Range and sort parsing, UTC windows, turnout and fill never over 100%, totals, month and year columns, small repeat groups hidden, sorting, CSV rows |
| `tests/integration/org-analytics.db.test.ts` | Only started, counted events of the organisation; repeat attendance inside the organisation; the CSV for owner and admin with one audit row each; the same empty 404 for every refusal; the 429 |
| `tests/unit/page-analytics.test.ts` | Normalisation, entry sources, the strict body, crawler and phone detection, DNT and GPC, the 50-source cap, the in-process store taking and restoring, chart and ranking |
| `tests/integration/page-analytics.db.test.ts` | Counting and exactly-once flush, every not-counted case returning the same empty 204, the switch, daily salts, the source cap, deleted events, registration credit through `POST /api/rsvp`, read models without emails |
| `tests/integration/page-analytics-redis.db.test.ts` | The Redis store against a real Redis (skipped without `REDIS_URL`) |
| `tests/unit/short-link-resolve.test.ts`, `same-origin-guard.test.ts`, `privacy-policy.test.ts` | A short-link visit counted only for a live event; the beacon route's recorded decision; the pinned policy wording |
| `tests/e2e/page-visits.spec.ts` | One cookieless beacon with utm values, the programme as an internal move, nothing sent with GPC |
| `tests/integration/feature-adoption.db.test.ts` | Unique feature keys, recent and all-time counts, drafts and cancelled events adding nothing, series dates and audited actions, events with page visits, and the on/off value following the instance setting |
| `tests/unit/dashboard-loading-boundaries.test.ts`, `tests/e2e/dashboard-not-found.spec.ts`, `tests/e2e/legal-pages.spec.ts` | The guarded loading screen; owner 200, member and other-organisation redirects and CSV 404s; opening Adoption as the super-admin, with the page visits row, the on/off line and its Settings link |

```bash
npx vitest run tests/unit/event-analytics-depth.test.ts tests/unit/org-analytics.test.ts tests/unit/page-analytics.test.ts
npm run test:integration -- tests/integration/event-analytics.db.test.ts tests/integration/org-analytics.db.test.ts tests/integration/page-analytics.db.test.ts tests/integration/feature-adoption.db.test.ts
npx playwright test tests/e2e/page-visits.spec.ts
```

## Further reading

- [docs/FEATURES.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/FEATURES.md) (Event analytics, Organisation analytics, Page visits)
- [docs/SECURITY.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/SECURITY.md) and [docs/DECISIONS.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/DECISIONS.md) (2026-12-24)
- [Permissions](/architecture/permissions) for `canViewAnalytics` and organisation roles
- [Background jobs](/architecture/background-jobs) for the scheduler pass
- [Super admin](/features/super-admin) for the switch and the Adoption page
