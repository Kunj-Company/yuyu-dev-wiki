# Glossary

Domain and codebase terms you will meet in Yuyu, with the model, enum or file where each one lives. Where the UI name differs from the code name, both are given.

## Tenancy and people

| Term | Meaning | In code |
| --- | --- | --- |
| **Organisation** | The tenant. Owns events, series, assets, API clients and webhooks. Every dashboard check starts here | `Organisation` |
| **Membership** | A user's role in an organisation: `OWNER`, `ADMIN` or `MEMBER`, plus an optional custom role for a member | `Membership`, `MembershipRole` |
| **Organisation permission** | One entry of the permission catalogue, such as `events.manage` or `guests.email`. Every organisation-level check names one | `lib/permissionCatalogue.ts`, `hasOrgPermission` |
| **Custom role** | An owner-defined set of grantable catalogue permissions that a member holds on top of `org.view`. Never more than an admin | `OrganisationRole`, `Membership.customRoleId`, `lib/core/organisationRoles.ts` |
| **Co-organiser preset** | A saved set of event grants that fills in the co-organiser invite form. Grants never link back to it | `CollaboratorPreset` |
| **Collaborator / co-organiser** | A user with exact grants on one event or one series, without organisation-level rights | `EventCollaborator` |
| **Grant** | One `EventPermission` value: `EDIT_DETAILS`, `MANAGE_REGISTRATIONS`, `MANAGE_INVITATIONS`, `CHECK_IN`, `PUBLISH_AND_SCHEDULE`, `JUDGE`, `REVIEW_PROPOSALS`, `MANAGE_SPEAKERS`, `MANAGE_SPONSORS`, `MANAGE_VOLUNTEERS`. A grant never implies another; `events.manage` stands in for every grant and `guests.manage` for the guest grants | `EventPermission`, `ORG_PERMISSIONS_COVERING_GRANT` |
| **Judge-only** | A collaborator whose only grant is `JUDGE`. Sees only the judging workspace | `lib/eventAccess.ts` |
| **Reviewer-only** | A non-member whose only grants are isolated ones (`REVIEW_PROPOSALS`, perhaps with `JUDGE`). Sees only the proposal review pages and, if a judge, the judging workspace | `isReviewerOnly` in `lib/eventDashboard/capabilities.ts` |
| **Capabilities object** | Server-computed flags that decide which dashboard controls show. Visibility only: actions re-check | `eventCapabilities`, `seriesCapabilities` in `lib/eventDashboard/capabilities.ts` |
| **Super admin** | The single instance operator, identified by `SUPER_ADMIN_EMAIL` | `requireSuperAdmin`, `requireSuperAdminMfa` in `lib/permissions.ts` |
| **Step-up** | The fresh TOTP verification required for the super-admin area. The proof lasts 10 minutes | `app/super-admin-mfa/` |
| **sessionVersion** | Integer on `User`. Bumping it revokes every web and mobile session | `User.sessionVersion` |
| **Web session** | A server-side row per browser sign-in (digest only). Signing out deletes it. Ends after 14 idle days or 30 days | `Session`, `lib/webSession.ts` |
| **Known-device cookie** | A signed, HttpOnly cookie from a completed sign-in that lets that browser skip the account-wide sign-in limit. The mobile apps get the same as `deviceToken` (`X-Yuyu-Device-Token`, contract 1.6.0) | `lib/knownDevice.ts` |

## Events and websites

