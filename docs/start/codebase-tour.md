# Codebase tour

A map of the repository: what each top-level directory holds, where to look for a given kind of code, and the naming conventions to follow when you add files. Paths are relative to the repo root.

## Top level

```text
yuyu/
├── app/                  Next.js App Router: pages, layouts, Server Actions, route handlers
├── components/           UI grouped by product area; components/ui holds shared primitives
├── lib/                  Domain services, auth, permissions, validation, email, storage
│   ├── core/             Mutation cores shared by Server Actions and the mobile API
│   └── mobile/           Mobile API tokens, sessions, permissions, schemas, DTOs
├── prisma/               schema.prisma and ordered migrations
├── content/help/         In-app help centre: MDX articles, manifest.ts, screenshots.json
├── tests/                unit, integration, e2e, perf, help-screenshots, helpers
├── scripts/              Production checks, secret and database TLS rules, schema verify, migration order, backups, S3 migration, upload URL cleanup, brand assets
├── charts/yuyu/          Helm chart and migration job
├── docs/                 Handbook, plus the mobile OpenAPI contract and fixtures
├── public/               Brand assets, images, help screenshots
├── types/                next-auth.d.ts (Auth.js type augmentation)
├── proxy.ts              Next.js 16 proxy: rate limits, CSP nonce, method, path and Server Action origin checks
├── instrumentation.ts    Production env validation (exits on a refused configuration), ops alert forwarding, outbox worker start, super-admin authenticator warning
├── next.config.ts        Standalone output, headers, MDX, Server Actions config
├── Dockerfile            Stages: deps → migrator → builder → runner
├── docker-compose.yml    Local PostgreSQL 16 only (development, bound to 127.0.0.1)
├── compose.staging.yml   Isolated staging stack, not a production topology
├── local.sh              macOS Homebrew helper (start | stop | restart | status)
└── LICENSE               GNU AGPL v3.0 only (AGPL-3.0-only)
```

## `app/`

| Path | Contents |
| --- | --- |
| `app/(auth)/` | `/login`, `/reset-password`, `/verify-email` |
| `app/[orgSlug]/` | Public organisation page, and under `[eventSlug]/` the event page, `schedule`, `sessions`, `speakers`, `feedback` (with `feedback/certificate`, the emailed certificate link), `projects`, `results`, `check-in` (PIN station), `team` (join link), `now` (the "Now and next" screen), `call-for-speakers`. `i/` holds series instances and `g/[groupSlug]` the public event-group page |
| `app/account/` | Profile, `registrations`, `organisations`, `security`, `teams`, `submissions`, `speaking` (the speaker portal for a verified address) |
| `app/dashboard/` | Organisation dashboard: `(home)` (the landing page), `security`, and `[orgSlug]/` with `(overview)`, `analytics` (organisation analytics), `event/[eventId]`, `groups` (event groups), `members`, `series`, `settings`, plus `org/new` |
| `app/super-admin/` | Instance admin pages, including `settings/legal` for the privacy policy and terms. Every `page.tsx` calls `await requireSuperAdminMfa()` |
| `app/super-admin-mfa/` | The TOTP step-up prompt |
| `app/ticket/`, `team/`, `submit/`, `attend/`, `crew/`, `join/`, `pass/`, `display/`, `proposal/`, `speaker/`, `follow/confirm/` | Capability-link pages opened by bearer tokens (`display/` is the "Now and next" display link, `proposal/` a call-for-speakers proposal, `speaker/` the speaker portal, `follow/confirm/` a follow confirmation). `pass/` holds the event-group pass (`[viewToken]`), its manage page (`manage/[token]`) and **Print all passes** (`print/[tokens]`) |
| `app/embed/` | Framable public event card and RSVP |
| `app/help/` | Help centre routes rendering `content/help/` |
| `app/discover/`, `search/`, `about/`, `features/`, `privacy/`, `terms/` | Public marketing and discovery pages |
| `app/.well-known/` | `assetlinks.json` and `apple-app-site-association` for mobile app links, and `security.txt` (RFC 9116 contact, `SECURITY_CONTACT`) |
| `app/actions/` | Server Action modules, one per product area |
| `app/api/` | Route handlers (below) |

