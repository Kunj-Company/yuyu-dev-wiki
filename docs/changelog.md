# Changelog

This page summarises the Yuyu changelog for developers: what changed in each release, which migrations and settings came with it, and what to do when you upgrade. It is a digest, not a copy. The full, authoritative text is [`CHANGELOG.md` in the Yuyu repository](https://github.com/twilighty-abhi/yuyu/blob/main/CHANGELOG.md), which follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

Yuyu releases are **named by date**, not by version number, and `package.json` stays at `0.1.0`. The first tagged GitHub release is `v0.5.0` ("Yuyu 0.5", 25 December 2026, Yuyu commit `390ee3c1`). This wiki was verified against Yuyu commit `0906edfe` (2026-12-24). Anything newer in the upstream changelog is not reflected here.

::: tip Reading the entries
Bullets link to the wiki page that explains the area. Migration names are exact; the full list with lock notes is in [Operations](/deploy/operations).
:::

## Yuyu releases

### Unreleased: after the 2027 roadmap release

Changes on `main` after the roadmap 2027 release pull request (Yuyu PR #231).

- **Badge designer for blank paper or pre-printed cards** (Yuyu PR #233). The designer works in two steps, **Card** and **Content**. Badges print on blank paper (with optional background artwork printed behind everything) or onto pre-printed cards (only each guest's details print; a photo of the card is a placement guide that never prints). Also new: a printer alignment offset, text alignment, show/hide for the heading and QR, centre snapping and resize handles in the preview. Backgrounds are organisation uploads under `organisations/<id>/badge-backgrounds/` (`uploadBadgeBackground`, audited `BADGE_BACKGROUND_UPLOADED`). No migration: the new settings live in the existing `EventBadgeDesign.design` JSON and are optional in the save schema. See [Badges & bulk printing](/features/badges#blank-paper-and-pre-printed-cards).

- **Join online event, on the ticket only** (Yuyu PR #263). A confirmed guest's ticket page shows **Join online event** for an online event whose meeting link is an http(s) address, until the event ends. It isn't shown for a cancelled event, or to waitlisted, pending or declined registrations, which now see "Online event" instead of the link. The public event page says "The joining link is on your ticket". The organisation page's event list, `GET /api/search` and the anonymous mobile reads no longer send an online event's stored location: the mobile `EventSummary.location` is `""` there. No migration. See [Tickets & check-in](/features/tickets-and-check-in#online-meeting-links) and [Mobile API](/api/mobile-api).
- **Tickets have a separate check-in code** (Yuyu PR #240). Every registration has a check-in code (`RSVP.scanCode`) beside its ticket link (`RSVP.checkInToken`). Ticket QR codes, the downloaded ticket image, wallet barcodes, printed badges and desk and station results hold the check-in code, which only lets authorised staff check its holder in; the ticket page and ticket actions still use the ticket link alone. Check-in accepts both values, so tickets issued earlier keep working. The web offline roster is version 6, and mobile contract 1.12.0 adds `scanCode` and `scanCodeHash` (1.11.0 is reserved for pulled notifications). Migration `20270212070000_ticket_scan_code`. See [Tickets & check-in](/features/tickets-and-check-in#ticket-token-and-check-in-code), [Wallet passes](/features/wallet-passes) and [Mobile API](/api/mobile-api).
- **What a member set up stops when they lose access** (Yuyu PR #239). When a member is removed, leaves, has their role lowered or deletes their account, the integration connections they made are disconnected, the webhook endpoints they created are paused (**Paused: needs review**), and the co-organiser grants they gave are listed for review with **Keep access** and **Remove access**; the other owners get a `member-access-notice` email. Migration `20270212060000_collaborator_granted_by`. See [Permissions](/architecture/permissions#when-a-member-loses-access), [Integrations](/features/integrations) and [Webhooks](/api/webhooks).
- **Confirming a new account email needs the account that asked** (Yuyu PR #235). The link sent to the new address works only in a signed-in session of the account that requested the change, and the `SUPER_ADMIN_EMAIL` address can't be the target of an email change. See [Account deletion and email change](/features/account-deletion#changing-the-account-email).
- **Longer-window limits on guest sign-ups and door registration** (Yuyu PR #236). A mailbox receives at most 60 guest sign-up emails an hour and 120 a day (`rsvpEmailHourly`, `rsvpEmailDaily`), counted on emails actually queued. A door registration link makes at most 1,200 registrations an hour and 6,000 a day, and one client address at most 600 door attempts an hour and 3,000 a day. See [Registration & RSVP](/features/registration-and-rsvp), [On-the-spot registration](/features/walk-ins) and [Configuration](/reference/configuration#rate-limit-buckets).
- **Submitted answers are bounded** (Yuyu PR #237). One bounded answers schema for every form, email answers of at most 254 characters checked in linear time, at most 300 questions per event form, and limits on what the bounce-report reader looks at. See [Registration & RSVP](/features/registration-and-rsvp) and [Bounces and complaints](/features/email-bounces).
- **Account email and other email alternate, and turns are per owner** (Yuyu PR #238). While both are waiting the outbox sends one of each in turn, and organisations with the same first owner share one turn. The sending rate is unchanged and there is no schema change. See [Email and broadcasts](/features/email-and-broadcasts#claim-order-and-fair-turns-between-owners-and-organisations) and [Background jobs](/architecture/background-jobs).
- **Helm chart 0.3.0** (Yuyu PR #234). The NetworkPolicy is on by default, and the chart does not render until `networkPolicy.ingress.from` and `networkPolicy.egress.backingServices.to` are set or waived. See [Kubernetes with Helm](/deploy/kubernetes#network-policy).

**Upgrade notes**

1. **Migrations.** `20270212060000_collaborator_granted_by` is a catalogue-only column add. `20270212070000_ticket_scan_code` rewrites `RSVP` and rebuilds its indexes under ACCESS EXCLUSIVE: allow about 5 seconds per 100,000 registrations and run it outside doors-open hours ([Operations](/deploy/operations#migrations-in-order), rows 67 and 68).
2. **Helm.** `helm upgrade` to chart 0.3.0 stops with an error until the values file names the NetworkPolicy peers, sets an opt-out or sets `networkPolicy.enabled: false` ([Kubernetes with Helm](/deploy/kubernetes#upgrading-from-chart-0-2-0)).
3. **After deploying.** Ask check-in staff to download their offline guest lists again. With wallet live updates on, each live pass of a confirmed registration is delivered again once with the new barcode, at the worker's usual pace ([Operations](/deploy/operations#during-and-after-the-deploy)).
4. **Mobile apps.** Contract 1.12.0 is additive. Apps that match roster hashes keep working unchanged; an app that matches the raw roster `ticketToken` offline no longer finds QR codes that hold the ticket token until it matches hashes.
5. **Tell organisers** that syncs and webhooks stop when the member who set them up loses access, that a form takes at most 300 questions, and that door links and mailboxes have hourly and daily limits.

### Unreleased: the 2027 roadmap release

The 2027 roadmap, built on Yuyu's integration branch `feat/roadmap-2027` and merged into `main` by the roadmap 2027 release pull request (Yuyu PR #231): all eight phases of `docs/ROADMAP_2027.md` (42 pull requests), Phase 8's agent reference and MCP server, and a fix to the email template check (#230). Upstream, these entries sit in the same *[Unreleased] — after the 2026-10-27 release* section of [`CHANGELOG.md`](https://github.com/twilighty-abhi/yuyu/blob/main/CHANGELOG.md) as the changes above. It brings **39 migrations**, all additive, and four new values on the `EventPermission` enum. Most new features stay off until an owner, an organiser or the super-admin turns them on. On from the deploy: the email changes (categories, unsubscribe headers and links, opt-outs and SMTP bounce classification), structured data on pages that may be indexed, **Add to calendar** and the public calendar feeds, the **Follow** button, `/my-data`, account deletion and email change, and the finer permission checks (which change nothing for owners, admins and members). Read the upgrade notes below and [Operations](/deploy/operations#migrations-in-order) (rows 28 to 66) before deploying.

::: warning Before you deploy the roadmap release
- **Slugs.** New routes take over `/display/…`, `/follow/confirm/…`, `/proposal/…`, `/sponsor/…`, `/speaker/…`, `/my-data` and `/oauth/authorize`. Rename any organisation whose slug is exactly `display`, `follow`, `proposal`, `sponsor`, `speaker`, `my-data` or `oauth` first (queries in `docs/PRODUCTION_RELEASE.md`).
- **Locks.** Run `npm run db:deploy` outside doors-open hours. These hold ACCESS EXCLUSIVE locks on tables that registration and check-in use until they commit: `20270201140000_wallet_passes` (`Event`, with a scan), `20270204150000_standalone_walk_ins` (`RSVP`, no scan), `20270208030000_sponsor_staff_passes` (`RSVP` and `EventSponsor`, with scans and an index build), `20270208040000_api_client_actor` (`CheckInEvent` and `RsvpDayCheckIn`, with an index build and scans), `20270207200100_check_in_recorded_at` (`CheckInEvent`) and `20270210050000_speaker_portal` (`RSVP`, `EventSpeaker`, `EventSessionSpeaker`, `EventResource` and `EventPage`, with scans); several more take brief catalogue-only locks on `Event`. `20270207200110_check_in_recorded_at_index` blocks check-in writes while it builds (pre-build it `CONCURRENTLY` on large instances), and `20270205153140_wallet_pass_updates` adds triggers on eight tables.
- **`MFA_ENCRYPTION_KEY`** now also keys unsubscribe links, stored opt-outs and suppressions, follower email keys and VERP addresses, and encrypts the push, wallet and bounce mailbox secrets. Rotating it voids links already sent and every stored opt-out.
:::

#### Added

- **Organisation permission catalogue** (roadmap 1.1): every organisation-level check names a permission in `lib/permissionCatalogue.ts` (22 by the end of the roadmap), such as `events.manage`, `guests.email`, `members.roles` or `api.manage`, and the built-in roles are sets of them (`hasOrgPermission`). See [Permissions](/architecture/permissions).
- **Custom roles and co-organiser presets** (roadmap 6.3): owner-defined permission sets for members that never reach more than an admin, with change previews, stale-save refusal, archiving, invite links that carry a role, and saved co-organiser grants for the invite form. See [Custom roles](/features/custom-roles).
- **Unsubscribe and email preferences** (roadmap 1.2): a category for every outbox kind (a test fails on an uncategorised kind), `List-Unsubscribe` and one-click `List-Unsubscribe-Post` headers (RFC 8058), `POST /api/email/unsubscribe`, the preferences page `/email/preferences/:token` without sign-in, **Account → Email preferences**, opt-outs stored as HMAC email keys and checked at delivery, an essential notice for broadcasts, and the unsubscribed count shown to organisers. See [Email preferences](/features/email-preferences).
- **Bounce and complaint handling** (roadmap 1.3): hard and soft bounces from SMTP refusals (RFC 3463 codes), suppressions, an optional bounce mailbox with VERP envelope senders read over IMAP, signed provider webhooks for Amazon SES, Postmark, SendGrid, Mailgun and Brevo at `/api/email-events/:provider`, daily rates with one alert a day, `EventBroadcast.bouncedCount`, an **Email bouncing** marker on Guests and the super-admin **Email** page. See [Bounces and complaints](/features/email-bounces).
- **Personal data registry** (roadmap 2.1): `lib/personalData/registry.ts` classifies every table and drives the export, account deletion, anonymising and retention; `tests/unit/personal-data-registry.test.ts` fails on an unclassified table. See [Personal data registry](/features/personal-data).
- **Self-service account deletion, email change and guests' data** (roadmap 2.2): **Delete account** with blockers, a 7-day grace period and a **Keep my account** link; support-started deletion and the super-admin **Deletions** page; account email change confirmed from the new address; and `/my-data` (**Your registrations** in the footer) for guests without an account. See [Account deletion](/features/account-deletion).
- **Retention policies** (roadmap 2.3, off by default): organisation periods for guests' details, answers and feedback free text, a shorter period per event, an instance maximum, audit log retention, a 14-day delivered notice to owners and a daily batched job. See [Retention policies](/features/retention-policies).
- **Structured data for search engines** (roadmap 3.1): schema.org JSON-LD on event, session, event group, series date and organisation pages, only where the page may be indexed. See [Structured data](/features/structured-data).
- **Calendar feeds and Add to calendar** (roadmap 3.2): organisation and programme `.ics` feeds, single downloads, a private personal feed, Google, Outlook and Microsoft 365 links, and a trigger-maintained `SEQUENCE`. See [Calendar feeds](/features/calendar-feeds).
- **Follow an organisation** (roadmap 3.3): double opt-in follows with the same answer for every address, a once-per-event email to followers (`followers.email`), counts for organisers and mobile endpoints. See [Followers](/features/followers).
- **Speaker, sponsor and guest share kits** (roadmap 3.4, off by default): images in three sizes, post text and tracked links counted as page visits. See [Share kits](/features/share-kits).
- **Personal agenda** (roadmap 4.1): starred sessions, **My agenda** with live times and clashes, star counts for organisers, mobile contract 1.8.0. See [Personal agenda](/features/personal-agenda).
- **Session check-in** (roadmap 4.2): a list for each programme session, room mode decided on the server, door-station access, session attendance analytics and, in contract 1.9.0, check-in lists and rooms in the mobile API. See [Session check-in](/features/session-check-in).
- **"Now and next" screen** (roadmap 4.3): a read-only venue screen with live delays, filters, a notice and display links. See [Now and next screen](/features/now-and-next).
- **Call for speakers** (roadmap 4.4): set-up and a public proposal form, review with scores and the isolated `REVIEW_PROPOSALS` grant, and private decisions sent together. See [Call for speakers](/features/call-for-speakers).
- **Speaker portal** (roadmap 4.5): private links, profile changes, session confirmation, PDF slides, private questions, the `MANAGE_SPEAKERS` grant and speaker tickets outside capacity. See [Speaker portal](/features/speaker-portal).
- **On-the-spot registration** (roadmap 5.1): walk-in entry modes for one-off events, **Ask at the door** questions, **Add walk-in** at the desk, the door station and the app (mobile contract 1.7.0), and a door registration QR. See [On-the-spot registration](/features/walk-ins).
- **Shared badge designs and bulk printing** (roadmap 5.2): a design saved for every desk with version-checked saves, and print runs of up to 5,000 badges in batches of 200. See [Badges](/features/badges).
- **Apple and Google Wallet passes** (roadmap 5.3): passes for tickets and event-group passes, then live updates through database triggers, an update worker and the PassKit web service. See [Wallet passes](/features/wallet-passes).
- **Push notifications** (roadmap 5.4): web push with per-device categories, **Send push** and an hourly approval digest, then Android (FCM) and iOS (APNs) channels with device registration in mobile contract 1.10.0. See [Push notifications](/features/push-notifications).
- **Volunteer shifts** (roadmap 6.1): a shift board with coverage, clashes, meals and hours, crew sign-up, shift check-in, shift emails, an hours CSV and the `MANAGE_VOLUNTEERS` grant. See [Volunteer shifts](/features/volunteer-shifts).
- **Sponsor portal** (roadmap 6.2): contacts with private links, profile approvals, deliverables with private files, staff passes outside capacity, leads that guests choose to share, a sponsor report with the counted redirect `/out/sponsor/:id`, and the `MANAGE_SPONSORS` grant. See [Sponsor portal](/features/sponsor-portal).
- **Machine API reads and writes** (roadmap 7.1): reads without personal data (series, programme, teams, feedback totals) and with it (registrations with opt-in contact details and answers, a check-in change feed), then writes through the same cores as the dashboard with an API-client actor, `Idempotency-Key`, opt-in guest emails capped at 200 a day and the OpenAPI contract `docs/api-v1.openapi.yaml` 1.3.0. See [Machine API](/api/machine-api).
- **Google Sheets and Notion sync** (roadmap 7.2): **Settings → Integrations** with encrypted per-organisation credentials, explicit columns, a per-minute sync worker with shared quotas and back-off, Google Sheets with `drive.file` OAuth, and Notion databases. See [Integrations](/features/integrations).
- **Agent reference for email templates** (roadmap 8.1): `docs/agents/email-templates.md` with tables generated by `npm run docs:agents`, a unit test that runs every example, and `npm run email-template:check`. See [Organisation email templates](/features/email-templates#the-agent-reference).
- **MCP server** (roadmap 8.2): `POST /api/mcp` with read tools and resources, tool groups that change data for API client credentials, email template drafts for review, and OAuth 2.1 for hosted assistants with consent, PKCE, rotating refresh tokens and **Account → Connected apps**. See [MCP server](/api/mcp).

#### Changed

- **Finer permission checks**: each check names its own catalogue permission, so custom roles get exactly what they hold. Creating events needs `events.create`, changing status `events.publish`, emails `guests.email`, the team and judging CSVs `exports.attendees`, comparisons `analytics.view`; the Settings, Analytics and Event groups menu items follow the same permissions. Webhooks need `webhooks.manage` and API access the owner-only `api.manage`.
- **Core mutations accept an API client actor** (`lib/core/actor.ts`); event create, edit and publish moved from `app/actions/event.ts` to `lib/core/events.ts`. Check-ins by the API record the source `api`. See [Mutation cores](/architecture/mutation-cores#actors-people-and-api-clients).
- **The machine API picks its rate-limit bucket per route**: reads use `apiRead`, any other method `apiWrite` (60 a minute per client).
- **`takesCapacity` moved to `lib/registrationKinds.ts`** and now leaves out crew, sponsor staff passes and speaker tickets; guest flows refuse these issued tickets (`isIssuedTicket`).
- **The built-in privacy policy** describes retention periods, wallet passes and their live updates. A saved custom policy is not changed.
- **Event group pages say "Online"** for an online event instead of showing its meeting link.

#### Fixed

- **An email template must show its required link, not only test it** (#230): a required value such as <code v-pre>{{ticketUrl}}</code> now counts only where it is inserted as visible text or a link destination on a path that renders whenever the value is set. Templates saved under the old rule fall back to Yuyu's built-in email at send and are marked **Needs attention** in Settings → Email templates, and delivery confirms each required value appears in the finished email. No migration. See [Organisation email templates](/features/email-templates#sanitising-and-checking).

#### Migrations

All 39 are listed with their locks and rollback notes in [Operations](/deploy/operations#migrations-in-order) (rows 28 to 66) and described in [Data model](/architecture/data-model#migrations-after-the-2026-10-27-release). Four add an `EventPermission` value that an older release cannot read: `20270205020000_speaker_call` (`REVIEW_PROPOSALS`), `20270204130000_volunteer_shifts` (`MANAGE_VOLUNTEERS`), `20270204130200_sponsor_portal` (`MANAGE_SPONSORS`) and `20270210050000_speaker_portal` (`MANAGE_SPEAKERS`).

#### Upgrade notes

1. **Before deploying**: check the reserved slugs above, back up, and plan the migration step outside doors-open hours.
2. **Rolling deploy**: the roadmap's outbox kinds are in `OUTBOX_KINDS_ADDED_AFTER_1_1`, so a message an older replica failed is requeued once. Turn on walk-ins outside a group, session check-in and door-station list access only after every replica runs the new release.
3. **Image-only rollback**: first remove the grants, invites and presets that hold the four new `EventPermission` values (queries in `docs/PRODUCTION_RELEASE.md`); everything else is ignored by the older release.
4. **Optional set-up**: wallet passes, push, the bounce mailbox, provider webhooks, Google Sheets sync and the Notion app are configured in the super-admin area and need outbound HTTPS to their providers (IMAP for the bounce mailbox). A proxy in front of the app must pass the OAuth discovery paths and `/api/mcp/oauth/*` through unchanged for MCP OAuth. See [Operations](/deploy/operations#before-deploying).
5. **Mobile apps**: contracts 1.7.0 (walk-ins), 1.8.0 (agenda), 1.9.0 (check-in lists and rooms) and 1.10.0 (push devices) only add paths. See [Mobile API](/api/mobile-api).

### Unreleased: after the 2026-10-27 release

Everything on `main` since the 2026-10-27 production release, up to commit `0906edfe` (2026-12-24): event groups with passes, walk-ins and fast scan, separate check-in for each day, instance branding and editable legal pages, a configurable email sending rate, the **December 2026 security and reliability release** (server PRs #110 to #119, #127, #128, #130 and #131), and the changes merged on 23 and 24 December (server PRs #132 to #157): registering children, event-group short links, the AGPL licence, and **analytics** with cookieless page visit counts; and the analytics release merged later on 24 December (server PRs #158 to #163, #165 to #170 and #173): deeper event analytics, a registration status history, door operations, the registration form funnel, email reach, group analytics and the organisation analytics workspace. It brings **25 migrations**. Added since that commit, one pull request at a time: organisation email templates (server PR #164, one more migration, first documented in this wiki with the 2027 roadmap release) and registration form counts for event group forms (server PR #180, one more migration). Read the upgrade notes below, the upstream [`CHANGELOG.md`](https://github.com/twilighty-abhi/yuyu/blob/main/CHANGELOG.md) section *[Unreleased] — after the 2026-10-27 release*, and `docs/PRODUCTION_RELEASE.md` (*Migrations after the 2026-10-27 release*) before deploying.

::: warning This release refuses to start on weak settings
- **Secrets**: a production server and `npm run production:check` refuse any of the five application secrets when it is a published placeholder, predictable, or equal to another secret (`scripts/production-secret-rules.mjs`). If `MFA_ENCRYPTION_KEY` equals `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`, change the Server Actions key, not the MFA key. Rotating `AUTH_SECRET` signs everyone out.
- **Database TLS**: a remote `DATABASE_URL` needs `sslmode=require&sslaccept=strict` (plus `sslcert=` for a private CA). `verify-ca`, `verify-full` and repeated TLS or `host` parameters are refused. `DATABASE_TLS_ALLOW_UNVERIFIED=1` is a warned opt-out.
- **Everyone is signed out once** at deploy: web sessions became server-side rows and the HTTPS cookie is now `__Host-yuyu.session-token.v2`.
- **Run the migration step outside doors-open hours**: `npm run db:deploy` applies all 19 migrations together, and several hold ACCESS EXCLUSIVE locks until they commit on tables that registration and check-in use: `20261222000000_event_groups` (`Event`), `20261223000000_group_passes` (`RSVP`), `20261225000000_daily_check_in` (`Event`, `CheckInEvent`, `CheckInList`), `20261230000000_walk_in_entry` (`Event`, `RSVP`), `20270103000500_outbox_organisation` (`RSVP`) and `20270104000000_parent_child_registration` (`Event`, `EventGroup`, `Pass`, `RSVP`). `20270113000000_rsvp_status_changes` holds SHARE ROW EXCLUSIVE on `RSVP`, `Event` and `EventInstance` until commit, and the index builds in `20270113000300_org_analytics_indexes` and `20270113000400_org_analytics_people_index` block `RSVP` writes while they run (pre-build them `CONCURRENTLY` on large instances).
:::

#### Added

- **Developer docs link** (yuyu#195): every instance links this wiki as **Developer docs** in the site footer and the dashboard account menu, and from About and the help centre. `DEVELOPER_DOCS_URL` in `lib/openSource.ts` is a fixed address with no setting. See [Instance branding and legal](/features/instance-branding-and-legal).
- **Event groups** (`docs/EVENT_GROUPS.md`): owners and admins group one-off events as **Main entry** (a day or gate) or **Activity** (a workshop or talk) under shared settings and questions. A grouped event registers only through its group, enforced under the `Event` row lock; direct sign-ups get `PASS_REQUIRED`. Core in `lib/core/eventGroups.ts`, rules in `lib/eventGroupRules.ts`. See [Registration and RSVP](/features/registration-and-rsvp).
- **Passes**: the public group page `/:orgSlug/g/:groupSlug` takes one booking (`PassBooking`) and gives each person a `Pass` with one QR code for every event they chose. A pass registration is an ordinary `RSVP` with `passId` and attendee key `pass:<passId>`. The scan code, view token and hashed manage token are three independent secrets (`lib/passTokens.ts`). Pages at `/pass/:viewToken`, `/pass/manage/:token` and `/pass/print/…`. Bookings can include other people and minors with guardian details, are never split across a capacity limit, and send one `group-booking` email.
- **Pass scanning** through one resolver (`lib/core/passScan.ts`) at the desk, the PIN door station, the mobile API, check-in lists, the offline roster and badges. A scanned value is tried as a ticket first. New code `NOT_REGISTERED`. **Check in all** checks a whole booking in at the desk, the door station and offline. A **Not checked in at main entry today** note never blocks entry. See [Tickets and check-in](/features/tickets-and-check-in).
- **Walk-in entry** for grouped events (`lib/core/walkInEntry.ts`): **Registration only**, **Walk-in only** or **Registration and walk-in**, with places held for walk-ins. Admission and check-in happen in one transaction under the `Event` row lock, so simultaneous scans never overfill. Over-capacity adds are audited.
- **Fast scan mode** at the desk and the door station: a per-device switch that checks each scanned code in with no confirm tap.
- **Remove personal details after an event group** (`lib/core/groupPersonalData.ts`): once a group has ended, owners and admins delete minor flags, guardian details, consent records and group answers, keeping attendance.
- **Separate check-in for each day** of a multi-day event (`docs/DAILY_CHECK_IN.md`, `lib/checkInDays.ts`): `RsvpDayCheckIn` rows, per-day undo, a day picker at the desk, and per-day data in exports, the machine API, webhooks (`day` on `checkin.created` and `checkin.undone`, for per-day events only) and the mobile API.
- **Instance branding and home page**, **privacy page settings**, **editable legal pages** (`/super-admin/settings/legal`, a small Markdown subset in `lib/legalMarkup.ts` that never renders raw HTML) and a **configurable hosting credit**. See [Super admin](/features/super-admin).
- **Mobile API contracts 1.1.0 to 1.6.0**, all additive: per-day check-in (1.1.0), `notAtMainEntryToday` (1.2.0), `event.eventGroup` (1.3.0), hashed roster codes `ticketTokenHash` and `passScanCodeHash` with the raw values deprecated (1.4.0), an optional `Idempotency-Key` on broadcasts (1.5.0), and a known-device `deviceToken` sent back as `X-Yuyu-Device-Token` on password sign-in (1.6.0). See [Mobile API](/api/mobile-api) and [Extend the APIs](/guides/extend-the-apis).

- **Registering children** (#147, #150): with **Allow registering children** on (per event or group, off by default, 1 to 10 children), a parent registers their own children in the same form. Each child gets their own registration (attendee key `child:<parentRsvpId>:<n>`) or pass, and a parent and children are one family (`lib/familyUnits.ts`): never split at registration, moved off the waitlist, approved and cancelled together. **Me and others** is no longer offered for new group bookings, and the group page is form first. Group questions are asked of children only with **Also ask children**. See [Registration and RSVP](/features/registration-and-rsvp#registering-children) and [Event groups](/features/event-groups).
- **Short links for event groups** (#149): created, copied and regenerated on the group's dashboard page, in the same namespace as event codes, redirecting only while the group is published. Audited as `EVENT_GROUP_SHORT_LINK_CREATED` / `_REGENERATED`. See [Event groups](/features/event-groups#short-links).
- **Deeper event Analytics tab** (#152): **At the door** (check-ins per time window, how people got in, each day on per-day events), check-in list progress, attendance replies against the door, team counts and choice-answer counts, plus **How each date went** on a series page. Counts only, from existing data (`lib/eventDashboard/analytics.ts`). See [Analytics](/features/analytics#event-analytics-tab).
- **Organisation analytics** (#153) at `/dashboard/:orgSlug/analytics` for owners and admins: key numbers, guests over time, people who come back and every event for a chosen period, with an audited CSV download (`GET /api/exports/orgs/:orgSlug/analytics`, `orgAnalyticsExport` 20 an hour per user, `ORG_ANALYTICS_EXPORTED`). See [Analytics](/features/analytics#organisation-analytics).
- **Cookieless page visit counts** (#155) for live event pages and programmes: `PageVisitBeacon` posts to `POST /api/visits`, counters go to Redis (`yuyu:pa:*`) and the scheduler flushes them into `EventPageDailyStat` and `EventTrafficSource` every minute. Short-link visits and registrations made during a visit are credited to the visit's source. A **Page visits** card on both dashboards, and a super-admin switch (on by default, `PAGE_ANALYTICS_SETTING_UPDATED`). See [Analytics](/features/analytics#page-visits).
- **Page visits on speaker and session pages** (#159): the beacon also runs on a live event's speaker and session pages; the first view in a tab is still the entry. See [Analytics](/features/analytics#the-beacon).
- **Page visits on event group pages** (#162): a published group's page sends `POST /api/visits` with `g` (the body names exactly one of `e` or `g`), never for the organisation's owners and admins; group short-link visits are counted at the redirect; a new booking is credited once to its source, however many people or events it holds. Counts go to Redis keys `yuyu:pa:g:*` and new tables `EventGroupPageDailyStat` and `EventGroupTrafficSource`, shown on the group's dashboard page and added to organisation analytics. See [Analytics](/features/analytics#event-group-pages).
- **Group analytics** (#165): **How the group is going** on an event group's dashboard page: bookings, passes, walk-ins, a pass-to-activity funnel, people per booking, children and ages, each event's uptake and check-ins per day. Counts only, buckets of 1–4 hidden (`lib/eventGroupAnalytics.ts`). See [Event groups](/features/event-groups#page-visits-and-analytics).
- **Sign-up timing, comparisons and feedback depth** (#168): a weekday × hour heatmap, lead time, a labelled pace estimate, a comparison with the organisation's other events (owners and admins only), attendance reply rates and times, and the Feedback tab's response rate, responses by day and choice counts. The timeline and arrivals are now counted in SQL. No migration. See [Analytics](/features/analytics#event-analytics-tab).
- **Door operations and Live now** (#167): **How the door ran** counts every check-in and undo (busiest minute, best five minutes, sources, staff, each day and list; names for owners and admins only), and **Live now** polls the new web route `GET /api/events/:eventId/analytics/live` every 15 seconds (`canViewAnalytics`, `analyticsLive` 60 a minute per user, one empty 404 for every refusal). No migration. See [Analytics](/features/analytics#live-now-route).
- **Registration status history** (#169): the trigger `rsvp_status_history` records every creation, status change and deletion of a registration in `RsvpStatusChange`, with a reason each core sets through `setRsvpChangeReason`. It never blocks a write, and the table has no foreign keys by design. The Analytics tab gains **Sign-ups, cancellations and the waitlist**. No backfill. See [Analytics](/features/analytics#registration-status-history).
- **Email reach** (#163): per-broadcast `deliveredCount`, `failedCount` and `skippedCount`, counted once by the outbox worker as each message finishes; utm tags on a sent broadcast's event page and programme links only (never on capability links, no open pixel); reach in **Sent before** and an **Emails** card on the Analytics tab. See [Email and broadcasts](/features/email-and-broadcasts).
- **Registration form funnel** (#166): the form on a live event page sends steps to the new `POST /api/form-events` (question keys only, never answers), and `POST /api/rsvp` counts how `funnel: true` requests ended. Counts go to Redis keys `yuyu:fa:*` and the tables `EventFormDailyStat` and `EventFormFieldDailyStat`; the Analytics tab shows **Registration form** and **Where people stop**. See [Analytics](/features/analytics#registration-form).
- **Registration form counts for event group forms** (#180): a grouped event registers through its group's form, so its own form cards stayed empty. The group page's form is now counted like an event's, on the group: `POST /api/form-events` takes the group id `g` instead of `e`, only question keys and fixed built-in codes are sent (new codes `b:events`, `b:minor`, `b:guardian`, `b:phone`; every child's part shares one `b:children`), and `bookGroupPassesAction` counts the outcome of a request marked `funnel: true` once per booking request, with "already registered" (`existing`) apart from new bookings. The flag is taken off before the booking is checked and counting runs in `after()`, so it never blocks or changes a booking. Owners and admins, previews, crawlers, Do Not Track and Global Privacy Control are not counted. Counts go to Redis keys `yuyu:fga:*` and the new tables `EventGroupFormDailyStat` and `EventGroupFormFieldDailyStat` (`flushGroupFormAnalytics`, reply field `groupFormFunnel`); **Registration form** and **Where people stop** show on the group's dashboard page, and a grouped event's Analytics tab points there. See [Analytics](/features/analytics#event-group-forms).
- **Organisation email templates** (#164): owners and admins redesign the emails Yuyu sends for their organisation, one layout and the content and subject of each organisation email kind, in a small template language (values and conditions only). Every save, preview, test and send sanitises the HTML and checks where each value lands, so a private link can only be a whole `href` or visible text; anything that fails sends the built-in email. Table `OrganisationEmailTemplate`, outbox kind `email-template-test`. See [Organisation email templates](/features/email-templates).
- **Organisation analytics workspace** (#170): custom periods, time zone, **Events held in** or **Activity in**, comparisons, event and people filters, Overview / Audience / Timing / Events / Page visits tabs, built-in views, Copy link and a CSV that follows the filters (strict parsing, audited with filter names only). Crew are left out by default. Reads share one REPEATABLE READ snapshot with an 8-second timeout, with a soft `orgAnalyticsView` limit and new indexes. See [Analytics](/features/analytics#organisation-analytics).
- **Super-admin Adoption page** (#154, #157) at `/super-admin/adoption`: which features organisations use (page visits included), active organisers, app users and whether page visit counting is on, counted from existing tables (`lib/featureAdoption.ts`). See [Super admin](/features/super-admin).

#### Changed

- **Licensed under AGPL-3.0-only** (#133): `LICENSE`, a **Source code** link in the site and event footers and the dashboard account menu, pointing at the optional runtime variable `SOURCE_CODE_URL` (default: the official repository). The built-in terms name the licence, the default email footer says Yuyu is free software, and images ship `/app/LICENSE`. The event footer also credits the author (#151). See [Fork and customise](/build/fork-and-customise) and [Branding and legal pages](/features/instance-branding-and-legal).
- **Phone numbers from any country** (#148): a searchable country-code picker on every phone field; only `+91` numbers get a format rule, others are checked for 4 to 15 digits (`lib/phone.ts`).
- **The built-in privacy policy** describes page visit counts (event and event group pages), registration form counting on event and event group pages (including forms sent by someone already registered) and the tab-only storage used for both (dated 25 December 2026). A saved custom policy is not changed.
- **One switch for page visits and form counting**: Super admin → Settings → **Count page visits and registration form use** (`InstanceSetting.pageAnalyticsEnabled`).
- **Organisation analytics leave crew out by default** (#170): existing totals drop by the number of crew tickets; `crew=include` adds them back.
- **Certificate links by email** take their organisation's turn in the outbox, and are limited to 3 a day per address and event (`certificateMail`), with none while an earlier link from the last day is unclaimed (#138).
- **Organiser judging aggregates are cached per event** for large hackathons (`lib/judgingCache.ts`, #139). See [Hackathon judging](/features/hackathon-judging).
- **Rate limits for busy venue networks**: public sign-ups allow 100 a minute per client address (`rsvpIp`) and 10 per mailbox (`rsvpEmail`). Check-in desks are limited per signed-in operator (`checkinUser`) and PIN stations per unlocked device (`checkinStation`), not per venue address. `proxy.ts` gives verified sessions and stations their own buckets (`lib/rateLimitIdentity.ts`).
- **Email sending rate** is configurable (**Super admin → Settings → SMTP**, else `EMAIL_SEND_RATE_PER_MINUTE`, else 20, at most 600) and shared by every replica through Redis. Each pass uses one pooled SMTP connection. Account email (password reset, verification, invitations) goes first, and everything else takes turns between organisations (`DeliveryTurn`). See [Email and broadcasts](/features/email-and-broadcasts) and [Add an email](/guides/add-an-email).
- **The PIN door station** works at any time while it is on, keeps a device unlocked for 24 hours, and turns itself off 7 days after the event ends (`isStationExpired`).
- **Organisation webhooks** run on their own timer beside the email outbox and take turns between organisations. A `2xx` slower than 5 seconds counts as "Slow reply" towards auto-disable. See [Webhooks](/api/webhooks).
- **The event dashboard renders only the open tab** (`?tab=`, `lib/eventDashboard/tabs.ts`).
- **Node.js 22.12 or later** to build (`engines`), `next` 16.5.3, and CI on Node 22.

#### Security

The December 2026 audit release. Each item describes the behaviour; the upstream changelog and `docs/SECURITY.md` have the detail.

- **Sessions and sign-in**: web sessions are server-side rows ended on sign-out (`lib/webSession.ts`), idle after 14 days and capped at 30. Password sign-in is limited per address, per account and address, and per account, with a signed known-device cookie that skips only the account-wide ceiling (`lib/knownDevice.ts`). Wrong two-step codes pause code entry, doubling up to 15 minutes (`lib/mfaLockout.ts`). Recovery codes can be replaced, and second-factor keys are derived per purpose. Confirming an email asks for the account password. Google sign-in links only to the matching account, and mobile Google sign-in is off until `GOOGLE_MOBILE_CLIENT_IDS` is set. Mobile refresh-token reuse revokes the session, and mobile sessions end 180 days after sign-in. See [Auth and sessions](/architecture/auth-and-sessions).
- **Request layer**: the client address comes from trusted proxy hops only (`lib/clientIp.ts`, `TRUSTED_PROXY_HOPS`), and IPv6 clients are limited per /64. The proxy runs for every page, answers `405` to unexpected methods and `400` to control characters in the path, and refuses Server Action posts from other origins (`ALLOWED_ACTION_ORIGINS`). Anonymous page renders are limited, and live ticket streams are capped. Public JSON route handlers cap their bodies (`lib/boundedBody.ts`), and cookie route handlers accept only same-origin JSON (`lib/sameOriginGuard.ts`). Reserved organisation slugs are enforced on the server (`lib/reservedSlugs.ts`).
- **Registration privacy**: a guest's registration answer never contains the ticket, and new, registered and account addresses get the same answer (new outbox kind `registration-sign-in`). One registration per person per event. Declined registrations can't be self-cancelled, and new sign-ups queue behind an existing waitlist.
- **Door station**: it no longer returns ticket links for guests found by search, masks emails, caps PIN guessing per event and per address, and answers an unknown, off or expired station exactly like a wrong PIN.
- **Access follows membership**: removing or demoting a member revokes the invites and co-organiser grants they no longer hold (`lib/memberInviteCleanup.ts`). Organisation invite links are stored as digests. Members without a grant see no attendee names on the dashboard home (`lib/dashboardAttendeeScope.ts`). Report downloads are authorised before any data loads.
- **Feedback and certificates**: the feedback form follows the event's audience rule. A certificate requested by typed email is sent as a signed link to the registration's own address (new outbox kind `feedback-certificate`).
- **Media**: image URL fields accept only plain `/api/uploads/<key>` paths, heavy image work is bounded (`lib/imageWork.ts`), and unused uploads are deleted (`lib/uploadCleanup.ts`).
- **Hackathons and series**: entries lock when judging opens, judge conflicts cover guest registrations, and series repeat rules are bounded.
- **Operations**: production secrets are checked for strength, database TLS is verified, insecure test mode needs `--allow-insecure-test-mode`, every GitHub Action is pinned to a commit SHA, images carry provenance and an SBOM, Dependabot is configured, and CI requires new migrations to sort after existing ones. Helm chart 0.2.0 runs with a read-only root filesystem by default. Backups can be encrypted with age. `next` moved to 16.5.3 for the Next.js advisories of 2026-12-15.

#### Fixed

- **Capacity and waitlist around walk-ins** (`lib/eventPlaces.ts`): saving an event after an audited override no longer fails, held walk-in places can't swallow online capacity, and the waitlist moves only when a place is really free.
- **Control characters in request targets**: the proxy answers `400` when the decoded path contains a control character or a query parameter contains a NUL byte, instead of a server error from PostgreSQL.
- **NUL characters in text inputs** are refused at validation: boundary schemas import `z` from `@/lib/zod`, which rejects them (#136).
- **A refused production configuration stops the server** (#144): the startup check logs every problem in one `Invalid production environment configuration (N problems)` message and exits with status 1, and `npm run production:check` lists every problem in one run. See [Docker](/deploy/docker#if-the-new-release-refuses-to-start).
- **"Today" on a running multi-day event**: the dashboard header reads "Today · Day 2 of 3" instead of "Yesterday" (`lib/eventRelativeDay.ts`, #144).
- **One webhook batch per pass**: a delivery pass claims at most 25 due rows, as intended (#140). See [Background jobs](/architecture/background-jobs).
- **A guest who takes the last place keeps their confirmation** (#158): the registration dialog keeps the variant it opened with (`components/event/useRegistrationDialog.ts`), so the refresh after a save no longer turns "Check your email." into the waitlist dialog. See [Registration and RSVP](/features/registration-and-rsvp#the-registration-dialog).
- **Guests showed "Invalid input." on grouped events** (#161): the group-answer filter now starts empty and only a well-formed answer is sent (`lib/savedViews.ts`). The same change makes Zod jitless in the browser (`z.config({ jitless: true })` in `@/lib/zod`), so the strict CSP no longer reports an `eval` probe, and gives each `Dropdown`'s hidden `<select>` its own id. See [Event groups](/features/event-groups#organiser-side-of-bookings).

New migrations, additive except `20270103000700_org_invite_token_hash`, which hashes the stored organisation invite tokens:

| Migration | Purpose |
| --- | --- |
| `20261222000000_event_groups` | `EventGroup`, `EventGroupField`, `Event.eventGroupId` and `Event.groupRole` (brief ACCESS EXCLUSIVE on `Event`, with a scan for the new constraints) |
| `20261222010000_hosting_credit` | Five `InstanceSetting` hosting-credit columns |
| `20261223000000_group_passes` | `PassBooking`, `Pass`, `PassAnswer`, `RSVP.passId` (ACCESS EXCLUSIVE on `RSVP` for the whole migration) |
| `20261224000000_outbox_rate` | `InstanceSetting.emailSendRatePerMinute` (1 to 600) |
| `20261225000000_daily_check_in` | `Event.dailyCheckIn`, `RsvpDayCheckIn`, `CheckInEvent.day`, `CheckInList.eventDay` (ACCESS EXCLUSIVE on `Event`, `CheckInEvent` and `CheckInList` until commit) |
| `20261228000000_instance_branding` | Three `InstanceSetting` branding columns |
| `20261229000000_privacy_settings` | Privacy page settings and the personal-data removal markers |
| `20261230000000_walk_in_entry` | `Event.entryMode`, walk-in places and station switches, `RSVP.isWalkIn` (ACCESS EXCLUSIVE on `Event` and `RSVP` until commit) |
| `20270102000000_legal_pages` | Saved privacy policy and terms text |
| `20270103000100_mfa_attempt_lockout` | `User.mfaFailedAttempts` and `User.mfaLastFailedAt` |
| `20270103000200_mobile_refresh_token_history` | `MobileRefreshTokenHistory` |
| `20270103000500_outbox_organisation` | `OutboxMessage.organisationId`, `DeliveryTurn`, `RSVP.guestSelfSignUp` (brief ACCESS EXCLUSIVE on `RSVP`) |
| `20270103000600_broadcast_idempotency` | `EventBroadcast.idempotencyKey` |
| `20270103000700_org_invite_token_hash` | `OrganisationInvite.tokenHash` (hashes stored tokens) and `EventCollaborator.updatedAt` |
| `20270103000800_feedback_certificate_rules` | `EventFeedbackForm.certificateRequiresCheckIn` |
| `20270103000900_series_schedule_delay_occurrence` | `EventScheduleItem.delayInstanceId` |
| `20270104000000_parent_child_registration` | Children settings on `Event` and `EventGroup`, `Pass.age` and `Pass.isChild`, `RSVP.guardianRsvpId` and the guardian consent columns (ACCESS EXCLUSIVE on `Event`, `EventGroup`, `Pass` and `RSVP` until commit) |
| `20270105000000_event_group_short_code` | `EventGroup.shortCode` and its unique index |
| `20270110000000_page_analytics` | `EventPageDailyStat`, `EventTrafficSource` and `InstanceSetting.pageAnalyticsEnabled` (new tables, brief locks, no enum values) |
| `20270111000000_event_group_page_analytics` | `EventGroupPageDailyStat` and `EventGroupTrafficSource` (new tables cascading from `EventGroup`, brief lock on `EventGroup`) |
| `20270113000000_rsvp_status_changes` | `RsvpStatusChange`, the `rsvp_status_history` trigger on `RSVP` and two cleanup triggers (SHARE ROW EXCLUSIVE on `RSVP`, `Event` and `EventInstance` until commit; no scan, no backfill; grant a separate runtime role `SELECT, INSERT, DELETE`) |
| `20270113000100_broadcast_delivery_counts` | Nullable `EventBroadcast.deliveredCount`, `failedCount`, `skippedCount` and a CHECK added `NOT VALID`, then validated |
| `20270113000200_form_analytics` | `EventFormDailyStat` and `EventFormFieldDailyStat` (new tables cascading from `Event`, brief lock on `Event`) |
| `20270113000300_org_analytics_indexes` | Indexes on `Event(organisationId, startDateTime)`, `RSVP(eventInstanceId, createdAt)`, `EventFeedbackResponse(formId, submittedAt)` (SHARE locks while building; pre-build `CONCURRENTLY` on large instances) |
| `20270113000400_org_analytics_people_index` | `RSVP(attendeeKey, eventId)` (blocks `RSVP` writes while building; pre-build `CONCURRENTLY` on large instances) |
| `20270115000000_organisation_email_templates` | `OrganisationEmailTemplate` (new table cascading from `Organisation`, brief locks on `Organisation` and `User`) |
| `20270116000000_group_form_analytics` | `EventGroupFormDailyStat` and `EventGroupFormFieldDailyStat` (new tables cascading from `EventGroup`, brief lock on `EventGroup`) |

Several of these are dated in the future, which is why CI now checks migration order. See [Change the schema](/guides/change-the-schema).

#### Upgrade notes

1. **Check before you deploy**: back up with `npm run db:backup`, record the running image, and run this release's `npm run production:check` against the production environment (secrets and database TLS, see the warning above).
2. **Migrate** with `npm run db:deploy`, outside doors-open hours (see the warning above). Lock profiles and rollback notes are in `docs/PRODUCTION_RELEASE.md` (*Migrations after the 2026-10-27 release*) and the "Recent schema migrations" table in `docs/production-operations.md`. See [Operations](/deploy/operations).
3. **Organisation invite links after a rolling deploy**: an old replica can still store a raw invite token while releases overlap. Once every replica runs the new release, re-run the idempotent `UPDATE` from `docs/PRODUCTION_RELEASE.md` (`npm run db:verify` warns while unhashed links remain). Before an image-only rollback, read the rollback notes there for invite links and for second-factor secrets.
4. **Proxies**: with `TRUSTED_PROXY_IP_HEADER=x-forwarded-for`, set `TRUSTED_PROXY_HOPS` to the number of appending proxies (default 1), or every visitor can share one rate-limit bucket. List every other hostname that serves the app in `ALLOWED_ACTION_ORIGINS`, at build time and at runtime. See [Configuration](/reference/configuration) and [Reverse proxy](/deploy/reverse-proxy).
5. **Helm chart 0.2.0**: read-only root filesystem by default, an enabled Ingress needs `tls` or `ingress.tlsTerminatedUpstream=true`, the migration Job gets only the secrets it needs, and `database.caSecret` mounts a database CA. See [Kubernetes](/deploy/kubernetes).
6. **Builds**: Node.js 22.12 or later, `UV_THREADPOOL_SIZE=16` outside the image and chart, and `YUYU_BUILD_SHA` to show the commit on `/api/health/db` and in Monitoring. `/api/health` now returns only `ok` and `time`.
7. **After deploying**: run `node scripts/clear-invalid-upload-urls.mjs` (then with `--apply`), give the storage credentials delete permission (retention now deletes unused uploads), and enrol the super-admin in an authenticator if the new warning appears.
8. **Mobile apps**: guest registrations return `rsvpId: ""` and `ticketToken: null` (the ticket is emailed), invite-only feedback needs the bearer token, and the raw roster codes deprecated in 1.4.0 will be removed once the Android app matches hashes.
9. **Tell organisers and users** that everyone signs in again once, that guests see "Check your email." instead of their ticket, and the other behaviour changes listed in the upstream upgrade notes.
10. **Source code link**: if you run a modified Yuyu, set `SOURCE_CODE_URL` to the `https://` address of your version's source (AGPL-3.0-only, section 13). A restart is enough; no rebuild. See [Configuration](/reference/configuration).
11. **Page visits** are counted from the first request after the deploy, without cookies, and the built-in privacy policy now describes them. If your instance must not count visits, turn off Super admin → Settings → **Count page visits and registration form use** straight after deploying; the same switch covers event group pages and registration form counting. An image-only rollback past any of the analytics migrations is safe; visits and form use are not counted while the older image runs. See [Operations](/deploy/operations#migrations-in-order).
12. **Registration status history**: if the runtime database role is separate from the migration role, grant it `SELECT, INSERT, DELETE ON "RsvpStatusChange"`. Without it nothing fails, but the trigger logs `rsvp_status_history: change not recorded (SQLSTATE 42501)` and records nothing. `npm run db:verify` now checks the table, its CHECKs and the three triggers, and the broadcast count columns. History starts at the upgrade.
13. **Indexes on large instances**: build the four organisation analytics indexes `CONCURRENTLY` with the same names before `npm run db:deploy`, which then skips them (`CREATE INDEX IF NOT EXISTS`). See [Operations](/deploy/operations).
14. **Tell organisers** that organisation analytics now leave crew out by default, that broadcasts sent before the upgrade show "Delivery not tracked", and that cancellation history starts at the upgrade.

The upstream `CHANGELOG.md` covers the analytics changes (#156, #160, #173), including #136, #139, #140, #158 and #161. At `0906edfe` it has no entry of its own for #163 (email reach), apart from its migration in the upgrade notes, so that bullet is taken from the pull request and `docs/FEATURES.md`.

### Unreleased: production release 2026-10-27

The first production deploy since 1.0.0 (production `bf7a04d`, 2026-10-21): the latest `main` after the release-gate fixes in #27 and #29, about 125 commits and **13 migrations** (`20261022000000_event_broadcast_drafts` to `20261029000000_event_crew`). Read the upgrade notes below, and the upstream runbook `docs/PRODUCTION_RELEASE.md`, section *Upgrading from production `bf7a04d`*, before deploying.

::: warning Operational upgrade notes
- **Back up first** with `npm run db:backup` and record the running image. The 13 migrations only move forward; an image-only rollback is safe only until a `JUDGE` grant, a `CREW` page section or other new-feature data has been written.
- **Do not overlap old and new releases.** The old outbox worker permanently fails the new email kinds. Stop the old app before the new one serves traffic (Helm: `--set updateStrategy.type=Recreate`). The new release requeues, once, such emails that failed in the last 7 days.
- **Migrate in a quiet window with a lock timeout.** `20261026000000_large_event_indexes` blocks writes to `RSVP`, `Team`, `Submission` and `EventInvite` while it builds (about 2 s per million registrations). Six migrations take a brief ACCESS EXCLUSIVE lock on `Event`, two on `RSVP`.
- **Remove `WEBHOOKS_ALLOW_PRIVATE_TARGETS`** from any production environment.
:::

#### Added

- **Event crew**: crew tickets that never count against capacity, a crew sign-up link at `/crew/:token`, an optional public Crew section. See [Crew](/features/crew).
- **Attendance confirmation** ("Are you still coming?"): manual sends only, guest form at `/attend/:token`, optional release of the place on a No. Outbox kind `attendance-check`. See [Registration and RSVP](/features/registration-and-rsvp) and [Background jobs](/architecture/background-jobs).
- **Share attendance link**: owners and admins copy one guest's link instead of emailing it. No schema change.
- **Team registration** for one-off events: `registrationMode`, `teamMinSize`, `teamMaxSize`, `soloPolicy`; capacity counts units; leaders manage teams from `/team/:token`. See [Teams](/features/teams).
- **Hackathon submissions, judging and results**: new Judging tab, weighted rubric, `JUDGE` co-organiser permission, public results and project gallery. See [Hackathon judging](/features/hackathon-judging).
- **Score normalisation, Score next project, automatic judge assignment and a Progress view**, stored in `Event.scoreNormalization` and `Event.reviewsPerProject` (1 to 20).
- **Custom check-in lists** beyond venue entry (for example swag or lunch), with a per-list CSV column. Standalone events only. See [Tickets and check-in](/features/tickets-and-check-in).
- **Re-accept a declined registration**, on the Guests list and through the mobile API `…/guests/:rsvpId/reaccept`. Audit action `RSVP_REACCEPTED`.
- **Saved email drafts** in the Emails tab (`EventBroadcastDraft`). See [Email and broadcasts](/features/email-and-broadcasts).
- **Organisation webhooks**: up to 10 endpoints, signed with `x-yuyu-signature`, SSRF-restricted targets, retries from the existing outbox worker, auto-disable after 20 consecutive failures. See [Webhooks](/api/webhooks).
- **Saved views and filtered CSV exports** for Guests, Teams and Judging lists, with new `GET /api/exports/events/:eventId/teams` and filter support on the attendee and judging exports.
- **Public gallery** search, sort (`?sort=`) and an Award winners filter.
- **In-app help centre at `/help`**: 68 articles in 14 sections written as MDX in `content/help/`; it replaces the PDF user manual.
- **Mobile API additions**: Teams routes, judging workspace, `judging` list on `GET /me`, organiser schedule with speakers. All additive. See [Mobile API](/api/mobile-api).
- **Large-event performance**: six keyset indexes (`20261026000000_large_event_indexes`), aggregated judging reads, streamed CSV exports.

New migrations in this release, all additive unless noted:

| Migration | Purpose |
| --- | --- |
| `20261022000000_event_broadcast_drafts` | Saved email drafts |
| `20261023000000_check_in_lists` | Custom check-in lists |
| `20261023010000_org_webhooks` | Organisation webhooks |
| `20261024000000_team_registration` | Team registration |
| `20261024010000_hackathon_judging` | Judging, `JUDGE` permission |
| `20261024020000_judging_results_announced` | Nullable `Event.resultsAnnouncedAt`, so re-publishing results never emails anyone twice |
| `20261025000000_judging_ops` | Score normalisation, review target |
| `20261025010000_saved_views` | Saved views |
| `20261026000000_large_event_indexes` | Six composite indexes (blocks writes while it builds) |
| `20261027000000_drop_orphan_event_session_type` | Drops the unused `EventSessionType` enum |
| `20261028000000_attendance_confirmation` | Attendance confirmation |
| `20261028010000_hackathon_email_toggles` | Two opt-in email switches, default false |
| `20261029000000_event_crew` | Event crew |

See [Data model](/architecture/data-model) and [Change the schema](/guides/change-the-schema).

#### Changed

- **Hackathon emails are opt-in and off by default**, on existing events too: **Email entrants when results are published** and **Email a receipt when a project is submitted**. **Send results email now** sends later. Registration and capability emails are unchanged.
- **Guests · People chip counts are event-wide** rather than narrowing with search and filters.
- **Large lists are paged on the server** (guests, teams, check-ins, invites, judging, gallery at 24 per page); the old 250, 200 and 100-row caps are gone.
- **Team events**: single-member approve, reject and promote are refused (act on the whole team); team mode is fixed once an event has registrations; `POST /api/mobile/v1/rsvp` returns `TEAM_REQUIRED` (409) for team-only events.
- **Crew never count against capacity**, including the mobile `capacityUsed`. The machine API roster still lists them.
- **Dashboard refusals are real 404s and 307s**, and `/help` caching is tightened.
- **Webhook delivery runs in the existing in-process outbox pass**: no new process or cron job.
- Team and `MANAGE_REGISTRATIONS` permission rules aligned. See [Permissions](/architecture/permissions).

#### Fixed

- **Gmail login limit during broadcasts**: the outbox is back to 20 emails per scheduler pass, with transactional email claimed before bulk sends. Large sends take longer.
- **Large-event dashboard memory**: `Intl.DateTimeFormat` objects are cached (`lib/format/intlCache.ts`); a 15,000-registration dashboard opens in about 0.3 s instead of 2 to 8 s.
- **Non-UTC databases**: raw SQL now passes explicit UTC timestamps (`lib/sqlTimestamp.ts`), fixing reminder and webhook retry times.
- **New events start at the chosen timezone's time**: offset-less date-times are now read in the payload's `timezone`. Events created earlier keep their stored time, so check any created on a server whose clock differs from the event timezone.
- **Co-organiser permissions**: `MANAGE_INVITATIONS` and `MANAGE_REGISTRATIONS` are now enforced server-side as the dashboard already implied; owner and admin controls are hidden from collaborators. Matrix in upstream `docs/PERMISSIONS.md`.
- **Schema drift**: `prisma migrate diff` is now empty and the Quality gate checks it.
- **Mobile API contract**: the OpenAPI file validates with JSON Schema 2020-12 tools; unknown paths under `/api/mobile/v1` return the JSON `NOT_FOUND` envelope.
- New events' public pages show their sections; concurrent publishes emit one `event.published` webhook; successful MFA sign-ins no longer raise ops alerts; plus a set of small accessibility and wording fixes.

#### Security

- **Capability links** (attendance, submission, team, crew) are 256-bit tokens stored as SHA-256 digests, `noindex`, `no-referrer` and `private, no-store`.
- **`JUDGE` never satisfies another permission check**; judges never see entrant emails, answers or tickets.
- **Signed-in and capability-link pages are never cached**: dashboard, account, super-admin, `/login`, `/join/*`, `/reset-password` and `/verify-email` send `private, no-cache, no-store`.
- **Webhook targets are SSRF-restricted** (public `https` on 443/8443, every resolved address checked, no redirects). `WEBHOOKS_ALLOW_PRIVATE_TARGETS` is ignored in production unless both `CI=true` and `ALLOW_INSECURE_PRODUCTION_TESTS=1` are set, and `npm run production:check` refuses it.
- **The rate limiter answers at once while Redis is down** (500 ms command deadline) instead of stalling for 1 to 30 seconds.
- **Dependency advisories patched**: `next` 16.4.2, `zod` 4.6.7, `nodemailer` 10.2.1.

#### Upgrade notes

1. Back up, and plan the rollback limits (see the warning above).
2. `npm run db:deploy` applies the 13 migrations: well under a second at production's size, about 3.3 s at one million registrations.
3. Stop the old release before the new one serves traffic.
4. **Configuration**: no new required environment variables and no new cron job. Keep `TRUSTED_PROXY_IP_HEADER` matching the real proxy and `NEXT_PUBLIC_BASE_URL` on `https` (capability emails are refused for an `http` base URL in production). App processes need outbound HTTPS (443/8443) to webhook receivers. See [Configuration](/reference/configuration) and [Reverse proxy](/deploy/reverse-proxy).
5. Tell organisers that hackathon results and receipt emails are off by default, that team mode cannot be switched on once an event has registrations, that attendance confirmation is manual, and that large sends take a while to drain.
6. The Docker Hub publish workflow needs the `DOCKERHUB_USERNAME` and `DOCKERHUB_NAMESPACE` variables and the `DOCKERHUB_TOKEN` secret; until they exist, build the image from source. See [CI/CD](/deploy/ci-cd).

For the deploy procedure itself see [Production checklist](/deploy/production-checklist), [Operations](/deploy/operations) and [Kubernetes](/deploy/kubernetes).

### 1.0.0: 2026-10-21

The V1 release: everything the `v1-design-overhaul` integration branch added on top of production `main`.

#### Added

- **V1 design system**: Tailwind CSS 4, Radix primitives, `--yy-*` tokens for light and dark mode, self-hosted fonts and the dot-sign brand. See [Design tokens](/design/tokens) and [Brand](/design/brand).
- **Redesigned screens** across the workspace, public pages, account and super-admin areas; the event dashboard regrouped into eight tabs with `?tab=` and `?sub=` deep links.
- **Publishing section**, `listedPublicly` for approval-required events, registration question settings and "show only if" logic. See [Events and websites](/features/events-and-websites).
- **Broadcast designs** (Classic, Minimal, Accent band, Photo header, Letter), a mandatory review step and a five-second undo.
- **Certificate builder** with up to 20 layers, and **badge printing** rebuilt with templates and stock presets. See [Feedback, certificates, reports](/features/feedback-certificates-reports).
- **Event short links** at `/{7-character code}`.
- **Account area**: Profile, Registrations, Organisations, Security, and a personal JSON export at `GET /api/exports/account`.
- **Live ticket tear** over Server-Sent Events (`GET /api/ticket/:token/events`) with Redis pub/sub. See [Realtime](/architecture/realtime).
- **Mobile API v1** (`/api/mobile/v1`) with hashed, rotating session tokens, an OpenAPI 3.1 contract and app-link files. Server Action logic moved into shared `lib/core/*`. See [Mobile API](/api/mobile-api) and [Mutation cores](/architecture/mutation-cores).
- **Operational alerts webhook** (Mattermost or Slack-compatible), **Send test email**, and `scripts/check-instance-secrets.mjs`. See [Super admin](/features/super-admin).
- New optional settings `GOOGLE_MOBILE_CLIENT_IDS`, `ANDROID_APP_SHA256_CERT_FINGERPRINTS` and `APPLE_APP_IDS`.
- **8 migrations**: `20261015000000_registration_question_settings`, `20261016000000_event_listed_publicly`, `20261017000000_broadcast_design`, `20261018000000_rsvp_user_index`, `20261019000000_event_short_code`, `20261020000000_mobile_sessions`, `20261021000000_ops_alert_webhook`, `20261021010000_realign_event_publication`.

#### Changed

- The interface follows the operating system colour mode when none is saved.
- **Saved SMTP replaces the `SMTP_*` environment as a whole**; panel settings are read from PostgreSQL on every send and sign-in. Blank environment values count as unset.
- Event dashboard tabs go from eleven to eight; old `?tab=details|registration|invites` links still work.
- API access moves to Organisation settings; deleting an organisation needs its exact name typed.
- Server Actions became thin wrappers over `lib/core/*`.
- Broadcast test sends use their own `broadcastTest` rate-limit bucket (20 an hour).

#### Fixed

- **Publish event** now sets the event Live and releases its page in one transaction; before, such events stayed 404. The `20261021010000_realign_event_publication` data migration repairs existing ones.
- Missing pages return a real HTTP 404 instead of a streamed 200.
- WebP dimension parsing, broadcast test-send links, and unreadable Google secrets no longer break pages.

#### Security

- Short links never reveal a hidden event's slug; mobile sessions store only SHA-256 digests and revoke on refresh-token reuse.
- Every super-admin page calls `requireSuperAdminMfa()` itself, enforced by a unit test.
- The personal data export is own-data only, allow-listed, rate limited (5 an hour) and audited.
- Alert webhook URL is write-only and encrypted; alert text is redacted. See [Auth and sessions](/architecture/auth-and-sessions).
- The staging Nginx example overwrites `X-Forwarded-For` instead of appending to it.

#### Removed

- MUI, Emotion and `date-fns`, Plausible analytics, the old icon and asset URLs, and the legacy dashboard components.

::: warning Upgrade notes for 1.0.0
- Run `npm run db:deploy` (or the Helm migration Job) before rolling out the image. `20261018000000_rsvp_user_index` briefly blocks RSVP writes while it builds, so use a quiet window on large installations.
- Before deploying run `node scripts/check-instance-secrets.mjs`; afterwards use **Send test email**. Re-enter the SMTP user and app password in the panel if a saved host relied on environment credentials.
- Configure the reverse proxy not to buffer `/api/ticket/:token/events` and to allow idle reads of at least 30 seconds (Nginx `proxy_buffering off`). See [Reverse proxy](/deploy/reverse-proxy).
- Missing pages now return 404, and the removed icon URLs 404: check monitors and crawlers.
- Keep `NEXT_PUBLIC_BASE_URL` on the public HTTPS address so emails carry images and links.
:::

### 0.2.0: 2026-04-22

Phase 2. Later releases to production `main` before 1.0.0 were not recorded upstream.

- **Added**: role-based access utilities, the organisation dashboard and event management panel, attendee management (search, approve, reject, promote), member management and organisation invites, `HIDDEN` status, the four privacy types, the RSVP status lifecycle, the shared RSVP core behind `POST /api/rsvp`, rate limiting, Discover and search, event and series invites, recurring series (RRULE), per-RSVP check-in tokens, the ticket page and the check-in station.
- **Changed**: email magic link replaced by an email and password Credentials provider alongside Google OAuth (JWT sessions); full events now waitlist new RSVPs instead of blocking them.
- **Removed**: the `nodemailer` dependency and the magic-link stub.

### 0.1.0: 2026-04-20

The Phase 1 foundation: Next.js 16 App Router, PostgreSQL with Prisma 6, Auth.js v5, the core domain models (`User`, `Organisation`, `Membership`, `Event`, `RSVP`), public organisation and event pages, an RSVP action with capacity checks, and Zod validation. Email delivery was a development stub. Recurring events, waitlists, invite-only flows, approvals, ticketing and analytics were out of scope.

## Changes to this wiki

Notable changes to this wiki itself, newest first. `git log` in the wiki repository is authoritative.

| Date | Commit | Change |
| --- | --- | --- |
| 2026-12-30 | (this update) | Documented whole-image covers (Yuyu PR #259): organisation page event rows show the cover at 16:7 without cropping, and the event-group page shows its cover as a 16:7 banner across the top instead of a small thumbnail, on [Event groups](/features/event-groups) and [UI patterns](/design/patterns#event-page-accent-theming) |
| 2026-12-30 | (this update) | Documented **Join online event** on the ticket and the meeting link kept off public answers (Yuyu PR #263): tickets and check-in, mobile API, structured data, feature list |
| 2026-12-30 | (this update) | Documented the hardening changes merged into Yuyu on 2026-12-29 and 2026-12-30: bearer links stored as is and backup encryption (Yuyu PR #244), broadcast private links, outbox mail deleted on anonymising and the outbox attempt limit (#245), the door station page, wrong-PIN limits, station undo window and offline replays (#246), account proofs, reset links and sign-in auditing (#247), permission tightening and `guests.removeData` (#248), group manage links, proposal and booking ownership, Universal Links, page caching and `security.txt` (#249), the runtime-only Server Actions key, hardened containers, staging roles, CodeQL and secret scanning, backups and Helm chart 0.3.1 (#250), and MCP OAuth redirects and registration limits, API credential failures, alerts webhook targets and bound AES-GCM values (#251). #252 changed tests only. Also corrected stale statements on the operations, auth, speakers, broadcasts, event groups and build overview pages |
| 2026-12-28 | (this update) | Documented the changes merged into Yuyu on 2026-12-28: Helm chart 0.3.0 and its NetworkPolicy (Yuyu PR #234), email change confirmation (#235), the hourly and daily sign-up and door registration limits (#236), more of the answer limits (#237), account and other email alternating with turns per owner (#238), what stops when a member loses access (#239) and ticket check-in codes with mobile contract 1.12.0 (#240), across the feature, architecture, API, deploy, guide and reference pages. Also corrected the mobile contract number on [Build overview](/build/overview) and [Client apps](/build/client-apps), and the Android offline-matching row on [Mobile apps](/build/mobile-apps) |
| 2026-12-28 | (this update) | Documented the limits on registration form questions and submitted answers (Yuyu PR #237) on [Registration & RSVP](/features/registration-and-rsvp). |
| 2026-12-27 | (this update) | Documented the badge designer for blank paper or pre-printed cards (Yuyu PR #233): stocks, background images, printer alignment and alignment on [Badges & bulk printing](/features/badges), with the check-in, feature list and security checklist pages. |
| 2026-12-26 | (this update) | Documented the 2027 roadmap release (Yuyu PR #231, `feat/roadmap-2027` into `main`): 24 new feature and API pages (privacy and email, programme and audience, door and organisation tools, machine API writes, integrations and the MCP server), organisation email templates (Yuyu #164) and the required-link check fix (#230), the shared architecture, reference, deploy and design pages, operations rows 27 to 66, the release digest, the feature list, the roadmap board and a library re-sync |
| 2026-12-25 | (this update) | Documented registration form counts for event group forms (Yuyu PR #180): [Analytics](/features/analytics#event-group-forms), [Event groups](/features/event-groups), the data model, background jobs, operations, permissions, reference and design pages, the release digest and the feature list |
| 2026-12-25 | `9f7d83f` | Added an agent guide (`AGENTS.md`, `CLAUDE.md`); Yuyu changes now update the wiki in the same piece of work |
| 2026-12-24 | `e265ca1` | Re-verified the wiki against Yuyu `0906edfe`: the analytics release (status history, door operations and Live now, registration form funnel, email reach, group page visits and group analytics, the organisation analytics workspace), the #158 and #161 fixes, six migrations, new Redis keys and the trigger grant |
| 2026-12-24 | `6899f56` | Re-verified the wiki against Yuyu `21952ef7`: a new [Analytics](/features/analytics) page (event, organisation, page visits, Adoption), registering children, event-group short links, the licence, mobile contract 1.6.0 and the other changes merged on 23 and 24 December |
| 2026-12-23 | `69eebc1` | Re-verified the get-started pages, guides, changelog and roadmap against Yuyu `b770fe66`: event groups, per-day check-in and the December 2026 security release |
| 2026-11-17 | `184be2e`, `ab1dc7a`, `82c216e`, `2f45f4b` | Deployed on Cloudflare as static assets and removed the GitHub Pages workflow |
| 2026-11-17 | `f707885` | Recorded the decisions made while building the wiki (`DECISIONS.md`) |
| 2026-11-17 | `ac6d2ca` | Added the changelog, feature list, roadmap, contributors and alpha app downloads |
| 2026-11-17 | `e926cf6` | Made wide tables scroll sideways |
| 2026-11-17 | `e33895d` | Fixed inaccuracies found by checking every page against the Yuyu source |
| 2026-11-17 | `196ff25` | Added the design system, deploy and build sections, the component library, search and the version card |
| 2026-11-06 | `f71125a` | Wrote the README for running, editing and hosting the wiki |
| 2026-11-06 | `e2985c7` | Added CI deployment to GitHub Pages |
| 2026-11-06 | `54e1adc` | Added reference pages |
| 2026-11-06 | `f5fc702` | Added how-to guides for common changes |
| 2026-11-06 | `e7e2251` | Added machine API, mobile API and webhook pages |
| 2026-11-06 | `e7c2ded` | Added feature module pages |
| 2026-11-06 | `a56c5dc` | Added architecture pages |
| 2026-11-06 | `620a399` | Added get-started pages |
| 2026-11-06 | `69d075a` | Scaffolded the VitePress project |