| Term | Meaning | In code |
| --- | --- | --- |
| **Event status** | `DRAFT`, `PUBLISHED`, `HIDDEN`, `CANCELLED`. The Publishing UI calls `PUBLISHED` **Live** and `HIDDEN` **Offline** | `EventStatus`, `components/event/PublishingSection.tsx` |
| **Released page** | The event website is visible (`EventPage.isPublished = true`). Always written together with `Event.status = PUBLISHED` | `EventPage`, `app/actions/event.ts` |
| **Privacy type** | `PUBLIC`, `HIDDEN_LINK`, `APPROVAL_REQUIRED`, `INVITE_ONLY` | `EventPrivacyType` |
| **Listed publicly** | Lets an approval-required event appear in discovery | `Event.listedPublicly` |
| **Series** | A recurring event defined by an RRULE (daily, weekly, monthly or yearly, with a bounded set of parts) | `EventSeries.recurrenceRule` |
| **Event group** | One-off events grouped under shared settings and questions, such as the days and workshops of a conference. Each event is a main entry or an activity | `EventGroup`, `Event.groupRole`, `lib/core/eventGroups.ts` |
| **Family** | A parent and the children they registered in the same form. A family is registered, promoted from the waitlist, approved and cancelled together, never split | `RSVP.guardianRsvpId`, `child:` attendee keys, `Pass.isChild`, `lib/familyUnits.ts` |
| **Pass** | One person's place in an event-group booking, with its own scan code. Its registrations are ordinary `RSVP` rows with `passId` | `PassBooking`, `Pass`, `lib/core/groupPasses.ts` |
| **Occurrence / instance** | One materialised date of a series | `EventInstance` |
| **Page visits** | Cookieless daily totals of views, visitors, phone views, short-link visits and sources for a live event's public page and programme. Nothing about a visitor is stored | `EventPageDailyStat`, `EventTrafficSource`, `lib/pageAnalytics/*` |
| **Page section** | A block of the event website: `HERO`, `ABOUT`, `HIGHLIGHTS`, `SCHEDULE`, `SPEAKERS`, `SPONSORS`, `VENUE`, `FAQ`, `RESOURCES`, `CREW` | `EventPageSectionType` |
| **Programme** | Sessions, tracks, rooms and speakers on the event website | `EventSession`, `EventScheduleTrack`, `EventSpeaker` |
| **Track / room** | A programme track. Yuyu treats it as the room, stage or stream, so `?room=` filters and room mode both work on tracks | `EventScheduleTrack` |
| **Personal agenda** | The sessions a guest starred, kept per registration | `AgendaItem`, `lib/core/agenda.ts` |
| **Now and next screen** | The read-only venue screen at `/:org/:event/now`; a **display link** (`/display/:token`) opens it for events that aren't public | `EventNowScreen`, `lib/nowScreen.ts` |
| **Call for speakers** | Public proposal collection with review and decisions. A proposal's `status` is what the speaker was told; `decision` is the organisers' unsent choice | `SpeakerCall`, `SpeakerProposal` |
| **Speaker portal** | A speaker's private page, reached by a link or **Account → Speaking** | `EventSpeaker.portalTokenHash`, `lib/core/speakerPortalPublic.ts` |
| **Share kit** | A speaker's or sponsor's ready-made image, post text and tracked link | `lib/shareKits.ts` |
| **Calendar feed** | A subscribable `.ics` address: organisation, programme or the private personal feed | `lib/calendarFeeds.ts`, `PersonalCalendarFeed` |
| **Follower** | An address that confirmed it wants an organisation's new-event announcements | `OrganisationFollower` |
| **Short link** | A seven-character code with at least one uppercase letter that redirects to a published, released event or a published event group. Events and groups share one namespace | `Event.shortCode`, `EventGroup.shortCode`, `lib/shortLinkResolve.ts` |
| **Embed** | The framable public event view at `/embed/...`, allowed only for `ALLOWED_EMBED_ORIGINS` | `app/embed/` |

## Registration

| Term | Meaning | In code |
| --- | --- | --- |
| **RSVP / registration** | One person's sign-up for an event or occurrence | `RSVP` |
| **RSVP status** | `CONFIRMED`, `WAITLISTED`, `PENDING_APPROVAL`, `REJECTED` | `RsvpStatus` |
| **attendeeKey** | The dedupe key: `user:<id>`, `guest:<normalised email>`, `pass:<passId>` for an event-group pass registration, `child:<parentRsvpId>:<n>` for a child, `sponsor:<sponsorId>:<email>` for a sponsor staff pass, or a random `walkin:` key for a walk-in without an email (CHECKs enforce the pass and sponsor shapes) | `RSVP.attendeeKey`, `lib/rsvpCore.ts` |
| **Registration mode** | `INDIVIDUAL` or `TEAM` | `RegistrationMode` |
| **Unit** | On a `TEAM` event, one team or one solo registration. Capacity counts units, not people | `docs/TEAMS.md` |
| **Solo policy** | `TEAMS_ONLY`, `SOLO_ALLOWED`, `SOLO_WITH_MATCHING` | `SoloPolicy` |
| **Seeker** | A solo registrant listed as *looking for a team* | `TeamSeekerProfile` |
| **Crew** | The organising team. Their confirmed tickets (`isCrew`) never count against capacity or receive attendance checks | `RSVP.isCrew`, `EventCrewMember` |
| **Speaker ticket** | A confirmed ticket for a programme speaker (`RSVP.speakerId`, key `speaker:<id>`). Like crew, it never takes a guest place, and the guest flows refuse to cancel or edit it | `lib/core/speakerTickets.ts`, `takesCapacity` |
| **Volunteer shift** | A time slot on the crew rota, with assignments, sign-ups and shift check-in | `CrewShift`, `CrewShiftAssignment`, `lib/core/crewShifts.ts` |
| **Staff pass** | A confirmed ticket a sponsor names for its booth staff. Never takes a place, never goes through guest flows | `RSVP.sponsorId`, `lib/core/sponsorStaff.ts` |
| **Issued ticket** | A crew ticket, sponsor staff pass or speaker ticket: outside capacity (`takesCapacity`) and managed only by organisers | `lib/registrationKinds.ts` |
| **Walk-in** | A person added at the door: by pass scan in an event group, or by name (**Add walk-in**) or the door registration QR outside one | `RSVP.isWalkIn`, `RSVP.registeredAtDoor`, `Event.entryMode` |
| **Door registration QR** | A link with a hashed key that lets guests register themselves at the venue | `EventDoorRegistration`, `lib/doorRegistrationKey.ts` |
| **Sponsor portal** | A sponsor's private page, reached by a hashed bearer link emailed to its contacts | `EventSponsorContact`, `/sponsor/:token` |
| **Lead** | A guest's own choice to share their name or email with a sponsor, from its booth code or their ticket | `SponsorLead`, `EventSponsor.boothCode` |
| **Attendance confirmation** | The organiser-sent "Are you still coming?" question, answered at `/attend/:token`. Never sent automatically | `AttendanceCheck`, `AttendanceResponse` |
| **Undo snapshot** | A short-lived server-side copy that lets an organiser undo an RSVP deletion | `RsvpDeletionUndo` |

