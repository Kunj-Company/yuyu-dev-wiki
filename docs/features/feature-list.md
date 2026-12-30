# What Yuyu can do

Yuyu is a free, self-hosted platform for creating, running and following up on **free** events. You run it on your own servers, keep your own data, and invite your own organisers. This page is a scannable list of what the product does today, on Yuyu's `main` branch. Each section links to the page that explains it in more depth. The authoritative list is Yuyu's [docs/FEATURES.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/FEATURES.md).

::: tip Free events only
Yuyu has no payments, ticket sales, refunds, advertising or third-party trackers. Registering for and attending an event is always free. See [What Yuyu does not do](#what-yuyu-does-not-do).
:::

## At a glance

| Area | In one line | Read more |
| --- | --- | --- |
| Events and websites | Publish events with their own website, programme and short links | [Events and websites](/features/events-and-websites) |
| Event groups | One page and one pass for the days and workshops of a conference | [EVENT_GROUPS.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/EVENT_GROUPS.md) |
| Registration | Custom forms, capacity, waitlist and approvals | [Registration and RSVP](/features/registration-and-rsvp) |
| Tickets and check-in | QR tickets, live, offline, per-day, session and fast-scan door check-in | [Tickets and check-in](/features/tickets-and-check-in), [Session check-in](/features/session-check-in) |
| At the door | Walk-ins for any event, shared badge designs and bulk printing, Apple and Google Wallet passes | [On-the-spot registration](/features/walk-ins), [Badges](/features/badges), [Wallet passes](/features/wallet-passes) |
| Programme and speakers | Personal agendas, a "Now and next" venue screen, a call for speakers and a speaker portal | [Personal agenda](/features/personal-agenda), [Call for speakers](/features/call-for-speakers), [Speaker portal](/features/speaker-portal) |
| Reaching people | Followers, calendar feeds, share kits and structured data for search engines | [Followers](/features/followers), [Calendar feeds](/features/calendar-feeds), [Share kits](/features/share-kits), [Structured data](/features/structured-data) |
| Teams | Team sign-up for hackathons and competitions | [Teams](/features/teams) |
| Hackathon judging | Submissions, rubric scoring, awards and results | [Hackathon judging](/features/hackathon-judging) |
| Event crew | Crew tickets that never take a guest's place, and volunteer shifts | [Crew](/features/crew), [Volunteer shifts](/features/volunteer-shifts) |
| Sponsors | A private sponsor portal with deliverables, staff passes, leads and a report | [Sponsor portal](/features/sponsor-portal) |
| Email | Transactional email, designed broadcasts and organisation email templates, one-click unsubscribe and bounce handling | [Email and broadcasts](/features/email-and-broadcasts), [Email templates](/features/email-templates), [Email preferences](/features/email-preferences), [Bounces](/features/email-bounces) |
| Push notifications | Browser and app notifications for guests and organisers | [Push notifications](/features/push-notifications) |
| Privacy | A personal data registry, self-service account deletion, guests' data requests and retention policies | [Personal data](/features/personal-data), [Account deletion](/features/account-deletion), [Retention policies](/features/retention-policies) |
| After the event | Feedback, certificates, reports and exports | [Feedback, certificates and reports](/features/feedback-certificates-reports) |
| Analytics | Event, group and organisation numbers, cookieless page visits, the registration form funnel and email reach | [Analytics](/features/analytics) |
| Storage and media | Private object storage and safe image handling | [Storage and media](/features/storage-and-media) |
| Organisations and permissions | A permission catalogue, custom roles, collaborators and exact grants | [Custom roles](/features/custom-roles), [Permissions](/architecture/permissions) |
| Accounts and security | Sign-in, two-step verification and audit trail | [Auth and sessions](/architecture/auth-and-sessions) |
| Integrations | Machine API with reads and writes, signed webhooks, Google Sheets and Notion sync, and a mobile API | [Machine API](/api/machine-api), [Webhooks](/api/webhooks), [Integrations](/features/integrations), [Mobile API](/api/mobile-api) |
| AI assistants | An MCP server for Claude, ChatGPT and other assistants, with OAuth sign-in | [MCP server](/api/mcp) |
| Self-hosting | Docker, Helm chart, backups and health checks | [Deploy overview](/deploy/overview) |
| Administration | Super-admin area, instance settings and alerts | [Super admin](/features/super-admin) |
| Branding and legal pages | Your own name, logo, home page, hosting credit, privacy policy and terms | [Branding and legal pages](/features/instance-branding-and-legal) |

## Events and event websites

- Four visibility modes: public, hidden link, invite-only and approval-required. Approval-required events can also be listed on Discover.
- Draft, Live and Offline states, plus cancelled events, with a clear Publishing section.
- Event cloning, slug changes and a three-step create dialog.
- An event dashboard with Overview, Guests, Event page, Emails, Check-in, Judging (for events that use it), Feedback, Analytics and Settings tabs. Only the open tab is loaded.
- Event websites with programme tracks, speakers, venues, sponsors, FAQs and resources. Links are checked again when the page renders, and the venue map sends Google only the site's address.
- Parallel programme tracks, with live schedule delays that cascade within the affected track and are absorbed by breaks.
- Custom accent colours and a cover photo editor (crop, rotate, adjust, preview).
- Short links (such as `/aB3x9Kq`) for events and event groups that follow slug changes and can be regenerated.
- An embeddable event card with in-frame registration, limited to origins you allow.
- Recurring event series, with a page and running order for each occurrence. Repeat rules are checked and bounded, occurrences keep their local time across daylight-saving changes, and a live delay applies only to the occurrence in progress.
- Private event and series email allowlists.
- Public discovery with search by title, tags and organisation name.
- schema.org structured data on event, session, event group, series date and organisation pages, only where the page may be indexed. Read more: [Structured data](/features/structured-data).
- **Add to calendar** (Google, Outlook, Microsoft 365, `.ics`) and subscribable calendar feeds for an organisation's events and an event's programme, plus a private personal feed of your registrations and starred sessions. Read more: [Calendar feeds](/features/calendar-feeds).
- **Follow** an organisation (double opt-in for people who are not signed in), and an organiser's once-per-event email to followers about a new public event. Read more: [Followers](/features/followers).
- Speaker, sponsor and guest **share kits**: images in three sizes, post text and tracked links. Read more: [Share kits](/features/share-kits).
- An installable web app named "Yuyu" that opens the dashboard.

Read more: [Events and websites](/features/events-and-websites).

## Programme and speakers

- A **personal agenda**: guests star sessions (signed in, by ticket or in the browser), see **My agenda** at live times with clash warnings, and organisers see star counts. Read more: [Personal agenda](/features/personal-agenda).
- A read-only **Now and next** screen for venue TVs, with live delays, track and room filters, a notice and display links for events that aren't public. Read more: [Now and next screen](/features/now-and-next).
- A **call for speakers**: formats, questions and a public proposal form; reviews with scores and a reviewer-only grant; private decisions sent together; confirmed speakers become draft speakers for the schedule. Read more: [Call for speakers](/features/call-for-speakers).
- A **speaker portal**: private links, profile changes (live or approved), session confirmation, PDF slides shown with the session, private questions, and confirmed speakers' tickets outside capacity. Read more: [Speaker portal](/features/speaker-portal).

## Event groups

- Put several one-off events into a group, such as the days and workshops of a conference. Each event is a **Main entry** or an **Activity** and keeps its own places, waitlist, guest list and check-in.
- A form-first public group page where one registration covers several events, with group questions asked of each person or once per booking, and guardian details and consent for minors when the group asks.
- Parents can register their own children in the same form (when the organiser allows it, up to 10), each with their own pass, events and age. A booking is never split across a full event. The older **Me and others** bookings keep working, but new ones are no longer offered.
- One pass per person, with one QR code for every event in the group, a read-only pass page, a manage page to add or cancel events, a lost-pass form and **Print all passes**.
- Optional rules: activities need a main entry on the same day, a "Not checked in at main entry today" note at activities, and warnings for overlapping activities.
- Walk-in entry for grouped events: registration only, walk-in only, or both, with places held for walk-ins and an audited capacity override.
- **Check in all** for a whole booking at the desk, the PIN door station and offline.
- Publishing and unpublishing a group, a cover image, an accent colour, and a QR code poster for the group page.
- **Remove personal details** after a group has ended: minor flags, guardian details, consent records and group answers are deleted, while names, registrations and check-ins stay.

Read more: Yuyu's [docs/EVENT_GROUPS.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/EVENT_GROUPS.md).

## Registration, RSVP, waitlist and approval

- Guest registration by name and email, and registration for signed-in users.
- One registration per person per event, even across an account and a guest email. A guest's ticket is sent only by email, and the form answers the same for every address.
- Custom registration questions: text, long text, email, phone, select, multi-select, radio, checkbox, number and date, with "show only if" logic, up to 300 questions per form. Phone questions have a searchable country-code picker and accept numbers from any country.
- Parents can register their own children in the same form when the organiser allows it. Each child gets their own ticket, and a family is never split across the last places or on the waitlist.
- Capacity limits with automatic waitlisting and waitlist promotion.
- Approval-required sign-ups with approve, decline and re-accept.
- Confirmation emails with an `.ics` calendar invitation.
- An "Are you still coming?" attendance confirmation with reminders, and an optional switch that frees the place when a guest says No.
- Invitations to invite-only events.
- Short-lived undo when a registration is removed.
- Saved views and filtered CSV exports on long guest lists, with server-side paging for events with thousands of registrations.
- Sign-up limits that suit busy venue networks (100 a minute per address) while limiting each mailbox (10 a minute) and guest sign-ups per client address (1,000 a day).

Read more: [Registration and RSVP](/features/registration-and-rsvp).

## Tickets and check-in

- QR tickets that the attendee can view, print or download. The QR holds a separate check-in code, not the ticket link, so a photographed or printed QR only lets door staff check its holder in.
- A live ticket that tears off its QR stub on the attendee's phone the moment they are checked in.
- **Join online event** on a confirmed guest's ticket for an online event. The meeting link is never shown on the public event page or in public listings.
- Check-in by scanning, typing a code or searching, with undo.
- **Separate check-in for each day** of an event that runs on 2 to 31 days, with its own counts, undo and history per day.
- **Fast scan mode**: each scan checks in straight away, with a large colour-coded result, sound and vibration, a live count and **Undo last scan**.
- Offline-capable door desk that keeps a roster in the browser (hashes, not ticket tokens) and syncs later.
- PIN-locked door stations for volunteers who do not have a Yuyu account. They work at any time from setup until 7 days after the event ends, lock out new devices after repeated wrong PINs (devices that opened the station before and signed-in check-in staff keep their own allowance), undo only check-ins a station made in the last 10 minutes, and never show ticket links or full email addresses.
- Custom check-in lists beyond venue entry, such as swag, meals or workshops.
- **Session check-in**: a check-in list for each programme session, kept in step with the programme, a room mode that picks the session running now, door-station and app access, and session attendance in Analytics. Read more: [Session check-in](/features/session-check-in).
- **On-the-spot registration** for one-off events as well as grouped ones: walk-in entry modes, places held for the door, **Ask at the door** questions, **Add walk-in** at the desk, the door station and the app, and a door registration QR. Read more: [On-the-spot registration](/features/walk-ins).
- Badge printing with a quick print sheet, on blank paper or pre-printed cards (with a photo of the card as a placement guide, or background artwork on blank badges), three templates and stock-sized presets, a printer alignment offset, a badge design shared by every desk, and bulk print runs of up to 5,000 badges on A4 or Letter sheets. Read more: [Badges](/features/badges).
- **Apple and Google Wallet passes** for tickets and event-group passes, kept up to date when the event changes. Read more: [Wallet passes](/features/wallet-passes).
- An immutable history of online and offline check-in actions.

Read more: [Tickets and check-in](/features/tickets-and-check-in).

## Teams

- Team registration for hackathons and competitions, where a team counts as one place.
- Join links and a team page.
- "Looking for a team" matching for solo attendees.
- Team approval and review by organisers.

Read more: [Teams](/features/teams).

## Hackathon judging and results

- Project submissions from teams and solo registrants. Entries lock when judging opens.
- Rubric judging by invited judges, with a dedicated judge-only workspace and conflicts of interest that cover guest registrations.
- Automatic judge assignment.
- A cached ranking and progress view, so the Judging tab stays fast on large hackathons.
- Awards, a public results page and a searchable project gallery.

Read more: [Hackathon judging](/features/hackathon-judging).

## Event crew

- A crew list with crew tickets that never take a guest's place.
- A crew sign-up link.
- Food preferences for catering.
- An optional Crew section on the public event page.
- **Volunteer shifts**: a shift board with coverage, clash warnings, meals and hours, crew sign-up from their ticket, shift check-in at the desk, shift emails, an hours CSV and a **Volunteers** co-organiser grant. Read more: [Volunteer shifts](/features/volunteer-shifts).

Read more: [Crew](/features/crew).

## Sponsors

- A private **sponsor portal** for each sponsor's contacts: profile changes that wait for approval, a deliverables checklist with private file uploads, and a share kit.
- **Staff passes**: confirmed booth-staff tickets outside capacity, limited per sponsor.
- **Leads**: guests choose to share their name or email from a booth QR code or their ticket, with a leads list and CSV in the portal.
- A **sponsor report**: section views, counted website clicks, booth scans, leads and share-link visits, optionally shown in the portal.
- A **Sponsors** co-organiser grant.

Read more: [Sponsor portal](/features/sponsor-portal).

## Email and broadcasts

- Transactional email (confirmations, lifecycle messages, invitations, password resets) queued through a durable outbox.
- Account email and other email alternate, and other email takes fair turns between owners and their organisations, so one owner's large send never delays another's.
- A configurable sending rate (1 to 600 a minute, default 20) shared by every replica, over one SMTP login per pass.
- Busy public events spread guest confirmations past 300 an hour, never later than 30 minutes before the start.
- Queued email follows a corrected address, and names that look like links are left out of emails.
- Broadcasts to selected groups of registrations, filtered by status and by who did or did not check in, sent at most once even if the send is repeated.
- Five email designs and starter templates.
- A review step and a five-second undo before a broadcast sends.
- Delivery counts for each broadcast (delivered, failed, skipped, still sending), and campaign tags on its event page and programme links so its visits and sign-ups are counted. Ticket and feedback links are never tagged, and there is no open tracking.
- Autosaved drafts that survive a reload or another device.
- **Organisation email templates**: one layout and the content and subject of each organisation email, with presets, a live preview and test sends. Every save and send checks where each value lands, a kind's required link must be shown, and anything that fails sends Yuyu's built-in email. An agent reference and a command-line check help AI agents draft templates. Read more: [Organisation email templates](/features/email-templates).
- **One-click unsubscribe** (`List-Unsubscribe`) and an email preferences page without sign-in for broadcasts, invitations, attendance questions and results; essential mail (tickets, account mail) always arrives, and organisers see who unsubscribed. Read more: [Email preferences](/features/email-preferences).
- **Bounce and complaint handling**: hard and soft bounces from the mail server, an optional bounce mailbox, signed webhooks from Amazon SES, Postmark, SendGrid, Mailgun and Brevo, suppressions, daily rates and alerts. Read more: [Bounces and complaints](/features/email-bounces).

Read more: [Email and broadcasts](/features/email-and-broadcasts).

## Push notifications

- Browser notifications (web push) for signed-in people and for guests from their ticket page, with categories per device.
- Notifications in the Yuyu Android and iOS apps through Firebase Cloud Messaging and APNs.
- Pushed when you're in, when an event is cancelled or moved, when a starred session moves or runs late, when an organiser sends a push to chosen guests, and an hourly digest of approvals waiting.
- Off until the super-admin sets up each channel.

Read more: [Push notifications](/features/push-notifications).

## Privacy and personal data

- A **personal data registry** that classifies every database table and drives the personal export, account deletion, anonymising and retention; a test fails when a new table is not classified. Read more: [Personal data registry](/features/personal-data).
- **Self-service account deletion** with a 7-day grace period and a **Keep my account** link, and support-started deletion from the super-admin area. Read more: [Account deletion](/features/account-deletion).
- **Account email change** confirmed with the link sent to the new address while signed in to the account that asked, with a notice to the old one.
- **Your registrations** (`/my-data`) for guests without an account: an emailed link to cancel registrations or remove their details from past events.
- **Retention policies**: owners choose when guests' personal details are removed after each event, with a shorter period per event, an instance maximum, audit log retention and a 14-day notice to owners. Read more: [Retention policies](/features/retention-policies).

## Feedback, certificates and reports

- Per-event feedback forms with templates, custom questions and an open or closed state, open to the event's own audience and to each guest's personal feedback link.
- Anonymous feedback by default. With certificates on, a guest's personal link or signed-in account issues the certificate at once, and a typed email gets a claim link in the registration's own inbox.
- An option to give certificates only to guests who checked in.
- Certificates built from text and image layers on your own artwork, issued as downloadable images rendered at A4 print size.
- Response reporting with CSV export. CSV cells are protected against spreadsheet formulas.
- A post-event PDF report, with per-day check-in counts for per-day events.
- An attendee CSV for organisers with the right permission.

Read more: [Feedback, certificates and reports](/features/feedback-certificates-reports).

## Analytics

All analytics are counted in Yuyu's own database, with no outside analytics service.

- An event **Analytics** tab with key numbers, a registration funnel and the sign-up timeline, plus, when there is something to show:
  - a day-and-hour heatmap of sign-ups, how far ahead people sign up, and a labelled estimate of when the event fills
  - for owners and admins, a comparison with the organisation's previous and usual events
  - check-ins per time window and how people got in, **How the door ran** (busiest minute, check-ins per minute, desk, app, station or offline, and for owners and admins who checked people in), and a **Live now** card during the event
  - check-in list progress, attendance replies against the door (with reply rate and reply time), team counts, and counts for the form's choice questions
  - cancellations by reason and timing, waitlist promotions and approval times, and no-shows, from a registration status history the database records
  - page visits, the reach of the event's emails (delivered, failed, skipped, and visits and sign-ups from their links), and the registration form funnel: opened, started, left without registering, and the question where people stopped
- A response rate, responses per day and choice-question counts on the Feedback tab.
- **How each date went** on a recurring series: going, waitlist, checked in, turnout and how far ahead people signed up.
- **How the group is going** on an event group: bookings, passes, walk-ins, a pass-to-activity funnel, people per booking, children and ages, each event's uptake, and check-ins per day, plus the group page's visits and the bookings each source brought, and the group registration form funnel: opened, started, new bookings, already registered, refusals and the question where people stopped (each booking counted once, every child's part as one **Children** entry).
- An organisation **Analytics** workspace for owners and admins:
  - custom periods and time zone, read as events held in the period or activity in it, compared with the previous period or last year
  - event and people filters (tags, format, privacy, kind, group, team, audience size, accounts or guests, children, walk-ins, crew, new or returning)
  - Overview, Audience, Timing, Events and Page visits tabs, built-in views, a copyable link, and an audited CSV
- Page visit counts for live event pages, programmes, speaker and session pages and event group pages, without cookies: views, daily visitors, phone share, short-link visits, where visits came from (referring site or utm values) and how many signed up or booked during a visit. Do Not Track and Global Privacy Control are honoured, and the super-admin can turn counting off.
- Session attendance, followers, sign-ups from speaker and sponsor share links, speaker tickets in the audience mix, and a report for each sponsor.
- Counts only: no analytics view shows guests' names, emails or typed answers, and small groups of people are shown as "fewer than 5".

Read more: [Analytics](/features/analytics).

## Storage and media

- Uploaded images (covers, logos, speaker photos, certificate artwork, profile pictures, the instance logo) are validated and re-encoded to WebP. The original upload is not kept.
- Image processing that is bounded per server process, so large uploads cannot slow everything else down.
- Private S3-compatible object storage.
- Unused images are deleted: when replaced, by an hourly sweep, and when an organisation is deleted.
- A script to move database-stored assets to S3, and one to clear image URLs saved in an old, unsafe shape.
- An instance storage breakdown in the super-admin area.

Read more: [Storage and media](/features/storage-and-media).

## Organisations, roles and permissions

- Multiple organisations per user, each the boundary for its own events and data.
- Owner, admin and member roles, with protection for the last owner.
- Expiring, revocable invitation links for organisation members, stored only as hashes and shown once.
- A **permission catalogue**: every organisation-level check names a permission such as `events.manage` or `guests.email`, and the built-in roles are sets of them.
- **Custom roles** that the owner defines for members, never reaching more than an admin, with change previews, archiving and invite links that carry a role. Read more: [Custom roles](/features/custom-roles).
- Event collaborators (co-organisers) with exact grants: edit details, manage registrations, manage invitations, check in, publish and schedule, judge, review proposals, speakers, sponsors and volunteers. Saved **co-organiser presets** fill in the invite form.
- Access follows membership: removing or demoting a member ends the invites and co-organiser grants that depended on them, disconnects the integration accounts they connected, pauses the webhooks they created, and lists the co-organisers they added for review.
- A dashboard home that shows attendees only to people allowed to see them.
- Organisation profile, logo and slug management, and organisation deletion with a typed confirmation.
- Audited administrative changes.

Read more: [Permissions](/architecture/permissions).

## Accounts, sign-in and security

- Email and password sign-in with inbox verification (which asks for the account password), and optional Google sign-in that links only to the matching account.
- Authenticator-app two-step verification with recovery codes that can be replaced, and a pause after repeated wrong codes.
- Browsers and up-to-date mobile apps that signed in before keep signing in while an account is under a distributed guessing attempt (known-device cookie and device token).
- Password reset, signing out that ends the session on the server, and "sign out everywhere".
- An account area for your registrations, certificates, organisations, security activity, email preferences, notifications, connected AI assistants, speaking (for programme speakers) and a personal data export, plus changing your email address and deleting your account.
- Rate limiting per trusted client address (IPv6 per /64), origin checks on Server Actions, content security policy nonces, audit events and private object storage.
- Light and dark modes with accessible defaults.

Read more: [Auth and sessions](/architecture/auth-and-sessions) and the [Security checklist](/reference/security-checklist).

## Machine API and webhooks

- A tenant-bound machine API under `/api/v1` with scoped bearer credentials: events, series, programme, teams and feedback totals; registrations with opt-in contact details and answers; a check-in change feed; and writes (register, approve, reject, promote, cancel, check in and undo, create, edit and publish draft events) through the same rules as the dashboard, with `Idempotency-Key` retries and an OpenAPI contract.
- Scopes that reach personal data or change data are granted only by the organisation owner.
- Credentials shown once, revocable, optionally expiring, and rotatable without downtime.
- Signed organisation webhooks (up to 10 endpoints per organisation) for registrations, status changes, check-ins, publish and cancel, and feedback, delivered in fair turns between organisations.
- Reveal-once signing secrets, secret rotation, test sends, a delivery log with redelivery, automatic retries and auto-disable.
- Webhook payloads carry names and statuses only.

Read more: [Machine API](/api/machine-api) and [Webhooks](/api/webhooks).

## Integrations and AI assistants

- **Google Sheets and Notion sync**: copy an event's registrations, with the columns you tick, into a spreadsheet or a Notion database, kept up to date by a background worker with shared quotas and retries. Read more: [Integrations](/features/integrations).
- An **MCP server** at `/api/mcp`, off until the owner turns it on, so AI assistants can read an organisation's events, registrations and check-ins. With a machine API credential, tool groups the owner ticks and write scopes the owner grants, an assistant can also create and publish events, change registrations, check people in and save email template drafts for a member to review.
- **OAuth sign-in for hosted assistants** (read tools only): an assistant gets only what the member who connected it may do, and **Account → Connected apps** disconnects it. Read more: [MCP server](/api/mcp).

## Mobile API and apps

- A mobile API under `/api/mobile/v1` for the Yuyu Android and iOS apps (contract 1.12.0).
- Attendee features: sign-in, your tickets and team, discovery and registration, with a link to the group page for grouped events.
- Attendee extras: following organisations, the personal agenda and push notifications in the apps.
- Organiser day-of work: check-in (per day, with pass scanning and the main-entry note), check-in lists and room mode, **Add walk-in**, guest and team approval, broadcasts and the live programme.
- A judge's scoring workspace.

Read more: [Mobile API](/api/mobile-api) and [Mobile apps](/build/mobile-apps).

## Self-hosting and operations

- A standalone multi-stage Docker build on a pinned base image, and a Helm chart (0.3.1) with a read-only root filesystem, a NetworkPolicy by default, and a read-only migration Job under its own ServiceAccount.
- Database backup and restore scripts, with optional age encryption and copy to a private backup bucket.
- Separate migration step before rolling out a new image.
- Readiness and health endpoints. The build commit is shown only to operators.
- Production checks that refuse weak secrets and unverified database TLS. A refused configuration lists every problem and stops the server instead of leaving it answering errors.
- Redis-backed live check-in updates and a shared email sending budget across more than one replica.
- An optional operational alerts webhook (Mattermost or Slack compatible) for server errors, sign-in and email failures, locked door stations and restarts.
- An in-app help centre at `/help` with search and screenshots.

Read more: [Deploy overview](/deploy/overview), [Docker](/deploy/docker), [Kubernetes](/deploy/kubernetes) and [Operations](/deploy/operations).

## Administration

- A separate super-admin area, restricted to a configured email and protected by a two-step verification step-up tied to the current sign-in. A warning appears when that account has no authenticator.
- Instance settings for SMTP (with a test email and a sending rate), Google sign-in and backup posture, applied on every replica without a restart. Changing the mail server or Google client needs the secret again.
- A control to disable new account creation while keeping existing sign-ins.
- Retry for recently failed email.
- Read-only insights on activity, email and security, and the running build commit on the Monitoring page.
- An **Adoption** page showing how many organisations use each feature, active organisers and app users, counted from existing data.
- A switch to turn page visit and registration form counting off.
- An **Email** page with bounce and complaint rates, address lookup and suppressions, alert thresholds, the bounce mailbox and provider webhooks.
- A **Deletions** page and support-started account deletion, and instance retention limits.
- Instance settings for Apple and Google Wallet, push notifications (web, Android and iOS), Google Sheets sync and the Notion app, all write-only for secrets.

Read more: [Super admin](/features/super-admin).

## Branding and legal pages

- An instance name, uploaded logo and home page path, with a small "Powered by Yuyu" credit.
- A hosting credit that can be hidden or name another provider.
- A **Source code** link on every public page and the dashboard, pointing at `SOURCE_CODE_URL` or the official repository. Yuyu is licensed under AGPL-3.0-only.
- A **Developer docs** link in the site footer and the dashboard account menu, and on About and the help centre's developer articles, to this wiki at https://yuyu-wiki.hi-480.workers.dev/, the same on every instance.
- Privacy page settings: operator name, privacy contact and a children's section for event groups.
- Editable privacy policy and terms of use in a small, safe Markdown subset, with preview and reset.

Read more: [Branding and legal pages](/features/instance-branding-and-legal).

## What Yuyu does not do

The Yuyu repository states these limits explicitly:

- No paid events, ticket sales, payments, refunds or event revenue.
- No advertising or third-party trackers.
- Backup settings in the super-admin area are display-only. They do not run, retain or restore backups. Use the backup scripts or your database provider.
- Running more than one replica needs a shared `REDIS_URL` for live check-in.