### `app/api/` route families

| Prefix | Purpose |
| --- | --- |
| `api/auth/` | Auth.js handlers |
| `api/rsvp`, `api/feedback`, `api/search`, `api/help` | Public JSON endpoints and the help search index. `api/feedback/certificate/claim` redeems an emailed certificate link |
| `api/ticket/[token]/{download,status,events}` | Ticket download, check-in state, SSE stream |
| `api/check-in/station` | PIN door station operations |
| `api/check-in/station/lists` | Check-in lists and room mode at the PIN door station |
| `api/calendar/*`, `api/ticket/[token]/calendar` | Calendar feeds and `.ics` downloads, reached through the proxy's rewrite of the public `.ics` addresses ([Calendar feeds](/features/calendar-feeds)) |
| `api/follow`, `api/follow/confirm` | Signed-out follow requests and confirmations |
| `api/now/[orgSlug]/[eventSlug]`, `api/display/[token]` | The "Now and next" screen's data |
| `api/share-kit/[kind]/[id]`, `api/ticket/[token]/share-card` | Share kit images |
| `api/session-resources/[resourceId]`, `api/events/[eventId]/speaker-slides/[resourceId]` | Speaker slides, public and for organisers |
| `api/exports/{account,events,orgs}` | Audited CSV and JSON exports, including the organisation analytics CSV (`api/exports/orgs/[orgSlug]/analytics`) |
| `api/reports/{event,instance}` | PDF reports |
| `api/uploads/[...key]` | Application-controlled asset delivery |
| `api/instance-logo/[file]` | The instance logo for emails and share images |
| `api/v1/` | [Machine API](/api/machine-api) |
| `api/mcp/`, `oauth/authorize`, `.well-known/oauth-*` | [MCP server](/api/mcp) and its OAuth endpoints |
| `api/integrations/{google-sheets,notion}` | OAuth start and callback routes for [integration syncs](/features/integrations) |
| `api/mobile/v1/` | [Mobile API](/api/mobile-api) |
| `api/health`, `api/health/db` | Liveness, and readiness behind `HEALTHCHECK_SECRET` |
| `api/internal/outbox` | Scheduler trigger behind `CRON_SECRET` |
| `api/client-errors` | Browser crash reports (same-origin only, body capped at 4 KiB, `204`) |
| `api/visits` | Cookieless page visit beacon (same-origin only, body capped at 2 KiB, always an empty `204`) |

## `lib/`

Business rules live here, not in components or actions.