## Check-in

| Term | Meaning | In code |
| --- | --- | --- |
| **Check-in token** (ticket token) | The opaque per-RSVP token in the guest's ticket link. A bearer capability. Not in the QR: tickets issued before check-in codes existed still hold it there, and check-in accepts it | `RSVP.checkInToken` |
| **Check-in code** | The value a ticket's QR, wallet barcode and badge hold (`yyp_t_` plus 27 characters). It only lets authorised staff check its holder in | `RSVP.scanCode`, `scannedTicketWhere` and `badgeQrValue` in `lib/core/passScan.ts` |
| **Check-in projection** | The single commit path for a check-in. It also publishes the live update | `commitCheckInProjection` in `lib/checkInMutations.ts` |
| **Check-in list** | A custom list beyond entry (swag, meals, workshops), each with its own records and history | `CheckInList`, `CheckInListRecord`, `CheckInListEvent` |
| **Session list / room mode** | A check-in list that follows one programme session (`CheckInList.sessionId`); room mode sends each scan to the session running in a room now, chosen on the server | `lib/core/sessionCheckIn.ts` |
| **Station** | A PIN-locked door check-in page for volunteers. It has no opening hours: it works whenever the organiser has set a PIN, and switches itself off 7 days after the event ends. One PIN entry unlocks a device for 24 hours, and a new PIN locks every device | `Event.checkInStationPinHash`, `lib/checkInStation.ts` |
| **Offline check-in** | Desk check-in that keeps working without a connection and syncs later | `lib/offline-checkin.client.ts` |
| **Shared badge design** | The event's badge layout on the server, used by every desk and the door station. Saved with a version check | `EventBadgeDesign`, `lib/core/badgeDesigns.ts` |
| **Print run** | A recorded bulk badge print of up to 5,000 badges, fetched in batches of 200 by the person who started it, for 24 hours | `BadgePrint`, `BadgePrintItem`, `lib/core/badgePrints.ts` |
| **Wallet pass** | A ticket or event-group pass in Apple Wallet or Google Wallet; live passes update themselves | `lib/wallet/`, `WalletPass` |
| **Tear** | The live-ticket animation: the stub tears away when the attendee is checked in, driven by the SSE stream | `components/ticket/LiveTicket.tsx`, `/api/ticket/:token/events` |

## Hackathon judging

