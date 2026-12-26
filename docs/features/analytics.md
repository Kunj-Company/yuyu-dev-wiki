# Analytics

Yuyu's analytics are all first-party: everything is counted in Yuyu's own PostgreSQL and Redis, with no outside analytics service. There are six surfaces:

- the event dashboard's **Analytics** tab, and the **Responses** summary on its Feedback tab
- **How each date went** on a recurring series
- **How the group is going**, **Page visits**, **Registration form** and **Where people stop** on an event group's dashboard page
- the organisation **Analytics** workspace for owners and admins, with custom periods, filters, comparisons, tabs and a CSV
- the super-admin **Adoption** page

Most numbers are read models over data Yuyu already stores: registrations, check-in history, attendance replies, feedback and audit events. Four things are recorded specifically for analytics, and each is built to hold nothing about a person:

| Recorded | Where | Written by |
| --- | --- | --- |
| Page visits to live event pages and event group pages | `EventPageDailyStat`, `EventTrafficSource`, `EventGroupPageDailyStat`, `EventGroupTrafficSource` | `POST /api/visits` and short-link redirects to Redis, then the scheduler flush |
| How the registration form is used, on live event pages and event group pages | `EventFormDailyStat`, `EventFormFieldDailyStat`, `EventGroupFormDailyStat`, `EventGroupFormFieldDailyStat` | `POST /api/form-events`, tracked `POST /api/rsvp` requests and tracked group bookings to Redis, then the scheduler flush |
| Registration status history | `RsvpStatusChange` | A PostgreSQL trigger on `RSVP` |
| Broadcast delivery counts | `EventBroadcast.deliveredCount`, `failedCount`, `skippedCount` | The outbox worker, in the transaction that finishes each message |

Every number leaves the server as a count, a time or a duration. No analytics surface selects guests' names, emails, ticket tokens or typed answers. The one exception for names is **Who checked people in**, which shows team members' names to owners and admins.

## Key files

| Path | Role |
| --- | --- |
| `components/event-dashboard/panels/AnalyticsPanel.tsx` | The event Analytics tab. Refuses viewers without `canViewAnalytics`, then renders each section only when it has something to show |
| `components/event-dashboard/analytics/AnalyticsSections.tsx`, `metrics.ts` | Key numbers, funnel, status mix, timeline, At the door, Check-in lists, Are you still coming?, Teams, What guests told you; pure helpers (`arrivalWindowsFromQuarters`, `signupTimelineFromDays`, `attendanceOutcomeSentence`) |
| `lib/eventDashboard/analytics.ts` | Loaders for those cards, counted in SQL (`loadArrivalQuarters`, `loadCheckInSources`, `loadDayCheckIns`, `loadReturningGuests`, `loadRegistrationChoiceSummary`, `loadAttendanceOutcome`, `loadTeamMetrics`, `loadSeriesOccurrenceStats`) |
| `lib/eventDashboard/timing.ts`, `components/event-dashboard/analytics/TimingSection.tsx`, `timing.ts` | Sign-up days, the weekday × hour heatmap, lead time, sign-up pace (`loadSignupDays`, `loadSignupHeatmap`, `loadLeadTime`, `loadSignupPace`, `loadSeriesLeadTimes`) |
| `lib/eventDashboard/benchmarks.ts`, `ComparisonSection.tsx`, `benchmarks.ts` | **Compared with your other events** (`loadEventComparison`) |
| `lib/eventDashboard/doorOps.ts`, `DoorOpsSection.tsx`, `LiveDoorCard.tsx`, `doorOps.ts` | **How the door ran** (`loadDoorOps`) and **Live now** (`loadLiveDoor`) |
| `app/api/events/[eventId]/analytics/live/route.ts` | `GET /api/events/:eventId/analytics/live`, polled by **Live now** |
| `lib/rsvpStatusHistory.ts`, `lib/eventDashboard/statusHistory.ts`, `StatusHistorySection.tsx`, `statusHistory.ts` | Reasons for the status history trigger, and **Sign-ups, cancellations and the waitlist** (`loadStatusHistory`) |
| `lib/eventDashboard/emailReach.ts`, `EmailReachCard.tsx` | The **Emails** card (`loadEmailReachSummary`); see [Email and broadcasts](/features/email-and-broadcasts) |
| `lib/eventDashboard/feedback.ts`, `components/event-dashboard/feedback/FeedbackDepth.tsx` | The Feedback tab's response rate, responses by day and choice counts |
| `lib/eventGroupAnalytics.ts`, `lib/eventGroupAnalyticsMetrics.ts`, `components/event-groups/GroupAnalyticsSection.tsx` | **How the group is going** (`loadGroupAnalytics`) |
| `app/dashboard/[orgSlug]/analytics/{layout,loading,page}.tsx` | The organisation workspace. The layout awaits `guardOrgPermission(orgSlug, "analytics.view")` above the loading screen; the page checks `requireOrgPermission` again |
| `lib/orgAnalytics.ts` | SQL aggregates in one REPEATABLE READ snapshot (`withAnalyticsSnapshot`, `OrgAnalyticsTimeoutError`), the default zone, tag and group options, `resolveGroupFilter`, rows and per-tab loaders |
| `lib/orgAnalytics/filters.ts` | URL filters: lenient and strict parsing, windows, comparison windows, buckets, `orgAnalyticsHref` |
| `lib/orgAnalytics/load.ts`, `compare.ts`, `csv.ts`, `lib/orgAnalyticsMetrics.ts` | The per-tab loader, groupers (top events, per tag, format, privacy, weekday), CSV columns, totals and suppression |
| `components/org-analytics/*` | `FilterBar`, `OrgAnalyticsSections`, `AudienceCards`, `TimingCards`, `CompareCards`, `TrafficCard` (`TrafficCards`, the **Page visits** tab), `CopyLinkButton` |
| `app/api/exports/orgs/[orgSlug]/analytics/route.ts` | **Download CSV** |
| `components/analytics/PageVisitBeacon.tsx`, `visitSource.ts` | `PageVisitBeacon` and `GroupPageVisitBeacon`, and the tab's remembered visit source |
| `app/api/visits/route.ts` | `POST /api/visits`: one page view, for an event (`e`) or a group (`g`) |
| `lib/pageAnalytics/{normalize,record,store,flush,read}.ts` | Page visit rules, request side, Redis counters (`yuyu:pa:*`), the flush and the read models |
| `lib/groupPageViewer.ts` | `loadGroupPageForViewer`: decides whether the group page renders the beacon |
| `components/analytics/PageVisitsCard.tsx` | The **Page visits** card on the event tab (`scope="event"`) and the group page (`scope="group"`). It still accepts an `organisation` scope, but the organisation workspace now uses `TrafficCards` |
| `components/analytics/useFormFunnel.ts`, `formFunnel.ts` | The registration form tracker and its state machine |
| `app/api/form-events/route.ts` | `POST /api/form-events`: one form step, for an event (`e`) or a group (`g`) |
| `lib/formAnalytics/{normalize,record,store,flush,read}.ts` | Form counting rules, request side, Redis counters (`yuyu:fa:*`, group forms `yuyu:fga:*`), the flushes and the read models |
| `components/analytics/FormFunnelCard.tsx`, `FieldDropOffCard.tsx` | **Registration form** and **Where people stop**, on the event tab (`EventFormFunnelCard`, `EventFieldDropOffCard`) and the group page (`GroupFormFunnelCard`, `GroupFieldDropOffCard`) |
| `components/super-admin/PageAnalyticsControl.tsx`, `app/actions/instance-settings.ts` | The super-admin switch (`setPageAnalyticsEnabled`), one switch for page visits and form counting |
| `app/super-admin/adoption/page.tsx`, `lib/featureAdoption.ts` | The Adoption page |