| Module(s) | Role |
| --- | --- |
| `lib/core/*` | Mutation cores: check-in, check-in days, check-in lists, RSVP lifecycle/admin/cancel, teams, crew, judging, submissions, broadcasts, attendance check, programme, feedback settings, registration window, saved views, account profile and security, calendar feeds, followers, share kits, agenda, "Now and next", session check-in, call for speakers and speaker portal, custom roles (`organisationRoles`), walk-ins outside a group (`standaloneWalkIns`, `standaloneWalkInsDesk`), badges (`badgeDesigns`, `badgePrints`), wallet and push settings, volunteer shifts (`crewShifts`), the sponsor portal (`sponsorPortal`, `sponsorPortalPublic`, `sponsorStaff`, `sponsorLeads`, `sponsorReport`), events created, edited and published by people or API clients (`events`, with the actor in `actor.ts`), integrations and MCP (`integrations`, `googleSheetsConnect`, `notionIntegration`, `mcpSettings`, `mcpOAuth`, `mcpConnections`, `emailTemplateDrafts`), plus event groups (`eventGroups`, `groupPasses`, `passScan`, `passMainEntry`, `mainEntryNote`, `walkInEntry`, `walkInSettings`, `groupPersonalData`), and privacy and email (`accountDeletion`, `accountEmail`, `guestData`, `retention`, `emailPreferences`, `emailSuppressions`, `bounceMailboxReports`, `emailProviderEvents`) |
| `auth.ts`, `authAdapter.ts`, `credentialsAuth.ts`, `googleSignIn.ts`, `mfa.ts`, `reauth.ts`, `superAdminMfa.ts` | Authentication |
| `webSession.ts`, `sessionCookieName.ts`, `signOut.client.ts` | Server-side web sessions: each sign-in is a `Session` row (digest only), ended on sign-out. The cookie is `__Host-yuyu.session-token.v2` on HTTPS. Every sign-out goes through `signOut.client.ts`, which first clears saved offline rosters |
| `knownDevice.ts`, `mfaLockout.ts`, `superAdminPosture.ts` | Sign-in protection: the signed known-device cookie (and the mobile apps' `deviceToken`) that skips only the account-wide sign-in ceiling, the per-account pause after wrong two-step codes, and the warning when the super-admin has no authenticator |
| `permissionCatalogue.ts`, `organisationRoleRules.ts`, `memberRemoval.ts` | The organisation permission catalogue (every permission, the built-in role sets, which grants a permission covers) the custom role rules, and who may remove whom (see [Custom roles](/features/custom-roles)) |
| `permissions.ts`, `eventAccess.ts`, `dashboardGuards.ts`, `judgingAccess.ts`, `dashboardAttendeeScope.ts` | Authorisation and guards. `dashboardAttendeeScope.ts` decides which attendee data the dashboard home and organisation overview show each viewer |
| `memberInviteCleanup.ts`, `organisationInviteToken.ts`, `core/memberAccessCleanup.ts` | Membership: unused invites stop working when their creator loses the role, organisation invite links are stored as SHA-256 digests, and what a member set up (integration connections, webhook endpoints) stops when they lose the permission it needs ([Permissions](/architecture/permissions#when-a-member-loses-access)) |
| `zod/*`, `validators.ts`, `passwordPolicy.ts`, `nulCharacter.ts`, `phone.ts`, `phoneCountries.ts` | Zod schemas for boundary input. Import `z` from `@/lib/zod`, which refuses NUL characters; `phone.ts` is the shared phone rule |
| `rsvpCore.ts`, `rsvpCapacity.ts`, `eventPlaces.ts`, `teamUnits.ts`, `registrationFields.ts`, `registrationCutoff.ts`, `rsvpPublicResult.ts`, `transactionBusy.ts` | Registration engine. `eventPlaces.ts` holds shared place counting and waitlist promotion, `rsvpPublicResult.ts` the minimal public answer, and `transactionBusy.ts` turns a lock or pool timeout into "Registration is busy" |
| `eventGroupRules.ts`, `passTokens.ts`, `passPaths.ts`, `groupBookingPlaces.ts`, `guardianConsent.ts`, `activityOverlap.ts`, `walkInRules.ts`, `mainEntryNoteRules.ts`, `offlineBookingKey.ts` | Event groups and passes (`docs/EVENT_GROUPS.md`) |
| `childRegistration.ts`, `familyUnits.ts` | Parents registering their own children, and families moving as one unit |
| `judgingCache.ts` | Per-event cache of the organiser judging aggregates on large hackathons |
| `checkInMutations.ts`, `ticketCheckInEvents.ts`, `ticketStreamRegistry.ts`, `checkInStation.ts`, `stationPrivacy.ts`, `stationProofSignature.ts`, `checkInLists.ts`, `offline-checkin.client.ts` | Check-in and realtime. `ticketStreamRegistry.ts` caps open live ticket streams, and `stationPrivacy.ts` decides what the PIN station may show |
| `checkInDays.ts`, `checkInDayPicker.ts`, `checkInDayState.ts`, `dayCheckInSnapshot.ts` | Separate check-in for each day (`docs/DAILY_CHECK_IN.md`). `checkInDays.ts` is shared with the offline client |
| `sessionCheckIn.ts` | Session check-in rules: room windows (`pickRoomSession`), list names |
| `outbox.ts`, `outboxWorker.ts`, `deliveryTurn.ts`, `email/*`, `broadcastTemplate.ts`, `mailboxKey.ts` | Email. `deliveryTurn.ts` makes email and webhook deliveries take turns between organisations (for email, between owners first) and records which email class sent last, `email/sendRate.ts` paces sending, `email/personName.ts` decides whether a name is printed, and `mailboxKey.ts` keys per-mailbox sign-up limits |
| `emailTemplates/*` | Organisation email templates: catalogue, template language, sanitiser and placement checks, presets, rendering, and the generated tables of the agent reference (see [Organisation email templates](/features/email-templates)) |
| `email/categories.ts`, `email/emailKey.ts`, `email/unsubscribeToken.ts`, `email/unsubscribeLinks.ts`, `email/preferences.ts`, `email/suppressions.ts`, `email/bounce*.ts`, `email/verp.ts`, `email/messageReference.ts`, `email/providerEvents/*` | Email categories, unsubscribe and opt-outs, bounce and complaint handling (see [Email preferences](/features/email-preferences) and [Bounces and complaints](/features/email-bounces)) |
| `personalData/*`, `retention/*`, `guestData/rules.ts`, `accountLifecycleMail.ts`, `accountDataExport.ts` | Privacy: the personal data registry and its runners, retention policies, guests' data requests, account deletion and email change mail, the personal export (see [Personal data registry](/features/personal-data)) |
| `webhooks/*` | Emit, delivery, signature, secrets, URL safety, payloads |
| `api/v1/*` | Machine API credentials, scopes, handler, schemas, readers, writes and idempotency |
| `mcp/*` | MCP server: handler, tools, resources, settings, usage, OAuth |
| `integrations/*` | Integration sync framework, worker, and the Google Sheets and Notion adapters |
| `mobile/*`, `mobileAuth.ts` | Mobile API |
| `eventDashboard/*` | Server-side loaders and the capability object for the event dashboard, including the Analytics tab's loaders (`eventDashboard/analytics.ts`) |
| `orgAnalytics.ts`, `orgAnalyticsMetrics.ts`, `pageAnalytics/*`, `featureAdoption.ts` | Organisation analytics, cookieless page visit counting, and the super-admin Adoption page (see [Analytics](/features/analytics)) |
| `rateLimit.ts`, `redisOptions.ts`, `rateLimitIdentity.ts`, `clientIp.ts` | Rate limiting (Redis, in-memory fallback in development). `clientIp.ts` reads the client address from trusted proxy hops only and groups IPv6 by /64. `rateLimitIdentity.ts` lets `proxy.ts` limit a verified user or unlocked station instead of a shared venue address |
| `sameOriginGuard.ts`, `boundedBody.ts`, `reservedSlugs.ts` | Request guards: same-origin JSON for cookie route handlers, request bodies capped per route (`413`), and organisation slugs that would shadow a built-in route |
| `instanceSettings.ts`, `instanceConfigSecrets.ts`, `opsAlerts.ts`, `retention.ts`, `audit.ts`, `env.ts`, `buildInfo.ts`, `openSource.ts` | Operations and configuration. `buildInfo.ts` reports the `YUYU_BUILD_SHA` an image was built from; `openSource.ts` holds the repository links, the fixed developer docs address `DEVELOPER_DOCS_URL`, the author credit and `SOURCE_CODE_URL` parsing |
| `instanceBranding.ts`, `instanceBrandingSettings.ts`, `hostingCredit.ts`, `hostingCreditSettings.ts`, `privacyPolicy.ts`, `privacySettings.ts`, `legalPages.ts`, `legalMarkup.ts`, `termsOfUse.ts`, `termsSettings.ts` | Instance branding and home page, hosting credit, and the editable privacy policy and terms |
| `storage/index.ts`, `imageValidation.ts`, `uploadUrl.ts`, `uploadCleanup.ts`, `imageWork.ts`, `instanceLogoImage.ts`, `og/render.tsx` | Media. `uploadCleanup.ts` deletes replaced and unused uploads (a new image column must be added to `referencedUploadKeys`), and `imageWork.ts` limits heavy image work to two slots per process |
| `timeZone.ts`, `recurrence.ts`, `sqlTimestamp.ts`, `format/*` | Dates. Build `Intl` formatters through `format/intlCache.ts` |
| `structuredData.ts`, `calendarFeeds.ts`, `calendarInvite.ts`, `calendarPaths.ts`, `shareKits.ts`, `shareKitData.ts`, `agenda.ts`, `nowScreen.ts`, `followers/*`, `speakerCall.ts`, `proposalReview.ts`, `proposalDecisions.ts`, `speakerPortal.ts` | Pure rules behind the public programme and audience features: [structured data](/features/structured-data), [calendar feeds](/features/calendar-feeds), [share kits](/features/share-kits), [personal agenda](/features/personal-agenda), [Now and next](/features/now-and-next), [followers](/features/followers), [call for speakers](/features/call-for-speakers), [speaker portal](/features/speaker-portal) |
| `registrationKinds.ts`, `doorRegistrationKey.ts`, `badgeDesign.ts`, `badgePrint.ts`, `wallet/*`, `venueCoordinates.ts`, `push/*` | Door and day-of rules: issued tickets that take no place (`takesCapacity`, `isIssuedTicket`), the door registration QR, shared badge designs and print runs ([Badges](/features/badges)), Apple and Google Wallet passes and their live updates ([Wallet passes](/features/wallet-passes)), and web and app push ([Push notifications](/features/push-notifications)) |
| `crewShifts.ts`, `crewShiftEmails.ts`, `sponsorPortal.ts`, `sponsorStaff.ts`, `sponsorLeads.ts`, `sponsorReport.ts`, `sponsorBoothCode.ts`, `sponsorOutTarget.ts` | [Volunteer shifts](/features/volunteer-shifts) and the [sponsor portal](/features/sponsor-portal): rota rules, staff passes, leads, the report and the counted sponsor redirect |
| `help/*` | Help-centre access and content lookup |
| `db.ts` | The shared Prisma client |

## `components/`

Grouped by product area (`account`, `analytics` (the page visit beacon and card), `checkin`, `event-dashboard`, `event-groups`, `group-passes`, `legal`, `org-analytics`, `rsvp`, `super-admin`, `ticket`, `webhooks` and others). `components/chrome/` holds the site and app shell (header, footer, instance branding, hosting credit). Two directories are shared:

- `components/ui/`: labelled primitives built on Radix (`button`, `dialog`, `field`, `select`, `tabs`, `table`, `menu`, `color-picker`, ...). Use these instead of raw elements. See [Frontend](/architecture/frontend).
- `components/brand/`: the dot-sign brand (`DotMark`, `DotLockup`, `DotFace`, `DotIcon`, `DotLoader`).

`components/event-dashboard/` has one folder per dashboard tab: `overview`, `guests`, `event-page`, `emails`, `check-in`, `feedback`, `analytics`, `settings`, `judging`, `crew`, `views`, and `panels/` with each tab's panel. The event dashboard renders only the open tab: the tab bar navigates to `?tab=` (`lib/eventDashboard/tabs.ts`), and an unknown tab opens Overview.

## `tests/`

| Path | Runner | Naming |
| --- | --- | --- |
| `tests/unit/` | `npm run test:unit` (Vitest) | `*.test.ts` |
| `tests/integration/` | `npm run test:integration` | `*.db.test.ts`, needs `TEST_DATABASE_URL` |
| `tests/e2e/` | `npm run test:e2e` (Playwright) | `*.spec.ts` |
| `tests/perf/` | Its own Vitest config, `vitest.perf.config.mts` | `*.perf.ts`, `*.mts` |
| `tests/help-screenshots/` | `npm run help:screenshots` | `capture.spec.ts` |
| `tests/helpers/` | | `server-only.ts` stub aliased in Vitest |

See [Testing](/reference/testing).

## Where do I find...

| Looking for | Start at |
| --- | --- |
| A dashboard page | `app/dashboard/[orgSlug]/...`, then its loader in `lib/eventDashboard/` |
| What a button does | Its Server Action in `app/actions/<area>.ts`, then the core in `lib/core/` |
| A public JSON endpoint | `app/api/<name>/route.ts` |
| A mobile endpoint | `app/api/mobile/v1/` routes, `lib/mobile/`, and `docs/mobile-api.openapi.yaml` |
| A database field or constraint | `prisma/schema.prisma`, then the migration that added it |
| Request headers, CSP, global rate limits | `proxy.ts`, `next.config.ts` and `lib/rateLimitIdentity.ts` |
| Event groups and passes | `app/actions/event-groups.ts`, `app/actions/group-passes.ts`, `lib/core/eventGroups.ts`, `lib/core/groupPasses.ts`, `docs/EVENT_GROUPS.md` |
| An email template | `lib/email/` and the kind in `lib/outbox.ts` |
| Who may do what on an event | `lib/eventDashboard/capabilities.ts` and `docs/PERMISSIONS.md` |
| User-facing docs for a feature | `content/help/<section>/` |

## Naming conventions

| Thing | Convention | Example |
| --- | --- | --- |
| Server Action modules | kebab-case in `app/actions/` (exception: `shortLink.ts`) | `rsvp-lifecycle.ts`, `checkin-lists.ts` |
| `lib` modules | camelCase | `rsvpCore.ts`, `ticketCheckInEvents.ts` |
| Browser-only `lib` modules | `.client.ts` suffix | `offline-checkin.client.ts`, `reportClientError.client.ts` |
| Product components | PascalCase `.tsx` | `components/brand/DotMark.tsx` |
| `components/ui` primitives | kebab-case | `color-picker.tsx` |
| Imports | `@/` alias for the repo root (`tsconfig.json` `paths`) | `@/lib/permissions` |
| Migrations | `prisma/migrations/<YYYYMMDDHHMMSS>_<snake_name>/`, with a timestamp after the newest existing migration (CI checks the order) | `20270103000900_series_schedule_delay_occurrence` |
| Branches | `feat/<short-name>`, `fix/<short-name>` | see [Workflow](/start/workflow) |
| Spelling | British, matching the domain | `Organisation`, `organiser`, `programme` |

Server-only modules start with `import "server-only";` (for example `lib/emailVerification.ts`). Client components add `"use client"` only when they need browser state, effects, handlers or browser APIs.

## Further reading

- [AGENTS.md → Repository map](https://github.com/twilighty-abhi/yuyu/blob/main/AGENTS.md)
- [docs/ARCHITECTURE.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/ARCHITECTURE.md)
- [docs/ROUTES.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/ROUTES.md)
- [Architecture overview](/architecture/overview), [Mutation cores](/architecture/mutation-cores), [Data model](/architecture/data-model)

## About these docs

These docs were verified against [twilighty-abhi/yuyu](https://github.com/twilighty-abhi/yuyu/tree/0906edfe) at commit `0906edfe` (24 December 2026; earlier at `21952ef7` and `b770fe66`, and first at `b223291` in November). File paths on every page are relative to the repository root. Where the repository's own `docs/` handbook goes deeper, the page links to it, and `prisma/schema.prisma` is the authoritative source for the data model. The [component library](/library/index.html) is a snapshot of Yuyu's components from `46fb0b65`; no component changed between that commit and `0906edfe`, which changed only `CHANGELOG.md` and `README.md`.