| Term | Meaning | In code |
| --- | --- | --- |
| **Entrant** | The team or solo registration that owns a project | `docs/HACKATHON.md` |
| **Submission** | A project: `DRAFT`, `SUBMITTED`, `WITHDRAWN`, `DISQUALIFIED`. Only `SUBMITTED` projects can be scored or win | `Submission`, `SubmissionStatus` |
| **Rubric / criterion** | The scoring criteria. They can change only while judging is `NOT_STARTED` | `JudgingCriterion`, `JudgingStatus` |
| **Score normalisation** | `RAW` (plain mean) or `ZSCORE` (each judge's scores standardised first) | `ScoreNormalization` |
| **Award** | A named prize given to submitted projects | `EventAward`, `EventAwardWinner` |

## Email, jobs and integrations

| Term | Meaning | In code |
| --- | --- | --- |
| **Outbox** | The queue that every email goes through. Request paths never wait for SMTP | `OutboxMessage`, `lib/outbox.ts`, `lib/outboxWorker.ts` |
| **Kind** | The outbox message type, for example `rsvp-confirmation` or `attendance-check` | `OutboxMessage.kind` |
| **Bulk kind** | A kind sent to a whole audience. Claimed after transactional kinds | `BULK_OUTBOX_KINDS` |
| **Account email** | Password reset, email verification, collaborator invitations, the new address's confirmation link, the Keep my account link and the guests' data link. Its own class in the outbox: it alternates with all other email while both are waiting | `ACCOUNT_OUTBOX_KINDS` in `lib/outbox.ts` |
| **Sending rate** | Emails per minute for the whole instance (default 20), shared by every replica through Redis. Set in Super admin → Settings or `EMAIL_SEND_RATE_PER_MINUTE` | `InstanceSetting.emailSendRatePerMinute`, `lib/email/sendRate.ts` |
| **Delivery turn** | When the email, webhook or integration sync queue last served an organisation. Organisations take turns so one large send cannot hold up another's mail; for email, organisations with the same first owner share one turn | `DeliveryTurn`, `lib/deliveryTurn.ts` |
| **Capability email** | An outbox row carrying a raw bearer token. Deleted after delivery, expiry or terminal failure | `lib/outbox.ts` |
| **Heartbeat** | The worker's last start and success times, used to detect a stalled outbox | `OperationalHeartbeat` |
| **Broadcast** | An organiser email to a chosen set of registrations, delivered as one outbox message per recipient | `EventBroadcast`, `EventBroadcastDraft` |
| **Email category** | Whether a kind can be unsubscribed from: `essential` (never), `event_messages` (per event or organisation) or `org_announcements` (per organisation) | `OUTBOX_KIND_CATEGORIES` in `lib/email/categories.ts` |
| **Essential notice** | A broadcast the organiser marks as a cancellation or a change of date, time or venue. Delivered to everyone, opted out or not, without unsubscribe links | `EventBroadcast.essentialNotice` |
| **Email key** | HMAC-SHA256 of a normalised address under a subkey of `MFA_ENCRYPTION_KEY`. Opt-outs and bounce suppressions are stored under it, never the address | `lib/email/emailKey.ts` |
| **Unsubscribe token** | The encrypted, never-expiring `u1.` value in an email's unsubscribe links. The only credential the preferences page needs | `lib/email/unsubscribeToken.ts` |
| **Suppression** | No more non-essential mail to an address after a hard bounce, three soft bounces in seven days, a complaint (one organisation) or by hand | `EmailSuppression`, `lib/email/suppressions.ts` |
| **VERP** | A per-message envelope sender (`<local>+<outboxId>.<mac>@<domain>`) that lets a bounce report name the message it is about | `lib/email/verp.ts` |
| **Organisation email template** | An organisation's own layout or content for one email kind. Falls back to Yuyu's email on any failure | `OrganisationEmailTemplate`, `lib/emailTemplates/` |
| **Organisation webhook** | A signed HTTP callback for event activity, SSRF-checked | `WebhookEndpoint`, `WebhookDelivery`, `lib/webhooks/` |
| **Machine API** | `/api/v1`. Tenant-bound bearer credentials with explicit scopes; reads and idempotent writes | `ApiClient`, `ApiCredential`, `ApiClientScope` |
| **API-client actor** | A machine API client performing a core mutation: authorised by its organisation and a write scope, audited as `actorApiClientId` | `ApiClientActor`, `lib/core/actor.ts` |
| **Idempotency key** | The `Idempotency-Key` a machine API write (or `idempotencyKey` an MCP write tool) carries, so a retry replays the first answer instead of changing data twice | `ApiIdempotencyKey`, `lib/api/v1/idempotency.ts` |
| **MCP server** | `/api/mcp`, where AI assistants call tools that wrap the machine API for one organisation | `lib/mcp/`, `OrganisationMcpSettings` |
| **Tool group** | A set of MCP tools the owner allows, for example `registrations` or the "changes data" group `check_in_changes` | `MCP_TOOL_GROUPS` in `lib/mcp/tools.ts` |
| **Connected app** | An AI assistant a member connected through OAuth; it acts as that member in one organisation | `McpOAuthGrant`, `/account/connected-apps` |
| **Integration sync** | A copy of one event's registrations kept in a Google spreadsheet or Notion database | `IntegrationConnection`, `IntegrationSync`, `lib/integrations/` |
| **Resync** | Rewriting a sync's header and every row from Yuyu; also restarts a stopped sync | `IntegrationSync.resyncRequestedAt` |
| **Mobile API** | `/api/mobile/v1`. User-identity tokens for the Yuyu apps | `MobileSession`, `lib/mobile/` |
| **Core** | A mutation function shared by Server Actions, the mobile API and machine API writes | `lib/core/` |
| **Saved view** | Named filters on a paged dashboard list. Never an access grant | `SavedView`, `SavedViewSurface` |
| **Push device** | A browser or phone that turned notifications on, with its own muted categories. Its endpoint or token is encrypted | `PushSubscription`, `lib/core/push.ts` |
| **Push message** | One notification for one device, delivered by the push worker outside the email outbox | `PushMessage`, `lib/push/worker.ts` |

## Operations

| Term | Meaning | In code |
| --- | --- | --- |
| **Personal data registry** | Every Prisma model classified as personal or not, with what the export, account deletion, anonymising and retention do with it | `lib/personalData/registry.ts` |
| **Anonymised placeholder** | What anonymising writes in place of a person: the name "Deleted person" and an address `removed+<id>@anonymised.invalid` that never receives mail | `lib/personalData/placeholder.ts` |
| **Retention policy** | An organisation's opt-in choice to remove guests' details a set time after each event ends, after a 14-day notice to owners | `lib/retention/`, `RetentionState` |
| **Instance settings** | Database-stored SMTP, Google SSO, backup posture and alert webhook, managed in Super admin → Settings. Override the environment fallbacks | `InstanceSetting`, `lib/instanceSettings.ts` |
| **Ops alerts** | A redacted operational webhook (Mattermost or Slack-compatible) | `lib/opsAlerts.ts` |
| **Audit event** | A descriptive business or security record. Database triggers add a PII-free fallback record | `AuditEvent`, `recordAuditEvent` in `lib/audit.ts` |
| **Migrator** | The Docker target and Helm Job that run `prisma migrate deploy` separately from app startup. Production dependencies only, runs as uid 1000 | `Dockerfile`, `charts/yuyu/templates/migration-job.yaml` |
| **Client address** | The address per-address rate limits key on, read only from the part of a header a trusted proxy wrote (IPv6 grouped per /64) | `lib/clientIp.ts`, `TRUSTED_PROXY_IP_HEADER`, `TRUSTED_PROXY_HOPS` |
| **Trusted proxy hops** | With `X-Forwarded-For`, how many proxies append to it. Yuyu uses the entry that many places from the right | `TRUSTED_PROXY_HOPS` |
| **Secret rules** | The startup and preflight refusal of published, placeholder, predictable or reused secrets | `scripts/production-secret-rules.mjs` |
| **Strict database TLS** | `sslmode=require&sslaccept=strict` in `DATABASE_URL`, the only remote form production accepts | `scripts/database-tls-rules.mjs` |
| **CI test mode** | `CI=true` with `ALLOW_INSECURE_PRODUCTION_TESTS=1`. Relaxes TLS, HTTPS and secret checks for the automated tests of a production build only. `production:check` needs `--allow-insecure-test-mode` for it, and the server announces it at every start. A production server accepts it only on a GitHub Actions runner (`GITHUB_ACTIONS=true`) or with `ALLOW_INSECURE_PRODUCTION_TESTS_LOCALLY=1`; anywhere else it refuses to start | `scripts/transport-relaxations.mjs`, `lib/env.ts` |
| **Plaintext local services** | `ALLOW_PLAINTEXT_LOCAL_SERVICES=1`: lets backing services on loopback or a single-label host skip TLS, for single-host staging only | `scripts/transport-relaxations.mjs` |
| **Build SHA** | The commit an image was built from (`YUYU_BUILD_SHA`), shown as `X-Yuyu-Build` on the authenticated readiness probe | `lib/buildInfo.ts` |
| **Help centre** | In-app user guide at `/help`, written as MDX in `content/help/` | `lib/help/` |
| **Dot sign** | Yuyu's dot-grid brand mark | `components/brand/DotMark.tsx` |

## Further reading

- [Data model](/architecture/data-model), [Permissions](/architecture/permissions), [Codebase tour](/start/codebase-tour)
- [docs/PERMISSIONS.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/PERMISSIONS.md), [docs/TEAMS.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/TEAMS.md), [docs/HACKATHON.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/HACKATHON.md)