## Event Analytics tab

The tab is one of the event dashboard's server-rendered panels (`?tab=analytics`, see [Events and websites](/features/events-and-websites)). It needs `canViewAnalytics`, which is the registrations capability: owner or admin, or a `MANAGE_REGISTRATIONS` grant on the event. Anyone else sees "You do not have permission to see registration numbers for this event." Two parts are narrower: **Compared with your other events** and the names in **Who checked people in** are for organisation owners and admins only (`permissions.isAdmin`). They show other events' titles and team members' names.

The sections, in page order, each shown only when it has something to show:

| Section | Shows | Loader |
| --- | --- | --- |
| Key numbers, funnel, status mix | Going against capacity, waitlist, waiting for approval, turnout; the funnel (each step a share of the previous one, never over 100%) | `loadRsvpStatusCounts`, `loadFeedbackCount` |
| Sign-up timeline | Registrations per local day, the busiest day and the last 7 days. Counted per day in PostgreSQL, so a large event never loads one row per guest | `loadSignupDays` |
| **Day and hour of sign-ups** | A weekday × hour heatmap in the event's time zone (at most 168 cells, a real `<table>` with a count in every cell for screen readers) | `loadSignupHeatmap` |
| **How far ahead people sign up** | Six lead-time groups (less than a day, 1–2, 3–7, 8–14, 15–30, more than 30 days), the median and, once check-in starts, the share of each group who came | `loadLeadTime` |
| **Sign-up pace** | Before the start of an individual event: places taken in the last 7 days and a straight-line estimate of when it fills or how many places are taken by the start, always labelled **Estimate**. Hidden below 10 places taken or with sign-ups on fewer than 3 of the last 7 days | `loadSignupPace` |
| **Compared with your other events** | Owners and admins only. This event against the previous comparable event and the organisation's usual (median of the last 10 finished events with registrations; at least 3 needed): registrations at this point and at 30, 14, 7 and 1 days before and by the start, then going, turnout and feedback per person checked in | `loadEventComparison` |
| **At the door** | Check-ins per time window (from quarter-hour counts) with the busiest window; desk, venue station or offline sync, each guest counted once by their latest check-in; on [per-day check-in](/features/daily-check-in) events, each day's count and guests who came on more than one day | `loadArrivalQuarters`, `loadCheckInSources`, `loadDayCheckIns`, `loadReturningGuests` |
| **Live now** | From two hours before the start until the end: checked in against going (today's day on per-day events), check-ins in the last 15 minutes and the last hour, open list progress. Polls the [live route](#live-now-route) | `loadLiveDoor` |
| **How the door ran** | Every check-in action, not each guest once: check-ins and undos, the busiest minute, the best five minutes as check-ins per minute, check-in desk / Yuyu app / door station / offline sync / Machine API (check-ins recorded by an API client), how many team members checked guests in, and a row per day (per-day events) and per check-in list. Owners and admins also see **Who checked people in** by name (never email; stations as "Door station", deleted accounts as "Removed account"); co-organisers see only the number of people | `loadDoorOps` |
| **Are you still coming?**, **Check-in lists**, **Teams** | Attendance replies against the door, with the reply rate, the median reply time and who said no but came; collected against eligible per open list; teams, solos and average team size | `loadAttendanceOutcome`, `loadCheckInLists`, `loadTeamMetrics` |
| **What guests told you** | Choice questions counted over confirmed guests in the form's order; typed "Other" answers are one count and never leave the loader; free-text questions are left out | `loadRegistrationChoiceSummary` |
| **Sign-ups, cancellations and the waitlist** | From the [status history](#registration-status-history): sign-ups recorded against today's registrations, sign-ups above and cancellations below the line per day, cancellations by reason and by how long before the start, waitlist promotions (automatic or by an organiser) with the median wait, approvals with the median time to decide, and after the event no-shows by how they got their place | `loadStatusHistory` |
| **Page visits** | See [Page visits](#page-visits) | `loadEventPageVisits` |
| **Sign-ups by speaker and sponsor links** | Visits and sign-ups from each speaker's and sponsor's [share kit](/features/share-kits) link (and guests' "I'm going" links), from the page-visit traffic sources with `utm_medium=social`. Counts only | `loadShareKitReach` (`lib/eventDashboard/shareKitReach.ts`) |
| **Session attendance** | With [session check-in](/features/session-check-in) on: guests checked in per session list and, when personal agendas are on, how many starred the session and how many of those came. Counts only | `loadSessionAttendance` (`lib/eventDashboard/sessionAttendance.ts`) |
| **Emails** | Emails sent, delivered of the tracked recipients, failed and skipped, and visits and sign-ups from the emails' own links, over the event's latest 500 broadcasts. Viewers who can send emails (owners and admins) also see the latest three by subject | `loadEmailReachSummary` |
| **Registration form**, **Where people stop** | See [Registration form](#registration-form). A grouped event shows a short **Registration form** note instead, because its guests register through the group's form: owners and admins get a link to the group's page, where the [group's form](#event-group-forms) is counted | `loadEventFormFunnel`, `loadEventFieldDropOff` |

Notes that apply across the tab:

- Timing, lead time and the heatmap count **sign-ups**: crew, door walk-ins and children registered with a parent are left out. The comparison leaves out crew and walk-ins.
- These are **current registrations**: a cancelled registration is deleted, so the timing cards cannot count it and say so. Only the status history section counts cancellations, and only since the upgrade that added it.
- Door operations come from `CheckInEvent`, reached through the event's registrations. A walk-in whose only check-in was undone is deleted with its registration, so its two history rows are not counted. At most one week of active minutes (`MINUTE_ROW_CAP`, 10,080) is read per event or list.
- "Comparable" means the same event group, else a shared tag, else all events, taking the first pool with at least three. Group activities are left out unless this event is one. Every comparison query is scoped by the organisation id.

### Live now route

`GET /api/events/:eventId/analytics/live` answers the **Live now** card. The card polls it every 15 seconds while the tab is visible and the browser is online. It pauses while the tab is hidden, waits a minute after a `429`, and stops after the end or on a `404`.

- Session only. The organisation comes from the event row, and access is `eventCapabilities(...).canViewAnalytics`, derived on the server.
- The `analyticsLive` limit (60 a minute per user) is checked **before** the event lookup, so a refused poll costs no query.
- Signed-out callers, malformed or unknown ids, other organisations' events and viewers without the capability all get the same empty `404`.
- The body is an explicit object: `{ asOf, going, checkedIn, day, arrivalsLast15Minutes, arrivalsLastHour, lists: [{ id, collected, eligible }] }` (at most 12 open lists). The browser checks it strictly and refuses extra keys.
- `Cache-Control: private, no-store`, `Referrer-Policy: no-referrer`.

This is a web route, not part of the machine or mobile APIs.

### Registration status history

Cancelling or removing a registration deletes it, and the automatic waitlist promotion is a plain update, so before this history Yuyu kept no record of either. Migration `20270113000000_rsvp_status_changes` adds the `RsvpStatusChange` table and a trigger. The trigger writes one row for every creation, real status change and deletion of an `RSVP`, whatever code path made it, including raw SQL.

```mermaid
flowchart LR
  A["Core sets a reason (set_config, transaction-local)"] --> B["INSERT / UPDATE OF status / DELETE on RSVP"]
  B --> C["rsvp_status_history trigger"]
  C -->|"status unchanged or event already deleted"| D["nothing recorded"]
  C -->|"otherwise, inside an exception block"| E["RsvpStatusChange row"]
  C -->|"insert fails"| F["WARNING with SQLSTATE, write goes ahead"]
```

- **What a row holds**: exactly one of `eventId` or `eventInstanceId`, the opaque `rsvpId`, `fromStatus` (null on creation), `toStatus` (null on deletion), a text `reason`, the `isCrew` and `isWalkIn` flags, and a microsecond `occurredAt`. No name, email, token or answer.
- **Reasons.** A core names why with `setRsvpChangeReason(tx, reason)` (`lib/rsvpStatusHistory.ts`), which runs `set_config('yuyu.rsvp_change_reason', reason, true)`. The setting is local to the transaction, so it never leaks to another request on a pooled connection. `withRsvpChangeReason` sets a reason for one step and restores the caller's (the automatic promotion inside a cancellation). The reasons are `register`, `guest-cancel`, `attendance-decline`, `pass-cancel`, `organiser-remove`, `restore`, `approve`, `decline`, `promote`, `reaccept`, `auto-promote`, `team`, `walk-in`, `walk-in-undo` and `crew`. Anything else, or no reason, is stored as `unknown`, so a missing reason never fails a write. They are text with a CHECK, not an enum, so a new reason needs no enum migration.
- **Never blocking a write.** An update that leaves the status alone records nothing. A delete whose event or occurrence no longer exists is a cascade and records nothing. Everything else runs inside `BEGIN … EXCEPTION WHEN OTHERS`, which logs `rsvp_status_history: change not recorded (SQLSTATE …)` and lets the registration write go ahead.
- **No foreign keys, on purpose.** A foreign key check would take `FOR KEY SHARE` on the `Event` row. A decline does not lock the event first, so it could then queue behind, or deadlock with, a booking or promotion holding `Event FOR UPDATE`.
- **Retention.** The cleanup triggers `rsvp_status_history_cleanup_event` and `rsvp_status_history_cleanup_instance` delete an event's or occurrence's history when it is deleted. The history holds no personal data, so the personal data export and the event group personal-data removal leave it alone.
- **Reading.** `loadStatusHistory` aggregates one event's rows in SQL. It works out per-day counts in the event's time zone, cancellations by reason and timing bucket, and waitlist and approval times using `lead()` over each registration's changes. It joins today's registrations to count no-shows and registrations made before recording began. History starts at the upgrade, with no backfill, and the section says from when.

The `AuditEvent` rows are unchanged: `RSVP_CANCELLED` still has no event id. The history is a read model, not an audit trail. Operators with a separate runtime database role need a grant; see [Operations](/deploy/operations).

### Feedback tab: Responses

The Feedback tab's **Responses** card (owners and admins, `canViewFeedbackResponses`) shows the response rate against confirmed guests checked in, responses per day in the event's time zone, and counts per option for choice questions that are not ratings (`lib/eventDashboard/feedback.ts`). Typed-in answers are counted as "Other". The checked-in count is a separate query, never joined to responses. There is no 0–10 question type, so there is no Net Promoter Score. See [Feedback, certificates and reports](/features/feedback-certificates-reports).

### Series: How each date went

A recurring series' dashboard page (`/dashboard/:orgSlug/series/:seriesId`) shows how each date went, to viewers with `canManageRegistrations` on the series (`loadSeriesOccurrenceStats`, `loadSeriesLeadTimes`). It covers the 12 latest finished dates and the next 3: going, waitlist, checked in, turnout, and the median of how far ahead people signed up (crew and children left out).

The post-event PDF report is unchanged and is described in [Feedback, certificates and reports](/features/feedback-certificates-reports).

## Event group analytics

An event group's dashboard page (`/dashboard/:orgSlug/groups/:groupId`, owners and admins only, like the rest of the page) has three analytics sections: **How the group is going**, **Page visits**, and the group form's **Registration form** and **Where people stop**. See also [Event groups](/features/event-groups).

**How the group is going** (`loadGroupAnalytics`) finds the group inside the organisation, then aggregates in PostgreSQL. Another organisation's group id gives nothing, and the page is a `404`.

| Part | Counts |
| --- | --- |
| Key numbers | Bookings (and average people per booking), passes, places taken (and average events per pass), walk-ins (and their share of places) |
| **From pass to activity** | Every pass, then passes checked in at a main entry, then those also checked in at an activity. Passes holding no place right now are counted beside it |
| **Walk-ins and pre-booked** | Places added at the door by a pass scan (`RSVP.isWalkIn`) against places registered online, and how many pre-booked places were checked in |
| **Bookings over time** | Bookings and passes per day in the group's time zone (grouped into runs of days past 28 columns) |
| **People per booking** | Bookings holding 1, 2, 3, 4, 5 or more passes |
| **Children and minors** | Passes marked `isChild` and `isMinor`, and children's ages in buckets 0–4, 5–9, 10–14, 15–17, 18 or over, and not given |
| **Each event** | Places against capacity, waitlist, pre-booked, walk-ins, check-ins, and for an activity its uptake among passes holding a main-entry place. Each title links to the event's Analytics tab |
| **Check-ins per day** | At main entries and activities, per day in the group's time zone (`RsvpDayCheckIn` for per-day events, `RSVP.checkedInAt` otherwise) |

Rules for this section:

- **Counts only.** The loader never selects names, contact emails, scan codes, view or manage tokens, guardian details or answers.
- **Small groups are hidden.** In people per booking, children, minors and age buckets, a count of 1–4 shows as "fewer than 5".
- **What is left out.** Crew are left out everywhere. Draft and cancelled events are listed as "not in totals" and left out of every total.
- **Current numbers.** The numbers are current registrations, so cancellations are not counted.
- **After personal details are removed**, bookings, passes, places and check-ins are still counted, but minor flags and ages may not be.
- **Bounded queries.** Each query covers at most 200 member events and 731 days.

**Page visits** for the group page appear in the same card as on events, with **Bookings** per source instead of sign-ups; see [Event group pages](#event-group-pages).

**Registration form** and **Where people stop** for the group page's form follow **How the group is going**, in the same cards as on events; see [Event group forms](#event-group-forms).

## Organisation analytics

**Analytics** in the dashboard sidebar opens `/dashboard/:orgSlug/analytics`, for holders of `analytics.view` (owners, admins and custom roles with it). The sidebar link is shown only to them. The segment layout awaits `guardOrgPermission(analytics.view)` outside the loading screen, so a member without it gets a real redirect rather than a streamed 200, and the page calls `requireOrgPermission(analytics.view)` itself. Drafts and cancelled events are always left out.

### State in the URL

Every choice is a query parameter. `orgAnalyticsHref` builds the links in a fixed order and leaves defaults out. Links, tabs, chips and the CSV share this one state, and **Copy link** shares exactly what an admin sees. Old `?range=` links keep working. Unknown or invalid values fall back to the defaults; a bad custom range falls back to the last 12 months with a notice.

| Parameter | Values |
| --- | --- |
| `view` | `overview` (default), `audience`, `timing`, `events`, `traffic` (the **Page visits** tab) |
| `range` | `30d`, `90d`, `12m` (default), `year`, `lastyear`, `all`; or `from` and `to` as `YYYY-MM-DD` (inclusive days, up to five years, not before 2000, up to a year ahead for "events held in") |
| `tz` | An IANA zone. Default: the organisation's most common event zone (`loadOrgDefaultTimeZone`), written to links only when different. It must be known to both Intl and PostgreSQL and reaches SQL only as a bound parameter |
| `basis` | `held` (default) or `activity`; see below |
| `compare` | `off` (default), `previous` or `year` |
| Event filters | `tag` (up to 3, any of), `format` (`online`, `inperson`), `privacy` (`public`, `link`, `approval`, `invite`), `kind` (`single`, `series`, `grouped`), `group` (resolved inside the organisation; another organisation's id is ignored), `reg` (`team`, `individual`), `size` (`s` 1–50, `m` 51–200, `l` 201–1,000, `xl` more than 1,000 people going) or exact `minPeople` and `maxPeople` |
| People filters | `people` (`accounts`, `guests`, `passes`, `children`, `walkins`), `crew` (`exclude` default, `include`), `cohort` (`new`, `returning`: by an earlier confirmed non-crew place in this organisation only) |
| `sort` | `date`, `going`, `turnout`, `fill`, `feedback` (the Events table) |

**Views** offers built-in presets, such as "Online events this year", "Returning people, last 12 months" and "This year compared with last year". Saved personal views are not stored yet. The filter bar is a GET form of native controls, so it works without JavaScript.

Some filters leave series dates out, because series dates lack those attributes: tag, format, group, team, "one-off" and "in a group". The page says so. With a people filter, anonymous feedback is not counted.

### Two readings of a period

| Metric | `held`: events held in the period | `activity`: activity in the period |
| --- | --- | --- |
| Events | Events and series dates that started in it | Events with a registration or check-in in it |
| Registrations, going | All registrations of those events, whenever made | Registrations made in it, at any event, coming ones included |
| Checked in | Confirmed and checked in at those events | Check-ins in it (the earliest day for per-day check-in) |
| Turnout, no-shows, fill | At finished events; fill per event | Not shown: a mixed cohort would mislead |
| Feedback | Responses to those events, and the rate against checked in | Responses submitted in it, no rate |

**Crew are left out of every number by default**, because they are the organisation's own team; `crew=include` adds them. Repeat attendance always leaves crew out. Before this change "Going" included crew while fill did not, so existing totals drop by the number of crew tickets.

**Compare** loads the same rows again for the earlier window, with the same filters:

- Counts show a relative change, and rates show percentage points.
- A change is hidden when the earlier base is under 5.
- A caption warns when the period has unfinished events.

### Tabs

Each tab runs only its own queries:

- **Overview**: key numbers (with comparison), guests over time in day, week, month or year buckets in the chosen zone, top events.
- The Overview tab also has a **Followers** card (`FollowersCard`, `loadFollowerGrowth`): following now, new in the last 30 days and new followers per month for 12 months, counted by the month people started following. Counts only ([Follow an organisation](/features/followers)).
- **Audience**: registrations by status, who took a place (accounts, guests, group passes, children, walk-ins, and speaker tickets when there are some), new and returning, people who come back, waitlists, approval decisions, attendance confirmation answers.
- **Timing**: registrations over time, the weekday × hour heatmap, lead time with the median, performance by start weekday.
- **Events**: the sortable table of up to 100 events (each linking to its Analytics tab), and comparisons per tag, format and privacy.
- **Page visits** (`TrafficCards`): the counted events' visits on the period's UTC days, plus the group pages of the groups whose events are in the period (a group booking counts once). It shows views, visitors, the share who signed up during a visit, the phone share, a chart by day, week, month or year, and where visits came from. Page visits stay in UTC days because that is how they are stored.

### Small groups and limits

- **Small groups are hidden.** People splits hide counts of 1 to 4 ("fewer than 5"), plus one more part when a total would give a hidden one away (`suppressSplit`). With the children filter, heatmap cells and lead-time buckets under 5 are hidden too, and the whole page when fewer than 5 match. Per-event rows and registrations per time bucket are not hidden, because owners already see each guest list.
- **Row caps.** At most 2,000 events and 2,000 series dates are read per period, newest first. New vs returning stops at 50,000 distinct people.
- **Snapshot and timeout.** Every read of a page load shares one REPEATABLE READ snapshot with an 8-second `statement_timeout` (`withAnalyticsSnapshot`). A timeout shows "Too much to count for this period" and asks for a shorter period.
- **No rollup table.** Live SQL fits self-hosted scale and honours any people filter. Yuyu's `docs/PERFORMANCE.md` has the measurements: tens to a few hundred milliseconds per tab on an 18,728-registration seed.
- **Rate limit.** Page loads have a soft limit of 120 a minute per user (`orgAnalyticsView`). Past it the page shows a notice instead of running its queries.
- **Registration keys** (`attendeeKey`) are used inside SQL for grouping and never selected into the application.
- **Indexes.** Migration `20270113000300_org_analytics_indexes` adds `Event(organisationId, startDateTime)`, `RSVP(eventInstanceId, createdAt)` and `EventFeedbackResponse(formId, submittedAt)`. Migration `20270113000400_org_analytics_people_index` adds `RSVP(attendeeKey, eventId)` for new vs returning. On large instances build them `CONCURRENTLY` first; see [Operations](/deploy/operations).

Waitlist-to-place conversion and cancellations are not shown at organisation level, because the organisation rows do not record them. A registration form rollup (`loadOrgFormFunnel` in `lib/formAnalytics/read.ts`) exists but is not rendered on this page.

### Download CSV

`GET /api/exports/orgs/:orgSlug/analytics` takes the page's parameters: period, `tz`, `basis`, and the event and people filters (`view` is ignored). It returns one row per counted event and series date, newest first.

- **Original columns first**, in their original order: `Start (UTC)`, `Event`, `Kind`, `Registrations`, `Going`, `Waitlist`, `Checked in`, `Turnout %`, `Capacity`, `Full %`, `Feedback responses`.
- **Appended columns**: `Start (local, event zone)`, `Type`, `Tags`, `Format`, `Privacy`, `Pending approval`, `Declined`, `Crew` and `Sign-ups in range`.
- **Counts and titles only.** A title or tag that looks like a formula is neutralised.

How the route answers:

- Owner or admin membership. Parameters are parsed **strictly**: a malformed value gets the same empty `404` as a missing session, a plain member, another organisation or an unknown slug.
- `orgAnalyticsExport` rate limit: 20 an hour per user, `429` with `Retry-After`. A read that times out answers `503`.
- Audited as `ORG_ANALYTICS_EXPORTED` with the range, from, to, basis, zone, the **names** of active filters and the row count, never filter values such as tag text.
- `private, no-store`.

Organisation analytics are on the web dashboard and this CSV only, not in the machine or mobile APIs.

## Page visits

Visits are counted first-party, without cookies, as daily totals, on these pages: a live event's public page, programme, speaker pages and session pages, and a published event group's page. Counting is on unless the super-admin turns it off. Third-party analytics scripts stay out because they would need a looser Content-Security-Policy and would see ticket and invitation URLs (Yuyu's `docs/DECISIONS.md`, 2026-12-24).

```mermaid
sequenceDiagram
  participant B as Browser (event or group page)
  participant V as POST /api/visits
  participant R as Redis counters
  participant S as runOutboxScheduler
  participant DB as PostgreSQL
  B->>V: event or group id, referring host, utm values
  V->>V: same-origin, size, pageView limit, strict body
  V->>V: skip DNT or GPC, crawlers, switch off, target not live
  V->>R: view, phone, entry source, visitor hash into HyperLogLog
  V-->>B: empty 204
  S->>R: take each event-day and group-day once
  S->>DB: add to the daily stat and traffic source tables
```

### The beacon

`PageVisitBeacon` is rendered on these pages of an event:

- the event page, `/:orgSlug/:eventSlug`
- its `/schedule` page
- its speaker pages (`/speakers/:speakerSlug`) and session pages (`/sessions/:sessionSlug`)

It is rendered only when the event is `PUBLISHED` with a released website and the viewer is not previewing. A viewer who can edit the event (`EDIT_DETAILS` or `PUBLISH_AND_SCHEDULE`) is a preview, so organisers checking their own page are not counted. It is never rendered on ticket, pass, invitation, certificate, crew, team, submission, feedback, check-in, results or project pages.

On mount it sends nothing when the browser has Global Privacy Control or Do Not Track on. Otherwise it posts with `credentials: "omit"` and `keepalive`:

| Field | Meaning |
| --- | --- |
| `e` or `g` | The event id or the event group id. The body names exactly one; a strict union refuses both or neither |
| `i` | `true` for a move within the visit: a view, not an entry |
| `h` | The referring **host name** from `document.referrer`, never the full address |
| `s`, `m`, `c` | The page link's `utm_source`, `utm_medium` and `utm_campaign` |

The first view of an event in a browser tab, on any of its counted pages, is its **entry**. The beacon remembers how that visit began in `sessionStorage` (key `yy-visit-source:<orgSlug>/<eventSlug>`, gone when the tab closes). Later views in the tab, including moves between the event page, programme, speaker and session pages, are sent with `i: true`. A referrer on the site's own host counts as a move, not a source.

### Receiving a view

`POST /api/visits` always answers an empty `204` with `Cache-Control: no-store`, whether or not the view was counted, and reads or sets no cookie. Before counting it applies these checks:

- **Same-origin browser fetch only**: `isSameOriginMutation`, plus `Sec-Fetch-Site: same-origin` and an `Origin` equal to the `NEXT_PUBLIC_BASE_URL` origin. The route is recorded as `"same-origin"` in the route inventory in `tests/unit/same-origin-guard.test.ts`.
- **Size**: a body over 2 KiB is refused.
- **Rate limit**: the `pageView` bucket, 120 a minute per client address.
- **Strict schema** for the body.

`recordPageView` then skips the view in any of these cases:

- the request carries `Sec-GPC: 1` or `DNT: 1`
- the user agent looks like a crawler, link preview or script
- counting is off
- the target is not live: an event must be published with a released website, and a group must be published

Every function on the request side is best effort: a Redis or database failure only means a view is not counted.

What is stored:

- **Sources** are normalised on the server whatever the browser sent: lowercased, accents removed, anything outside `[a-z0-9._-]` turned into a hyphen, at most 64 characters. A visit's source is its `utm_source` (with medium and campaign) when it has one, otherwise the referring host (without `www.`, with redirect hosts such as `t.co` mapped to their site), otherwise direct.
- **Distinct visitors**: a HyperLogLog per target and UTC day over a hash of the daily salt, client address, user agent and the target. A group hash adds `g:` and the group id, so one person on a group and on one of its events counts once on each. The salt is random per UTC day, kept only in the counter store for two days, and never written to PostgreSQL.
- **Phones**: views whose user agent looks like a phone.

### Short-link visits and sign-up credit

- **Short links.** When the public short-link redirect resolves a code, it counts a short-link visit after the redirect is sent (`after()` in `lib/shortLinkResolve.ts`). It calls `recordShortLinkVisit` for an event and `recordGroupShortLinkVisit` for a published group.
- **Event registrations.** The registration form sends the tab's remembered source as `visit` with `POST /api/rsvp`. The route calls `recordRegistrationSource` after the response, which normalises the source again, but only when that request created a new registration for a one-off event. A malformed `visit` or a repeated address credits nothing and never changes the answer. See [Registration and RSVP](/features/registration-and-rsvp).
- **Group bookings.** See [Event group pages](#event-group-pages).
- **Broadcasts.** A sent broadcast's links to the event page and programme carry `utm_source=yuyu&utm_medium=email&utm_campaign=b-<broadcast id>`. Their visits and sign-ups count under source `yuyu` and show in that email's reach. No capability link is ever tagged. See [Email and broadcasts](/features/email-and-broadcasts).

### Event group pages

A grouped event registers only through its group page, so that page is where posters and posts send people (migration `20270111000000_event_group_page_analytics`).

- **The beacon.** `GroupPageVisitBeacon` sends `g` instead of `e`. It is never rendered for the organisation's owners and admins (the people who can manage the group), on the published page or the preview (`loadGroupPageForViewer`). The server counts a group only while it is published, whatever the browser sends.
- **Entries.** The tab remembers the group visit under its own key (`<org>/g/<group>`, which can't equal an event's `<org>/<event>`). A visit that reached the group page from another page of the site counts as a view, and its booking as direct.
- **Booking credit.** The registration form sends the remembered source with the booking as `visit`, and `bookGroupPassesAction` takes it off before the strict booking schema. It is credited with `after()` (`recordGroupRegistrationSource`) only when a booking was created. It is never credited for "you already have a booking", a refused booking, a malformed source or Do Not Track.
- **One booking counts as one sign-up**, however many people (a parent and children) or events it holds. The group's events get no visit or sign-up counts from the group page.
- **Where it shows.** The card on the group's dashboard page says **Bookings**. Organisation analytics adds a group's page when any of its events is in the period.

### Counters and the flush

Counts go to Redis first, so every replica adds to the same counters and a busy page never contends on a database row. Without `REDIS_URL` an in-process store is used (development and tests). The keys:

| Key | Holds | Expires |
| --- | --- | --- |
| `yuyu:pa:salt:<day>` | The day's random salt | 2 days |
| `yuyu:pa:c:<day>:<eventId>` | Views, phone views, short-link visits | 3 days |
| `yuyu:pa:sv:<day>:<eventId>`, `yuyu:pa:sr:<day>:<eventId>` | Entry views and registrations per source | 3 days |
| `yuyu:pa:u:<day>:<eventId>` | The visitor HyperLogLog | 3 days |
| `yuyu:pa:dirty` | Event-days with something to flush | — |
| `yuyu:pa:g:c:…`, `yuyu:pa:g:sv:…`, `yuyu:pa:g:sr:…`, `yuyu:pa:g:u:…` | The same per group and day | 3 days |
| `yuyu:pa:g:dirty` | Group-days with something to flush (a release that only knows events never takes one) | — |

Every scheduler pass (`runOutboxScheduler`, after retention) calls `flushPageAnalytics`; see [Background jobs](/architecture/background-jobs).

- **Exactly once.** Taking an event-day or group-day pops it from its queue and deletes its counters, so any number of replicas can flush at once and each count is added exactly once.
- **The writes.** The flush upserts the daily stat table (adding views, taking the larger visitor count) and the traffic source table. Both writes run only `WHERE EXISTS` the event or group, so a deleted target's counts are dropped.
- **Failures.** A failed write restores that day for the next pass.
- **Source cap.** Past 50 sources for one target and day, new sources are added to `other`.
- **Expiry.** If the scheduler stops for more than 3 days, the counts of that time expire uncounted.

### Data model

| Model / field | Meaning |
| --- | --- |
| `EventPageDailyStat`, `EventGroupPageDailyStat` | One row per event (or group) and UTC day: `views`, `visitors`, `mobileViews`, `shortLinkVisits`. Cascades from `Event` (or `EventGroup`), CHECK `…_counts_non_negative` |
| `EventTrafficSource`, `EventGroupTrafficSource` | One row per target, day, `source`, `medium` and `campaign`: entry `views` and `registrations` (bookings for groups). CHECK `…_value_shape` keeps each value to `[a-z0-9._-]{0,64}`; an empty `source` means direct |
| `InstanceSetting.pageAnalyticsEnabled` | The switch for page visits and registration form counting, default `true` |

### Where visits show

The **Page visits** card (`PageVisitsCard`) appears on the event Analytics tab and the group dashboard page once anything has been counted, to the same people as the other numbers. It shows page views, visitors, the share of entries that signed up (or booked), short-link visits, a 30-day chart, and the top 8 sources with their sign-ups. The organisation workspace shows visits in its own **Page visits** tab (`TrafficCards`, described above), counted over the period's UTC days. When counting is off, both say the numbers are from before.

## Registration form

How the registration form on a live event's public page is used is counted next to page visits (migration `20270113000200_form_analytics`). It follows the same switch, the same Do Not Track and Global Privacy Control rule and the same organiser rule. The form tracks only when the page renders the visit beacon, so never for organisers who can edit the event, on a team join link or on a series date. Per-person session replay and saved partial answers were rejected: they would store personal data nobody chose to send. An event group page's form is counted the same way, on the group: see [Event group forms](#event-group-forms).

### What the browser sends

`useFormFunnel` (with the state machine in `formFunnel.ts`) sends `POST /api/form-events` for the steps only the browser sees:

| `k` | Step |
| --- | --- |
| `open` | The dialog's form was shown |
| `start` | First answer typed or choice made (focusing a field is not starting) |
| `blocked` | Register was pressed and the form's own checks flagged questions, listed in `v` (at most 20). `n` marks the tab's first such report |
| `abandon` | The tab had started and then the dialog closed or the page was hidden or unloaded. `l` is the last and `x` the furthest question touched; with `p` it replaces the tab's earlier report |
| `resume` | The tab registered after all, withdrawing its earlier report `p` |

Each step is sent at most once per browser tab, event and UTC day (`sessionStorage` key `yy-form:<eventId>:<day>`). The tracker reads only each question's `data-question-key` attribute, never a value, a key press or a timing. It sends only question references:

- `q:<key>` for the organiser's questions
- a fixed built-in code for the form's own parts: `b:name`, `b:email`, `b:team`, `b:teamName`, `b:seeker`, `b:children`, `b:consent`

`POST /api/form-events` follows the page visit rules:

- the same empty `204` for every request, with `no-store`
- a same-origin browser fetch only
- a 1 KiB body cap and a strict body
- the `formEvent` rate limit, 60 a minute per address
- only live events are counted, and only question keys that are on the event's current form

`POST /api/rsvp` counts the steps the server sees, for requests marked `funnel: true` by that form:

- **sent**
- then **registered** (and whether from a phone), **already registered**, or refused because registration was closed, an answer had a problem, there were too many attempts, or something else

The counting (`recordFormOutcome`) runs in `after()`, so the answer never changes. A rate-limited request is counted only for an event already in the in-process cache, so a flood of refused requests never reaches the database.

### Storage and reading

- **`EventFormDailyStat`**, per event and UTC day: `opened`, `started`, `blocked`, `submitted`, `registered`, `mobileRegistered`, `existing`, `refusedClosed`, `refusedInvalid`, `refusedLimited`, `refusedOther`, `abandoned`.
- **`EventFormFieldDailyStat`**, per event, day and `fieldKey`: `lastTouched`, `furthest`, `blocked`. CHECK `EventFormFieldDailyStat_key_shape` allows a question key or `@` and a built-in code. At most 250 keys are kept per event and day; the rest go to `@other`.
- **Redis.** The keys `yuyu:fa:c:<day>:<eventId>` and `yuyu:fa:f:<day>:<eventId>` hold signed counters (a withdrawal subtracts), queued in `yuyu:fa:dirty`. They expire after 3 days and use no salt or hash.
- **Flush.** `flushFormAnalytics` runs right after the page visit flush and never takes a count below zero.
- **Registration form card.** It shows page views, opened, started, sent and registered, with each step against the one before. It adds completed after starting, left without registering, needed a fix, refused by reason, already registered, the share registered on a phone, and the last 30 days.
- **Where people stop card.** Per question in form order: how many left there, the furthest reached and how many needed a fix. Questions with fewer than 3 of each are added up under "Other questions", and removed questions share one row.
- **Per tab, not per person.** The numbers count browser tabs.

### Event group forms

The events in an event group register only through the group page's form, so their own form cards would stay empty. The group's form is counted with the same rules into the group's own tables rather than spread over its events, because one booking can cover several events (migration `20270116000000_group_form_analytics`). The same super-admin switch covers it.

- **The tracker.** `GroupRegistrationForm` runs `useFormFunnel` with a group target and sends the same steps to `POST /api/form-events` with the group id `g` instead of `e`. Both body shapes are strict, so a body with both `e` and `g` matches neither and is not counted. The group page passes the group id only when it renders the visit beacon, so never for the organisation's owners and admins or on a preview. The tab's state has its own `sessionStorage` key, `yy-form:g:<groupId>:<day>`.
- **What is sent.** Keys of the group's current questions (`EventGroupField.key`, as `q:<key>`) and fixed built-in codes for the group form's own parts: `b:name`, `b:email`, `b:events` (event choice), `b:minor` (minor or adult), `b:guardian` (guardian name and phone), `b:phone` (the parent's phone), `b:consent` (guardian consent) and `b:children`. Every built-in inside a child's part (the child's name, age and events) is the one shared `b:children`, never one per child, so the number of children never becomes a question row. A group question asked of a child keeps its own key. Each child's part is marked `data-funnel-child`, and the tracker keeps a child's wrapper key with a `child:` prefix that no question key can contain, so it is never read as the contact's.
- **Who is counted.** Only a published group (looked up and cached for a minute, as events are), with the same Do Not Track, Global Privacy Control, crawler and switch rules. Owners and admins are never counted: the tracker is not rendered for them, and the booking action counts no outcome for them.
- **Outcomes.** The form adds `funnel: true` to its booking. `bookGroupPassesAction` takes `funnel` (and `visit`) off the request before anything else reads it, the rate limits and the strict booking schema included, so a malformed value never changes or blocks a booking. `recordGroupFormOutcome` then counts in `after()` one **sent** plus the outcome from `groupFormOutcome`: a created booking is **registered** (and whether from a phone), "you already have a booking" is **already registered** (`existing`), counted apart so a repeat never inflates the completion rate, and a refusal is closed, invalid, rate limited or other. **One booking request counts once**, however many people or events it holds. A rate-limited request is counted only for a group already in the in-process cache, and the owner and admin check runs only then, so a refused flood never reaches the database.
- **Storage.** `EventGroupFormDailyStat` and `EventGroupFormFieldDailyStat` mirror the event tables, keyed by `groupId` and cascading from `EventGroup`, with the same CHECKs (`EventGroupFormDailyStat_counts_non_negative`, `EventGroupFormFieldDailyStat_counts_non_negative`, `EventGroupFormFieldDailyStat_key_shape`) and the same 250-key cap. The counters have their own Redis keys, `yuyu:fga:c:<day>:<groupId>` and `yuyu:fga:f:<day>:<groupId>`, queued in `yuyu:fga:dirty`, apart from the event form's `yuyu:fa:`. `flushGroupFormAnalytics` moves them right after the event form flush.
- **Reading.** `loadGroupFormFunnel` sums the group's rows (all time, with the chart over the last 30 days) and takes page views from the group page's own visit counts (`EventGroupPageDailyStat`). `loadGroupFieldDropOff` lists the built-ins first, then the group's questions in their order. On the group card, completion is "Booked out of started", the phone share is "Of new bookings", and the caption says each booking counts once. **Where people stop** adds that each child's name, age and events count together under **Children**.

## Super-admin Adoption page

`/super-admin/adoption` (**Adoption** in the super-admin top bar) is read-only and calls `requireSuperAdminMfa()` itself. `lib/featureAdoption.ts` counts from existing tables when the page opens; nothing is tracked for it.

- **Headline numbers**: organisations with events, and those with an event or series date in the last 30 days; events in the last 90 days; active organisers (distinct people with audited organisation actions in the last 7 and 28 days); and Yuyu app users in the last 30 days.
- **Page visit counting**: whether it is on now, read straight from `InstanceSetting`, with a link to the switch in Settings.
- **Features**: for 40 event features and 23 organisation-wide ones (`lib/featureAdoption.ts`; the 2027 roadmap added most of them, from **Listed for search engines** to **AI assistants (MCP)**), the organisations that have used each, their share, and use in the last 90 days. The event features include **Page visits counted**: an event with at least one `EventPageDailyStat` row.

Drafts and cancelled events are left out. See [Super admin](/features/super-admin).

## Turning counting off

**Super admin → Settings → Count page visits and registration form use** turns both page visit and registration form counting off and on (`setPageAnalyticsEnabled`). The action calls `requireSuperAdminMfa`, uses the `action` rate limit, and is audited as `PAGE_ANALYTICS_SETTING_UPDATED` with the boolean.

- It takes effect at once on the server that saved it and within 30 seconds on the others.
- Counts already made stay until their events or groups are deleted.
- The built-in privacy policy's **Page visit counts** section describes event and group page visits and registration form counting on both kinds of page, including how many times the form was sent by someone already registered (dated 25 December 2026). A saved custom policy is not changed (see [Branding and legal pages](/features/instance-branding-and-legal)).
- The status history and broadcast counts do not depend on this switch, because they record nothing about visitors.

## Invariants

- **Counts only.** No analytics loader returns guests' names, emails, ticket tokens or typed answers. Team members' names appear only in **Who checked people in**, for owners and admins.
- **Each surface keeps its own permission.** Event numbers follow `canViewAnalytics`, series numbers `canManageRegistrations`, and group and organisation analytics owner or admin. Comparisons with other events and staff names are owner or admin only. Keep every organisation query scoped by `organisationId`, and let filters only narrow.
- **The counting endpoints never say why.** `POST /api/visits` and `POST /api/form-events` give every request the same empty `204` and count only live events and published groups. The live route gives every refusal the same empty `404`.
- **Nothing about a visitor is stored.** No cookie, no IP address or user agent in PostgreSQL, no full referring URL, no form answer, and the daily salt never leaves the counter store.
- **Beacons and the form tracker stay off pages with bearer tokens in their URL**, send no path, and campaign tags never go on capability links.
- **The status history trigger never fails or blocks a registration write**, and its table has no foreign keys.
- **The numbers are a guide, not a billing figure.** Anyone can inflate counts with forged requests up to the rate limits.

## Making changes

**Add an event analytics card**:

1. Add a `cache()`d loader that takes an event the caller has already resolved, counts in SQL and returns counts.
2. Render it from `AnalyticsPanel.tsx` only when it has data.
3. Decide whether it needs `permissions.isAdmin` (anything about other events or named staff).
4. Cover it in a `tests/integration/event-analytics*.db.test.ts` suite, including another event's rows being left out.

**Record a new status change reason**:

1. Add it to `RSVP_CHANGE_REASONS` in `lib/rsvpStatusHistory.ts`.
2. In a new migration, add it to the table's CHECK and to the trigger's accepted list.
3. Call `setRsvpChangeReason` in the core's transaction.

`tests/unit/rsvp-status-history.test.ts` checks that the three lists match.

**Add an organisation filter or column**:

1. Extend `OrgAnalyticsFilters` and both parsers in `lib/orgAnalytics/filters.ts` (the strict one feeds the CSV).
2. Keep the SQL scoped from the organisation's events.
3. Add the filter's name to `activeFilterNames`. The audit records it by name, never by value.
4. Append any new CSV column after the existing ones in `lib/orgAnalytics/csv.ts`.
5. Cover it in `org-analytics-filters` and `org-analytics.db.test.ts`.

**Change what a page view or form step carries**:

1. Change the strict schema (`pageViewBodySchema` in `lib/pageAnalytics/normalize.ts` or `formEventBodySchema` in `lib/formAnalytics/normalize.ts`) and the browser code together.
2. Keep the body small, and never add a path, full URL, value or identifier.
3. Give a new stored value a database CHECK and a line in the built-in privacy policy (`lib/privacyPolicy.ts`, pinned by `tests/unit/privacy-policy.test.ts`).

**Add an adoption feature**: add a `{ key, label, group, where }` entry to `lib/featureAdoption.ts` (keys must be unique) and a case to `tests/integration/feature-adoption.db.test.ts`.

## Testing

| Test | Covers |
| --- | --- |
| `tests/unit/event-dashboard-overview-metrics.test.ts`, `event-analytics-depth.test.ts` | Funnel, capacity, timeline; arrival windows shared with the PDF report, sources, choice counts with "Other", series turnout |
| `tests/unit/event-analytics-timing.test.ts`, `event-analytics-benchmarks.test.ts` | Heatmap, lead-time buckets, the fill estimate cut-offs, day and quarter-hour counts equal to the raw-date results across daylight saving; medians, the three-event usual, ahead/behind wording, feedback helpers |
| `tests/unit/event-analytics-door.test.ts`, `event-analytics-live-route.test.ts` | Busiest minute and best five minutes, source fold, operator rows, the live window and strict DTO; the live route's empty `404`s, the `429` before any lookup, and counts for owners, admins and `MANAGE_REGISTRATIONS` |
| `tests/unit/rsvp-status-history.test.ts` | Reason lists match the migration and trigger, the trigger catches every error and has no foreign keys, cancellation folds, chart grouping, wait wording, time zones |
| `tests/integration/event-analytics.db.test.ts`, `event-analytics-timing.db.test.ts`, `event-analytics-benchmarks.db.test.ts`, `event-analytics-door.db.test.ts`, `feedback-insights.db.test.ts` | The loaders against real rows, including other events and organisations left out, names only for admins, and feedback choice counts |
| `tests/integration/rsvp-status-history.db.test.ts` | Every path's reason, a failing insert never blocking a write, a decline completing while another transaction holds `Event FOR UPDATE`, cascades, and `loadStatusHistory` |
| `tests/unit/event-group-analytics.test.ts`, `tests/integration/event-group-analytics.db.test.ts` | Small-count suppression, uptake, the funnel and timeline; organisation scoping, crew and cancelled events left out, no names, emails or secrets |
| `tests/unit/org-analytics.test.ts`, `org-analytics-filters.test.ts`, `org-analytics-groupers.test.ts` | Totals, deltas and suppression; parsing, custom ranges, links, windows and buckets across daylight saving; groupers |
| `tests/integration/org-analytics.db.test.ts` | Every filter, basis, zone and tab, the timeout inside a snapshot, and the CSV (filtered rows, audit with filter names only, the same empty `404` for every refusal, `429`) |
| `tests/unit/page-analytics.test.ts`, `short-link-resolve.test.ts`, `group-booking-visit-credit.test.ts` | Normalisation, the `e`/`g` union, group keys, the 50-source cap, short-link visits for live targets only, booking credit only for a created booking |
| `tests/integration/page-analytics.db.test.ts`, `group-page-analytics.db.test.ts`, `page-analytics-redis.db.test.ts` | Counting and exactly-once flush, every not-counted case returning the same empty `204`, owners and admins never counted on group pages, group bookings credited once, the Redis store |
| `tests/unit/form-analytics.test.ts`, `form-funnel-tracker.test.ts`, `form-analytics-read.test.ts` | The strict body (and the group body with `g`), live-form keys, the group form's built-in codes with children as one `b:children`, the 250-key cap, signed deltas, `POST /api/rsvp` and group booking outcomes; the browser state machine and group storage keys; step percentages and the per-question table |
| `tests/integration/form-analytics.db.test.ts`, `form-analytics-redis.db.test.ts` | Counting through both routes, never below zero, the switch, the read models; the Redis store |
| `tests/integration/group-form-analytics.db.test.ts` | Group form steps counted in the group tables only, unpublished groups and opted-out visitors never, the switch and a deleted group; booking outcomes (new, already registered, refused, rate limited), owners and admins never counted; the group read model |
| `tests/integration/feature-adoption.db.test.ts` | The Adoption page's counts |
| `tests/e2e/event-analytics-insights.spec.ts`, `door-analytics-live.spec.ts`, `rsvp-status-history.spec.ts`, `form-funnel.spec.ts`, `group-form-funnel.spec.ts`, `broadcast-reach.spec.ts`, `org-analytics.spec.ts`, `group-analytics.spec.ts`, `group-page-visits.spec.ts`, `page-visits.spec.ts` | Each surface in a real browser, including what a co-organiser may not see and that form bodies never carry typed text |

```bash
npx vitest run tests/unit/event-analytics-timing.test.ts tests/unit/rsvp-status-history.test.ts tests/unit/org-analytics-filters.test.ts tests/unit/form-analytics.test.ts tests/unit/page-analytics.test.ts
npm run test:integration -- tests/integration/rsvp-status-history.db.test.ts tests/integration/org-analytics.db.test.ts tests/integration/form-analytics.db.test.ts tests/integration/group-page-analytics.db.test.ts tests/integration/group-form-analytics.db.test.ts
npx playwright test tests/e2e/org-analytics.spec.ts tests/e2e/form-funnel.spec.ts tests/e2e/group-form-funnel.spec.ts
```

## Further reading

- [docs/FEATURES.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/FEATURES.md) (Event analytics, Organisation analytics, Page visits, Registration form, Email reach)
- [docs/ARCHITECTURE.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/ARCHITECTURE.md) ("Registration status history") and [docs/EVENT_GROUPS.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/EVENT_GROUPS.md) ("Page visits", "Registration form", "Group analytics")
- [docs/SECURITY.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/SECURITY.md), [docs/DECISIONS.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/DECISIONS.md) (2026-12-24, and 2026-12-25 for event group forms) and [docs/PERFORMANCE.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/PERFORMANCE.md) ("Organisation analytics")
- [Permissions](/architecture/permissions), [Background jobs](/architecture/background-jobs), [Data model](/architecture/data-model)
- [Operations](/deploy/operations) for the migrations, Redis keys and the trigger grant
- [Super admin](/features/super-admin) for the switch and the Adoption page
