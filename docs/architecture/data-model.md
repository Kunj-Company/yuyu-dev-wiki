# Data model

Yuyu's data lives in PostgreSQL, described by `prisma/schema.prisma` (138 models) and an ordered set of hand-reviewed migrations in `prisma/migrations/`. The schema file is authoritative for fields, relations and cascades, so don't infer them from a component. The migrations add what Prisma cannot express: CHECK constraints, partial unique indexes and audit triggers. These database rules are the last integrity layer under the application's own checks, so a buggy or bypassed code path still cannot write a malformed row.

## Key files

| Path | Role |
| --- | --- |
| `prisma/schema.prisma` | Models, enums, relations, cascades, indexes |
| `prisma/migrations/<timestamp>_<name>/migration.sql` | Ordered production migrations, including constraints and triggers Prisma cannot model |
| `lib/db.ts` | The shared `prisma` client |
| `lib/sqlTimestamp.ts` | `sqlUtcTimestamp(date)` and `SQL_UTC_NOW` for raw SQL timestamps |
| `scripts/verify-production-schema.mjs` | `npm run db:verify`: checks a live database's columns, constraints, indexes and triggers |
| `tests/integration/schema-invariants.db.test.ts` | Proves the database rejects invalid rows |
| `tests/unit/migration-safety.test.ts` | Pins ordering and content of risky migrations |

## How it works

### Model map

| Area | Models |
| --- | --- |
| Identity | `User`, `Account`, `Session` (server-side web sessions), `VerificationToken`, `MobileSession`, `MobileRefreshTokenHistory` |
| Tenancy | `Organisation`, `Membership`, `OrganisationInvite`, `EventCollaborator`, `EventCollaboratorInvite`, `OrganisationRole` (custom roles), `CollaboratorPreset` (saved co-organiser grants). See [Custom roles](/features/custom-roles) |
| Machine access | `ApiClient`, `ApiClientScope`, `ApiCredential`, `ApiIdempotencyKey` (stored write answers, [Machine API](/api/machine-api#idempotency)) |
| AI assistants (MCP) | `OrganisationMcpSettings`, `McpUsageDay`, `McpOAuthClient`, `McpOAuthAuthorizationCode`, `McpOAuthGrant`, `McpOAuthRefreshTokenHistory`. See [MCP server](/api/mcp#data-model) |
| Integrations | `IntegrationConnection`, `IntegrationSync`, `IntegrationSyncRow`, `IntegrationQuotaWindow`. See [Integrations](/features/integrations#data-model) |
| Events and series | `Event`, `EventInvite`, `EventSeries`, `SeriesInvite`, `EventInstance`, `EventScheduleItem` |
| Event website | `EventPage`, `EventPageSection`, `EventHighlight`, `EventVenue`, `EventVenueRoom`, `EventScheduleTrack`, `EventSession`, `EventSpeaker`, `EventSessionSpeaker`, `EventSponsor`, `EventFaq`, `EventResource` |
| Registration | `RSVP`, `EventRegistrationForm`, `EventRegistrationField`, `RsvpAnswer`, `RsvpDeletionUndo` |
| Event groups and passes | `EventGroup`, `EventGroupField`, `PassBooking`, `Pass`, `PassAnswer` |
| Teams and crew | `Team`, `TeamSeekerProfile`, `TeamJoinRequest`, `EventCrewMember`, `EventCrewJoinLink`, `CrewShift`, `CrewShiftAssignment` ([Volunteer shifts](/features/volunteer-shifts)) |
| Sponsors | `EventSponsorContact`, `EventSponsorRevision`, `EventSponsorDeliverable`, `EventSponsorDeliverableSubmission`, `SponsorLead`, `EventSponsorDailyStat` (the sponsor report's daily counts). Staff passes are `RSVP` rows with `sponsorId`. See [Sponsor portal](/features/sponsor-portal) |
| Hackathon judging | `Submission`, `SubmissionLink`, `JudgingCriterion`, `JudgeAssignment`, `JudgeScore`, `JudgeReview`, `EventAward`, `EventAwardWinner` |
| Check-in | `CheckInEvent`, `RsvpDayCheckIn`, `CheckInList` (also session lists, `sessionId`), `CheckInListRecord`, `CheckInListEvent`, `EventDoorRegistration` ([door registration QR](/features/walk-ins)) |
| Badges, wallet and push | `EventBadgeDesign`, `BadgePrint`, `BadgePrintItem` ([Badges](/features/badges)), `WalletPass`, `WalletPassToken`, `WalletDeviceRegistration` ([Wallet passes](/features/wallet-passes)), `PushSubscription`, `PushMessage` ([Push notifications](/features/push-notifications)) |
| Communications | `EventBroadcast`, `EventBroadcastDraft`, `AttendanceCheck`, `OutboxMessage`, `DeliveryTurn`, `OrganisationEmailTemplate`, `OrganisationEmailTemplateDraft` (drafts saved by AI assistants, never sent; [MCP server](/api/mcp)) |
| Email preferences and bounces | `EmailPreference` (opt-outs), `EmailSuppression`, `EmailSoftBounce`, `EmailDeliveryDay`, `EmailSendRecord`, `EmailBounceMailboxState`, `EmailFeedbackReceipt`, `EmailProviderWebhook`. Rows about an address are keyed by an HMAC of it (`emailKey`), never the address. See [Email preferences](/features/email-preferences) and [Bounces and complaints](/features/email-bounces) |
| Privacy | `RetentionState` (retention policy notices and progress). Every model is classified in the [personal data registry](/features/personal-data) |
| Programme and speakers | `AgendaItem` (personal agenda stars), `EventNowScreen` ("Now and next" notice and display link), `SpeakerCall`, `SpeakerCallFormat`, `SpeakerCallField`, `SpeakerProposal`, `ProposalSpeaker`, `ProposalAnswer`, `ProposalReview` (call for speakers), `EventSpeakerRevision`, `EventSpeakerQuestion`, `EventSpeakerAnswer` (speaker portal). See [Call for speakers](/features/call-for-speakers) and [Speaker portal](/features/speaker-portal) |
| Audience | `OrganisationFollower` ([Follow an organisation](/features/followers)), `PersonalCalendarFeed` ([Calendar feeds](/features/calendar-feeds)) |
| Feedback | `EventFeedbackForm`, `EventFeedbackField`, `EventFeedbackResponse`, `EventFeedbackAnswer` |
| Webhooks | `WebhookEndpoint`, `WebhookDelivery` |
| Operations | `AuditEvent`, `OperationalHeartbeat`, `InstanceSetting`, `Asset`, `SavedView` |
| Analytics | `EventPageDailyStat`, `EventTrafficSource`, `EventGroupPageDailyStat`, `EventGroupTrafficSource` (page visits), `EventFormDailyStat`, `EventFormFieldDailyStat`, `EventGroupFormDailyStat`, `EventGroupFormFieldDailyStat` (registration form use on event and event group pages), all daily totals only; `RsvpStatusChange` (registration status history, written by a trigger). See [Analytics](/features/analytics) |

### Core entities

```mermaid
erDiagram
  User ||--o{ Membership : has
  Organisation ||--o{ Membership : has
  Organisation ||--o{ Event : owns
  Organisation ||--o{ EventSeries : owns
  EventSeries ||--o{ EventInstance : materialises
  Event ||--o| EventPage : "website"
  Event ||--o{ EventCollaborator : grants
  EventSeries ||--o{ EventCollaborator : grants
  User ||--o{ EventCollaborator : holds
  Event ||--o{ RSVP : registers
  EventInstance ||--o{ RSVP : registers
  User ||--o{ RSVP : "optional"
  Event ||--o{ Team : has
  Team ||--o{ RSVP : members
  RSVP ||--o{ CheckInEvent : history
  RSVP ||--o{ RsvpDayCheckIn : "per day"
  Organisation ||--o{ EventGroup : owns
  EventGroup ||--o{ Event : groups
  EventGroup ||--o{ PassBooking : bookings
  PassBooking ||--o{ Pass : "one per person"
  Pass ||--o{ RSVP : "one per chosen event"
```

How to read it:

- **`Organisation` is the tenant.** `Event`, `EventSeries`, `EventGroup`, `Asset`, `ApiClient`, `WebhookEndpoint`, `SavedView` and `AuditEvent` carry `organisationId` (nullable on `Asset` and `AuditEvent`). Everything else reaches the tenant through one of those. `OutboxMessage.organisationId` (nullable, no foreign key) only decides whose turn an email takes in the queue ([Background jobs](/architecture/background-jobs)).
- **`Membership`** is unique on `(userId, organisationId)`, with role `OWNER | ADMIN | MEMBER` and an optional `customRoleId` (an `OrganisationRole` of the same organisation, Member role only, CHECK `Membership_custom_role_member_only`). Organisation permissions come from the role plus the custom role ([Custom roles](/features/custom-roles)). `CollaboratorPreset` holds saved sets of event grants.
- **`EventCollaborator`** targets exactly one event or one series, with `permissions EventPermission[]` (`EDIT_DETAILS`, `MANAGE_REGISTRATIONS`, `MANAGE_INVITATIONS`, `CHECK_IN`, `PUBLISH_AND_SCHEDULE`, `JUDGE`, `REVIEW_PROPOSALS`, `MANAGE_SPEAKERS`, `MANAGE_SPONSORS`, `MANAGE_VOLUNTEERS`). `grantedByUserId` (nullable, no foreign key, not backfilled) records who gave the grant, so grants whose giver no longer manages co-organisers can be listed for review ([Permissions](/architecture/permissions#when-a-member-loses-access)).
- **`RSVP`** carries two opaque values: `checkInToken`, the guest's ticket link, and `scanCode`, the check-in code its QR holds (`NOT NULL DEFAULT ticket_scan_code()`, unique, CHECK `RSVP_scan_code_shape`; see [Tickets & check-in](/features/tickets-and-check-in#ticket-token-and-check-in-code)). It belongs to exactly one target, either `eventId` (a standalone event) or `eventInstanceId` (one occurrence of a series). It is either a user's (`userId`) or a guest's (`guestEmail`, `guestName`). `attendeeKey` (`user:<id>`, `guest:<normalised email>`, `pass:<passId>` for a pass registration, or `child:<parentRsvpId>:<n>` for a child a parent registered) is the dedupe key. A child's row points at the parent's with `guardianRsvpId` (`ON DELETE SET NULL`) and keeps a snapshot of the parent's name and email and the consent record (`guardianName`, `guardianEmail`, `guardianConsentAt`, `guardianConsentVersion`). `checkInToken` is the ticket bearer value. `checkedInAt` is the current check-in projection, and `CheckInEvent` is its immutable history. `isWalkIn` marks a registration created at the door (`registeredAtDoor` when the guest registered themselves through the door registration QR), `sponsorId` marks a sponsor staff pass (key `sponsor:<sponsorId>:<email>`), and `guestSelfSignUp` marks a guest's own public sign-up (used to spread its confirmation email).
- **Event groups** put one-off events together (`Event.eventGroupId`, with `Event.groupRole` `MAIN_ENTRY` or `ACTIVITY`). A `PassBooking` is one registration on the group page, keyed by the contact's email per group, with a hashed manage token. Each person in it has a `Pass` (`scanCode` and `viewToken`, both unique), and each chosen event is an ordinary `RSVP` with `passId` set, unique per `(eventId, passId)`. `PassAnswer` holds answers to the group's questions (`EventGroupField`, asked per booking or per person). A child's pass has `isChild` and an optional `age`. `allowChildren` and `maxChildrenPerRegistration` live on both `Event` and `EventGroup`, and `EventGroup.shortCode` (unique) is a group's short link, in the same namespace as `Event.shortCode`. Server docs: [EVENT_GROUPS.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/EVENT_GROUPS.md).
- **Per-day check-in.** On events with `Event.dailyCheckIn`, each operating day (starting at `checkInDayStartMinute` in the event's time zone, 04:00 by default) has its own `RsvpDayCheckIn` row, unique per `(rsvpId, day)`. `CheckInEvent.day` and `CheckInList.eventDay` record the day. `RSVP.checkedInAt` stays the earliest remaining day. Server docs: [DAILY_CHECK_IN.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/DAILY_CHECK_IN.md).
- **Walk-in entry** for grouped events and one-off individual events: `Event.entryMode` (`REGISTRATION_ONLY`, `WALK_IN`, `BOTH`), `walkInPlaces` (places held back from online registration, `BOTH` only), and the door-station switches `stationCanAdmitWalkIns` and `stationCanOverrideCapacity`. `EventDoorRegistration` (one per event) holds the hashed key of the door registration QR ([On-the-spot registration](/features/walk-ins)).
- **Door and venue operations** (roadmap 2027): `EventBadgeDesign` (one shared badge design per event), `BadgePrint` and `BadgePrintItem` (bulk print runs, [Badges](/features/badges)); `CrewShift` and `CrewShiftAssignment` ([Volunteer shifts](/features/volunteer-shifts)); `WalletPass`, `WalletPassToken` and `WalletDeviceRegistration` (live wallet passes, [Wallet passes](/features/wallet-passes)); `PushSubscription` and `PushMessage` ([Push notifications](/features/push-notifications)); `EventSponsorContact`, `EventSponsorRevision`, `EventSponsorDeliverable`, `EventSponsorDeliverableSubmission`, `SponsorLead` and `EventSponsorDailyStat` ([Sponsor portal](/features/sponsor-portal)).
- **`Team`** is a capacity unit on a `TEAM` event. Its `status` mirrors every member RSVP's status.
- **`EventPage.isPublished`** always mirrors `Event.status = PUBLISHED`. Both are written in one transaction ([Events and websites](/features/events-and-websites)).

### Key enums

| Enum | Values |
| --- | --- |
| `MembershipRole` | `OWNER`, `ADMIN`, `MEMBER` |
| `EventPrivacyType` | `PUBLIC`, `HIDDEN_LINK`, `APPROVAL_REQUIRED`, `INVITE_ONLY` |
| `RsvpStatus` | `CONFIRMED`, `WAITLISTED`, `PENDING_APPROVAL`, `REJECTED` |
| `EventStatus` | `DRAFT`, `PUBLISHED`, `HIDDEN`, `CANCELLED` |
| `OutboxStatus` | `PENDING`, `PROCESSING`, `SENT`, `FAILED` |
| `WebhookDeliveryStatus` | `PENDING`, `PROCESSING`, `SUCCEEDED`, `FAILED` |
| `RegistrationMode` | `INDIVIDUAL`, `TEAM` |
| `SoloPolicy` | `TEAMS_ONLY`, `SOLO_ALLOWED`, `SOLO_WITH_MATCHING` |
| `EventGroupRole` | `MAIN_ENTRY`, `ACTIVITY` |
| `GroupQuestionScope` | `BOOKING`, `PERSON` |
| `EventEntryMode` | `REGISTRATION_ONLY`, `WALK_IN`, `BOTH` |
| `SpeakerCallStatus` | `DRAFT`, `OPEN`, `CLOSED` |
| `SpeakerProposalStatus` | `DRAFT` (unused), `SUBMITTED`, `WITHDRAWN`, `ACCEPTED`, `WAITLISTED`, `REJECTED`, `CONFIRMED`, `DECLINED` |
| `ProposalLevel` | `BEGINNER`, `INTERMEDIATE`, `ADVANCED`, `ALL_LEVELS` |
| `ProposalRecommendation` | `ACCEPT`, `MAYBE`, `REJECT` |
| `ProposalDecision` | `ACCEPTED`, `WAITLISTED`, `REJECTED` (the organisers' unsent decision) |
| `SpeakerRevisionStatus` | `PENDING`, `APPROVED`, `REJECTED` |
| `EventPermission` | `EDIT_DETAILS`, `MANAGE_REGISTRATIONS`, `MANAGE_INVITATIONS`, `CHECK_IN`, `PUBLISH_AND_SCHEDULE`, `JUDGE`, `REVIEW_PROPOSALS`, `MANAGE_SPEAKERS`, `MANAGE_SPONSORS`, `MANAGE_VOLUNTEERS` |
| `CrewShiftAssignmentStatus` | `ASSIGNED`, `SIGNED_UP`, `CANCELLED` |
| `SponsorRevisionStatus` | `PENDING`, `APPROVED`, `REJECTED` |
| `SponsorDeliverableStatus` | `SUBMITTED`, `ACCEPTED`, `CHANGES_REQUESTED` |

### Database-level invariants

CHECK constraints (migration in brackets):

| Constraint | Rule | Migration |
| --- | --- | --- |
| `RSVP_exactly_one_target` | Exactly one of `eventId`, `eventInstanceId` | `20260824000000_production_hardening` |
| `RSVP_crew_shape` | A crew RSVP is event-bound, team-less and `CONFIRMED` | `20261029000000_event_crew` |
| `Event_valid_time_range`, `EventInstance_valid_time_range`, `EventSession_valid_time_range`, `EventScheduleItem_valid_time_range` | `endDateTime > startDateTime` | `20260829180000_production_readiness_integrity` |
| `Event_positive_capacity`, `EventSeries_positive_capacity` | Capacity null or greater than 0 | same |
| `EventSession_valid_delay`, `EventScheduleItem_valid_delay` | Live-delay bounds | same |
| `OrganisationInvite_usage_pair`, `EventCollaboratorInvite_usage_pair` | `usedByUserId` implies `usedAt` | same |
| `Event_registration_cutoff_mode` | Not both `registrationClosesAt` and `registrationLeadMinutes` | `20260828120000_event_collaboration_schedules_cutoffs` |
| `EventCollaborator_one_target`, `EventCollaboratorInvite_one_target`, `EventScheduleItem_one_target` | Exactly one of event or series | same |
| `Event_manual_close_snapshot_mode` | Only one manual-close snapshot field set | `20261020000000_mobile_sessions` |
| `CheckInEvent_known_action`, `CheckInEvent_known_source` | Action and source allow-lists. Source is now `online`, `offline-sync`, `venue-station`, `mobile-scan`, `mobile-manual`, `api` | `20260830010000_checkin_history_integrity`, widened in `20261020000000_mobile_sessions` and `20270208040000_api_client_actor` |
| `CheckInEvent_api_actor_source` | Only a row with source `api` names an API client (`actorApiClientId`) | `20270208040000_api_client_actor` |
| `ApiIdempotencyKey_digest_length`, `ApiIdempotencyKey_response_shape`, `ApiIdempotencyKey_expiry_after_creation` | 32-byte key and request digests; status and body stored together; expiry after creation | `20270209070000_api_idempotency_keys` |
| `Integration*_…_length`, `IntegrationSync_columns_count`, `IntegrationSync_failures_nonnegative`, `IntegrationSyncRow_version_positive`, `IntegrationQuotaWindow_used_nonnegative`, `IntegrationSync_target_state_length` | Label and error lengths, 1–60 columns, non-negative counters, target state at most 8,000 characters | `20270206180000_integrations_framework`, `20270207200400_notion_integration` |
| `OrganisationMcpSettings_tool_groups_bounded`, `McpUsageDay_tool_shape`, `McpUsageDay_calls_not_negative` | At most 16 groups; tool name shape; non-negative counts | `20270208190000_mcp_server` |
| `McpOAuthClient_auth_method`, `McpOAuthClient_secret_matches_method`, `McpOAuthClient_redirect_uris`, `McpOAuth*_scopes` | Known auth method; a secret exactly when the client is confidential; 1–10 redirect URIs; 1–32 scopes | `20270209110000_mcp_oauth` |
| `OutboxMessage_state_shape`, `OutboxMessage_attempts_nonnegative` | `PROCESSING` has `lockedAt`, `SENT` has `sentAt`, others neither | `20260830030000_outbox_state_integrity` |
| `AuditEvent_single_actor` | Not both a user and an API client actor | `20260827040000_machine_api_v1` |
| `ApiCredential_secret_hash_length` | 32-byte secret digest | same |
| `EventFeedbackResponse_identity_capability_pair`, `EventFeedbackAnswer_typed_value` | Identity and certificate token both set or both null; one typed value column per field type | `20260830020000_feedback_answer_snapshots` |
| `Event_team_*`, `TeamSeekerProfile_skills_limit` | Team size bounds; `TEAM` mode requires `teamMaxSize` | `20261024000000_team_registration` |
| `Submission_exactly_one_entrant`, `SubmissionLink_token_hash_shape`, `JudgeScore_score_range` and other judging checks | One of `teamId`/`rsvpId`; 64-hex digests; bounded scores and text | `20261024010000_hackathon_judging` |
| `AttendanceCheck_token_hash_shape`, `AttendanceCheck_note_length`, `AttendanceCheck_response_pair` | 64-hex digest; note at most 500 characters; `response` and `respondedAt` set together | `20261028000000_attendance_confirmation` |
| `CheckInList_*`, `CheckInListRecord_known_source`, `CheckInListEvent_known_*` | Name shape, sort range, allow-lists | `20261023000000_check_in_lists` |
| `WebhookEndpoint_*`, `WebhookDelivery_*` | URL and description length, bounded event types, lease shape | `20261023010000_org_webhooks` |
| `EventGroup_max_people_range`, `EventGroup_minor_age_range`, `EventGroup_valid_time_range` | 1–20 people per booking; minor age limit 1–25; end after start | `20261222000000_event_groups` |
| `Event_group_role_pair` | `eventGroupId` and `groupRole` both set or both null | same |
| `RSVP_pass_attendee_key`, `RSVP_crew_without_pass` | A pass registration's `attendeeKey` is `pass:<passId>`; a crew RSVP has no pass | `20261223000000_group_passes` |
| `EventGroup_accent_color_hex` | Accent colour null or `#rrggbb` lower-case | same |
| `InstanceSetting_email_send_rate_range` | Send rate null or 1–600 a minute | `20261224000000_outbox_rate` |
| `Event_check_in_day_start_range`, `RsvpDayCheckIn_known_source` | Day start 0–720 minutes; source allow-list (the check-in sources plus `enable-backfill`) | `20261225000000_daily_check_in` |
| `Event_walk_in_places_range`, `Event_walk_in_places_mode` | Held places null or 1–1,000,000, only with `entryMode = BOTH` | `20261230000000_walk_in_entry` |
| `OrganisationInvite_token_hash_shape` | `tokenHash` null or 64 hex characters | `20270103000700_org_invite_token_hash` |
| `Event_max_children_range`, `EventGroup_max_children_range`, `Pass_age_range` | Children per registration 1–10; a child's age null or 0–24 | `20270104000000_parent_child_registration` |
| `RSVP_guardian_child_key`, `RSVP_child_guardian_recorded` | Only a `child:` registration points at a parent's, never at itself; every `child:` registration has the parent's email and the consent time and version | same |
| `EventPageDailyStat_counts_non_negative`, `EventTrafficSource_counts_non_negative` | Visit counts never below zero | `20270110000000_page_analytics` |
| `EventTrafficSource_value_shape` | `source`, `medium` and `campaign` each match `^[a-z0-9._-]{0,64}$`, so stored utm values stay short and plain | same |
| `EventGroupPageDailyStat_counts_non_negative`, `EventGroupTrafficSource_counts_non_negative`, `EventGroupTrafficSource_value_shape` | The same rules for event group pages | `20270111000000_event_group_page_analytics` |
| `RsvpStatusChange_one_target`, `RsvpStatusChange_changed`, `RsvpStatusChange_known_reason` | Exactly one of `eventId`, `eventInstanceId`; `fromStatus` differs from `toStatus`; `reason` is one of a fixed list (`register`, `guest-cancel`, `attendance-decline`, `pass-cancel`, `organiser-remove`, `restore`, `approve`, `decline`, `promote`, `reaccept`, `auto-promote`, `team`, `walk-in`, `walk-in-undo`, `crew`, `unknown`) | `20270113000000_rsvp_status_changes` |
| `EventBroadcast_delivery_counts_shape` | `deliveredCount`, `failedCount` and `skippedCount` all null (sent before counting began) or all set, none negative. Added `NOT VALID`, then validated | `20270113000100_broadcast_delivery_counts` |
| `EventFormDailyStat_counts_non_negative`, `EventFormFieldDailyStat_counts_non_negative` | Form counts never below zero | `20270113000200_form_analytics` |
| `EventFormFieldDailyStat_key_shape` | `fieldKey` is a question key (`[A-Za-z0-9_]{1,64}`) or `@` and a built-in code (`@[A-Za-z]{1,24}`, such as `@email` or `@other`) | same |
| `EventGroupFormDailyStat_counts_non_negative`, `EventGroupFormFieldDailyStat_counts_non_negative`, `EventGroupFormFieldDailyStat_key_shape` | The same rules for event group forms (a group question key, `EventGroupField.key`, or `@` and a built-in code) | `20270116000000_group_form_analytics` |
| `EventPage_share_kit_background_known` | Share kit background is `ink`, `accent`, `light` or `cover` | `20270201120500_share_kits` |
| `EventNowScreen_notice_length`, `EventNowScreen_notice_single_line`, `EventNowScreen_display_token_shape` | Notice at most 200 characters on one line; display token digest and creation time both null or both set, digest 64 hex | `20270201141300_event_now_screen` |
| `PersonalCalendarFeed_token_hash_shape` | Feed token digest is 64 hex | `20270204120000_calendar_feeds` |
| `SpeakerProposal_*`, `SpeakerCall_*`, `SpeakerCallFormat_*`, `ProposalReview_*` and other call checks | Every length and range the Zod schemas apply (intro 4,000, abstract 1,500, details 5,000, 1–20 proposals per person, format 1–1,440 minutes, score 1–5, comment 2,000) | `20270205020000_speaker_call` |
| `OrganisationFollower_known_source`, `OrganisationFollower_email_key_shape`, `OrganisationFollower_token_hash_shape`, `OrganisationFollower_email_trimmed` | Source allow-list; email key 43 base64url characters; digest 64 hex; address trimmed, 3–254 characters | `20270206180100_organisation_followers` |
| `CheckInList_station_custom_only` | Only an organiser's own list (no `sessionId`) can be enabled at the door station. The list source checks also accept `venue-station` | `20270208180000_session_check_in` |
| `SpeakerProposal_decision_pending_only`, `SpeakerProposal_response_token_hash_shape` | A `decision` only while `SUBMITTED` or `WAITLISTED`; response digest 64 hex | `20270209060000_proposal_decisions` |
| `EventSpeaker_email_lower`, `EventSpeaker_portal_token_hash_shape`, `EventSpeakerRevision_review_shape`, `EventResource_speaker_slides_shape`, `RSVP_speaker_ticket_shape`, `RSVP_speaker_key` | Speaker address lower case; portal digest 64 hex; a revision is reviewed exactly when not pending; speaker slides have session, key, name and a size of 1 byte to 25 MB; a speaker ticket is a confirmed one-off registration with key `speaker:<id>`, and only it uses that key | `20270210050000_speaker_portal` |
| `EventBadgeDesign_design_object`, `EventBadgeDesign_design_size`, `EventBadgeDesign_version_positive` | The design is a JSON object of at most 32,768 bytes; version at least 1 | `20270201120000_event_badge_designs` |
| `Event_venue_coordinates` | `latitude` (−90 to 90) and `longitude` (−180 to 180) both set, or both null | `20270201140000_wallet_passes` |
| `OrganisationRole_name_length`, `OrganisationRole_description_length`, `OrganisationRole_permissions_count`, `CollaboratorPreset_name_length`, `CollaboratorPreset_permissions_count` | Role names 1–60, descriptions up to 300, at most 64 permission ids; preset names 1–60 with 1–16 grants | `20270204100000_custom_roles` |
| `Membership_custom_role_member_only`, `OrganisationInvite_custom_role_member_only` | A custom role only with the Member role | same |
| `BadgePrint_badge_count_range`, `BadgePrint_known_layout`, `BadgePrint_known_sort`, `BadgePrintItem_position_range` | 1–5,000 badges per run; layout `single`, `a4` or `letter`; a known sort; positions 0–4,999 | `20270204120100_badge_print_runs` |
| `CrewShift_times`, `CrewShift_people_needed` | A shift ends after it starts and at most 24 hours later; 1–500 people | `20270204130000_volunteer_shifts` |
| `CrewShiftAssignment_check_out`, `CrewShiftAssignment_hours_override`, `CrewShiftAssignment_removed` | A check-out needs an earlier check-in; override 0–1,440 minutes; only a cancelled assignment is marked as removed by an organiser | same |
| Sponsor contact and review checks | Contact emails lower case, link digests 64 hex; a revision is reviewed exactly when not pending; a submission's file columns all set or all null, at most 5 MB | `20270204130200_sponsor_portal` |
| `RSVP_walk_in_shape` (replaces `RSVP_walk_in_needs_pass`), `RSVP_door_registration_shape` | A walk-in has a pass, or is a one-off event registration that is neither crew nor a child; `registeredAtDoor` only on a walk-in without a pass | `20270204150000_standalone_walk_ins` |
| `EventDoorRegistration_key_hash_shape`, `EventDoorRegistration_opens_range` | 64-hex key digest; opens 0–1,440 minutes before the start | same |
| `EventSponsor_staff_pass_limit_range`, `RSVP_sponsor_staff_shape`, `RSVP_sponsor_key` | Staff pass limit 0–100; a staff pass is a confirmed one-off event registration that is not crew, team, pass, walk-in or child, keyed `sponsor:<sponsorId>:<email>` (or `removed:<id>`); only staff passes use `sponsor:` keys | `20270208030000_sponsor_staff_passes` |
| `EventSponsor_booth_code_shape`, `SponsorLead_shares_something`, `SponsorLead_consent_version_shape` | Booth code null or 22 base64url characters; a lead shares a name, an email or both; consent version 1–32 characters | `20270208060000_sponsor_leads` |
| `PushSubscription_one_owner`, `PushSubscription_app_session`, `PushSubscription_known_platform`, `PushSubscription_endpoint_hash_shape`, `PushSubscription_known_categories`, `PushSubscription_label_length`, `PushSubscription_failure_count` | One owner (account or registration); an app session only for app platforms and accounts; `web`, `android` or `ios`; hashed endpoint shape; known categories | `20270209080000_push_notifications` |
| `PushMessage_kind_shape`, `PushMessage_known_category`, `PushMessage_text_length`, `PushMessage_site_path` | Known kind and category; title up to 120 and body up to 300 characters; the link is a path on this site, never absolute or protocol-relative | same |
| `EventSponsorDailyStat_counts_non_negative`, `EventPageDailyStat_sponsor_section_views_non_negative` | Sponsor report counts never below zero | `20270209100000_sponsor_report` |

Partial unique indexes (declared only in SQL, because Prisma cannot model them):

| Index | Rule | Migration |
| --- | --- | --- |
| `RSVP_event_attendee_unique`, `RSVP_instance_attendee_unique` | One RSVP per `attendeeKey` per event or per occurrence: the duplicate-RSVP guard | `20260819200000_release_integrity` |
| `CheckInList_eventId_active_name_key` | List names unique per event, case-insensitive, among non-archived lists; since `20270208180000_session_check_in` only organisers' own lists (`sessionId IS NULL`), because session titles repeat | `20261023000000_check_in_lists` |
| `EventSpeakerRevision_one_pending` | At most one pending profile change per speaker | `20270210050000_speaker_portal` |
| `TeamJoinRequest_one_pending_per_team_rsvp` | At most one pending request per team and RSVP | `20261024000000_team_registration` |
| `EmailPreference_organisation_scope_key`, `EmailPreference_event_scope_key` | One opt-out per address, organisation, category and scope (organisation-wide when `eventId` is null) | `20270201141800_email_preferences` |
| `EmailSuppression_instance_key`, `EmailSuppression_organisation_key` | One suppression per address and reason, or per address, reason and organisation for complaints. Every write is an `INSERT … ON CONFLICT` on one of them | `20270204150100_email_bounces` |
| `EmailDeliveryDay_instance_key`, `EmailDeliveryDay_organisation_key` | One count row per UTC day for the instance and per organisation | same |
| `OrganisationRole_organisationId_active_name_key` | Active custom role names unique per organisation, case-insensitive (`lower("name") WHERE "archivedAt" IS NULL`) | `20270204100000_custom_roles` |
| `EventSponsorRevision_one_pending` | At most one pending profile change per sponsor | `20270204130200_sponsor_portal` |

Prisma-declared unique keys that carry a rule: `RsvpDayCheckIn (rsvpId, day)` (one check-in per person per day), `RSVP (eventId, passId)` (one registration per pass and event), `PassBooking (eventGroupId, contactEmail)`, `EventGroup.shortCode`, `EventBroadcast (eventId, createdByUserId, idempotencyKey)` (a repeated broadcast submission is not sent twice) and `OrganisationInvite.tokenHash`.

Triggers: `write_security_audit_fallback()` (`20260827020000_database_audit_fallback`, made `AFTER` row triggers in `20260827021000_fix_audit_trigger_timing`, with cascade and API-client fixes through `20260827042000_fix_api_audit_delete_cascade`) writes a PII-free `AuditEvent` with action `DB_<TABLE>_<OP>` and metadata `{"source":"database-trigger"}` for every insert, update and delete on `Organisation`, `Membership`, `Event`, `EventSeries`, `OrganisationInvite`, `EventInvite`, `SeriesInvite` and `RSVP`. `20260829180000_production_readiness_integrity` extends it to `EventCollaborator` and `EventCollaboratorInvite`. This catches changes that bypass the application, such as manual SQL. Application code still writes the descriptive audit events. The tables added since (event groups, passes, per-day check-ins, refresh-token history) have no trigger; `npm run db:verify` checks they exist.

`20270204120000_calendar_feeds` adds `Event_calendar_sequence` (`BEFORE UPDATE ON "Event"`, function `bump_event_calendar_sequence`), which adds 1 to `Event.calendarSequence` when the start, end, location, online flag or status really changes, and overrides any application write to that column. Calendar feeds use it as the iCalendar `SEQUENCE`; see [Calendar feeds](/features/calendar-feeds#stable-entries).

`20270113000000_rsvp_status_changes` adds a second kind of trigger, a read model rather than an audit:

- `rsvp_status_history` (`AFTER INSERT OR DELETE OR UPDATE OF "status" ON "RSVP"`, function `record_rsvp_status_change`) writes one `RsvpStatusChange` row per creation, real status change and deletion of a registration, whatever code path made it, including raw SQL. The row holds only the opaque registration and event or occurrence ids, the two statuses (`fromStatus` null on creation, `toStatus` null on deletion), the `isCrew` and `isWalkIn` flags, a microsecond `occurredAt` and a `reason`. The reason is read from the transaction-local setting `yuyu.rsvp_change_reason`, which the mutation cores set with `setRsvpChangeReason(tx, reason)` or `withRsvpChangeReason` (`lib/rsvpStatusHistory.ts`); a missing or unknown value is stored as `unknown`.
- It never blocks a registration write. An `UPDATE` that leaves the status alone records nothing, a `DELETE` whose event or occurrence is already gone (a cascade) records nothing, and the insert runs in an exception block that only logs a `WARNING` with the SQLSTATE.
- **No foreign keys, on purpose.** A foreign-key check would take `FOR KEY SHARE` on the `Event` row, so a decline (which does not lock the event first) could wait behind, or deadlock with, a booking or promotion holding `Event FOR UPDATE`. Retention is done by the cleanup triggers `rsvp_status_history_cleanup_event` (on `Event`) and `rsvp_status_history_cleanup_instance` (on `EventInstance`), function `delete_rsvp_status_history`, which delete an event's or occurrence's history after the row goes.
- There is no backfill: history starts at the upgrade. See [Analytics](/features/analytics).

`20270205153140_wallet_pass_updates` adds a third kind: the function `wallet_pass_mark_changed` and its triggers on `RSVP`, `Event`, `EventPage`, `EventInstance`, `EventSeries`, `EventGroup`, `Organisation`, `Pass` and `WalletPass` mark live wallet passes due for an update (`WalletPass.refreshAt`) when something a pass shows changes. They write only `WalletPass`, catch every error (a SQLSTATE warning) and never fail the original write. See [Wallet passes](/features/wallet-passes).

### Migrations after the 2026-10-27 release

All are additive. Lock profiles and rollback notes are in [PRODUCTION_RELEASE.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/PRODUCTION_RELEASE.md#migrations-after-the-2026-10-27-release).

| Migration | Adds |
| --- | --- |
| `20261222000000_event_groups` | `EventGroupRole` and `GroupQuestionScope` enums, `EventGroup`, `EventGroupField`, nullable `Event.eventGroupId` and `Event.groupRole` |
| `20261222010000_hosting_credit` | Five `InstanceSetting.hostingCredit*` columns |
| `20261223000000_group_passes` | `PassBooking`, `Pass`, `PassAnswer`, nullable `RSVP.passId`, `EventGroup.accentColor` |
| `20261224000000_outbox_rate` | `InstanceSetting.emailSendRatePerMinute` |
| `20261225000000_daily_check_in` | `Event.dailyCheckIn`, `Event.checkInDayStartMinute` (default 240), `CheckInEvent.day`, `CheckInList.eventDay`, `RsvpDayCheckIn` |
| `20261228000000_instance_branding` | `InstanceSetting.instanceName`, `instanceLogoKey`, `instanceHomePath` |
| `20261229000000_privacy_settings` | `InstanceSetting.privacy*` columns, `EventGroup.personalDataRemovedAt`, `PassBooking.dataRemovedAt` |
| `20261230000000_walk_in_entry` | `EventEntryMode` enum, `Event.entryMode`, `walkInPlaces`, `stationCanAdmitWalkIns`, `stationCanOverrideCapacity`, `RSVP.isWalkIn` |
| `20270102000000_legal_pages` | `InstanceSetting.privacyPolicyBody`, `privacyPolicyBodyUpdatedAt`, `termsBody`, `termsUpdatedAt` |
| `20270103000100_mfa_attempt_lockout` | `User.mfaFailedAttempts` (default 0), `User.mfaLastFailedAt` |
| `20270103000200_mobile_refresh_token_history` | `MobileRefreshTokenHistory` |
| `20270103000500_outbox_organisation` | `OutboxMessage.organisationId`, `DeliveryTurn`, `RSVP.guestSelfSignUp`, indexes on `OutboxMessage (status, kind, createdAt)` and `(organisationId)` |
| `20270103000600_broadcast_idempotency` | `EventBroadcast.idempotencyKey` and its unique index |
| `20270103000700_org_invite_token_hash` | `OrganisationInvite.tokenHash` (every stored token hashed, the raw column set to a placeholder), `EventCollaborator.updatedAt` |
| `20270103000800_feedback_certificate_rules` | `EventFeedbackForm.certificateRequiresCheckIn`; `EventFeedbackResponse.certificateToken` no longer has a schema default |
| `20270103000900_series_schedule_delay_occurrence` | `EventScheduleItem.delayInstanceId`: a series live delay applies to one occurrence |
| `20270104000000_parent_child_registration` | `Event.allowChildren` and `EventGroup.allowChildren` (default false), `maxChildrenPerRegistration` on both (default 3), `Pass.age`, `Pass.isChild`, `RSVP.guardianRsvpId` (with index) and the `RSVP.guardian*` consent columns |
| `20270105000000_event_group_short_code` | Nullable `EventGroup.shortCode` and its unique index |
| `20270110000000_page_analytics` | `EventPageDailyStat`, `EventTrafficSource` (both cascade from `Event`), `InstanceSetting.pageAnalyticsEnabled` (default true). No enum values, so an image-only rollback is safe |
| `20270111000000_event_group_page_analytics` | `EventGroupPageDailyStat`, `EventGroupTrafficSource` (both cascade from `EventGroup`). No new columns |
| `20270113000000_rsvp_status_changes` | `RsvpStatusChange` (indexes on `(eventId, occurredAt)` and `(eventInstanceId, occurredAt)`, no foreign keys), the `rsvp_status_history` trigger on `RSVP` and the two cleanup triggers. No backfill |
| `20270113000100_broadcast_delivery_counts` | Nullable `EventBroadcast.deliveredCount`, `failedCount`, `skippedCount` and their CHECK. Older broadcasts stay null ("Delivery not tracked") |
| `20270113000200_form_analytics` | `EventFormDailyStat`, `EventFormFieldDailyStat` (both cascade from `Event`). The switch is the existing `InstanceSetting.pageAnalyticsEnabled` |
| `20270113000300_org_analytics_indexes` | Indexes `Event (organisationId, startDateTime)`, `RSVP (eventInstanceId, createdAt)` and `EventFeedbackResponse (formId, submittedAt)`, all `CREATE INDEX IF NOT EXISTS` |
| `20270113000400_org_analytics_people_index` | Index `RSVP (attendeeKey, eventId)`, for new and returning people in organisation analytics |
| `20270115000000_organisation_email_templates` | `OrganisationEmailTemplate` (one row per organisation and kind, cascading). See [Organisation email templates](/features/email-templates) |
| `20270116000000_group_form_analytics` | `EventGroupFormDailyStat`, `EventGroupFormFieldDailyStat` (both cascade from `EventGroup`). No new columns, no enum values |
| `20270201120000_event_badge_designs` | `EventBadgeDesign` (unique per event) |
| `20270201120500_share_kits` | `EventPage.shareKitsEnabled` (default false), `EventPage.shareKitBackground` (default `ink`) |
| `20270201140000_wallet_passes` | `Organisation.walletPassesEnabled`, nullable `Event.latitude` and `Event.longitude` with `Event_venue_coordinates`, the `InstanceSetting.appleWallet*` and `googleWallet*` columns |
| `20270201141300_event_now_screen` | `EventNowScreen` (notice, display link digest), cascading from `Event` |
| `20270201141800_email_preferences` | `EmailPreference` (cascades from `Organisation` and `Event`), `EventBroadcast.essentialNotice` (default false). See [Email preferences](/features/email-preferences) |
| `20270204100000_custom_roles` | `OrganisationRole`, `CollaboratorPreset`, nullable `Membership.customRoleId` and `OrganisationInvite.customRoleId` with their CHECKs. No enum values, no backfill |
| `20270204120000_calendar_feeds` | `Event.calendarSequence` (default 0), `PersonalCalendarFeed`, the `Event_calendar_sequence` trigger |
| `20270204120100_badge_print_runs` | `BadgePrint`, `BadgePrintItem` |
| `20270204130000_volunteer_shifts` | `CrewShiftAssignmentStatus` enum, `CrewShift`, `CrewShiftAssignment` (composite foreign keys through `eventId`), `Event.crewShiftSignupEnabled`, `EventPermission.MANAGE_VOLUNTEERS` |
| `20270204130100_retention_policies` | Nullable retention periods on `Organisation`, `Event` and `InstanceSetting`, each with a CHECK that keeps it to the offered values, `OperationalHeartbeat.resumeAfter`, `RetentionState`. See [Retention policies](/features/retention-policies) |
| `20270204130200_sponsor_portal` | `SponsorRevisionStatus` and `SponsorDeliverableStatus` enums, `EventSponsorContact`, `EventSponsorRevision`, `EventSponsorDeliverable`, `EventSponsorDeliverableSubmission`, `EventPermission.MANAGE_SPONSORS` |
| `20270204150000_standalone_walk_ins` | Resets walk-in settings on events outside a group, `RSVP.registeredAtDoor`, `EventDoorRegistration`, `RSVP_walk_in_shape` in place of `RSVP_walk_in_needs_pass`, `RSVP_door_registration_shape` |
| `20270204150100_email_bounces` | Enums `EmailSuppressionReason` and `EmailSuppressionSource`, `EmailSuppression`, `EmailSoftBounce`, `EmailDeliveryDay`, `EventBroadcast.bouncedCount` (default 0, never negative), `InstanceSetting.bounceAlertBasisPoints` and `complaintAlertBasisPoints`. See [Bounces and complaints](/features/email-bounces) |
| `20270205020000_speaker_call` | `SpeakerCallStatus`, `SpeakerProposalStatus`, `ProposalLevel`, `ProposalRecommendation` enums; `REVIEW_PROPOSALS` added to `EventPermission`; `SpeakerCall`, `SpeakerCallFormat`, `SpeakerCallField`, `SpeakerProposal`, `ProposalSpeaker`, `ProposalAnswer`, `ProposalReview` |
| `20270205153140_wallet_pass_updates` | `InstanceSetting.walletLiveUpdatesEnabled`, `WalletPass`, `WalletPassToken`, `WalletDeviceRegistration`, the `wallet_pass_mark_changed` triggers |
| `20270206180100_organisation_followers` | `OrganisationFollower`, nullable `Event.followersNotifiedAt` and `Event.followersNotifiedCount` |
| `20270207160000_personal_agenda`, `20270207160100_agenda_switch` | `AgendaItem` (cascades from `RSVP` and `EventSession`); `EventPage.agendaEnabled` (default false) |
| `20270207200000_email_provider_events` | Enum `EmailEventProvider`, `EmailProviderWebhook`, `EmailFeedbackReceipt`. Alters no existing table |
| `20270207200300_account_deletion` | Nullable `User.deleteRequestedAt`, `deleteScheduledAt`, `deleteAttemptedAt`, `pendingEmail`, and the index `User_deleteScheduledAt_idx`. See [Account deletion](/features/account-deletion) |
| `20270208030000_sponsor_staff_passes` | `EventSponsor.staffPassLimit`, nullable `RSVP.sponsorId` (indexed, cascades with the sponsor), `RSVP_sponsor_staff_shape`, `RSVP_sponsor_key` |
| `20270208050000_email_bounce_mailbox` | The `InstanceSetting.bounce*` columns with CHECKs (`NOT VALID`, then validated), `EmailSendRecord`, `EmailBounceMailboxState` (both without foreign keys) |
| `20270208060000_sponsor_leads` | Nullable unique `EventSponsor.boothCode`, `SponsorLead` |
| `20270208180000_session_check_in` | `Event.sessionCheckIn`, `Event.stationSessionCheckIn` (default false), `CheckInList.sessionId` (unique, cascades from `EventSession`), `CheckInList.stationEnabled`; `venue-station` allowed as a list source; the active-name index narrowed to organisers' own lists |
| `20270209060000_proposal_decisions` | `ProposalDecision` enum; `SpeakerProposal.decision`, `decisionSentAt`, `respondedAt`, `responseTokenHash` |
| `20270209080000_push_notifications` | `PushSubscription`, `PushMessage`, `InstanceSetting.webPush*` columns. No enum values |
| `20270209100000_sponsor_report` | `EventSponsor.reportShared`, `EventSponsorDailyStat`, `EventPageDailyStat.sponsorSectionViews` |
| `20270210040000_email_template_drafts` | `OrganisationEmailTemplateDraft` (one per organisation and kind, cascading from `Organisation`; `savedByApiClientId` set null when the client is deleted). See [MCP server](/api/mcp) |
| `20270210050000_speaker_portal` | `SpeakerRevisionStatus` enum; `MANAGE_SPEAKERS` added to `EventPermission`; `EventSpeaker.email`, `portalTokenHash`, `invitedAt`, `lastOpenedAt`; `EventSessionSpeaker.confirmedAt`; `EventResource.speakerId`, `fileName`, `fileSize`; `EventPage.speakerEditsLive` (default false), `speakerTickets` (default true); `RSVP.speakerId`; `EventSpeakerRevision`, `EventSpeakerQuestion`, `EventSpeakerAnswer` |
| `20270210180000_push_app_channels` | `InstanceSetting.fcm*` and `apns*` columns. No enum values |
| `20270206180000_integrations_framework` | `IntegrationProvider`, `IntegrationConnectionStatus`, `IntegrationSyncStatus` enums; `IntegrationConnection`, `IntegrationSync`, `IntegrationSyncRow` (`rsvpId` ON DELETE SET NULL), `IntegrationQuotaWindow` |
| `20270207200100_check_in_recorded_at` | Nullable `CheckInEvent.recordedAt` with a UTC `now()` default (no backfill), for the machine API check-in feed; its index in `20270207200110_check_in_recorded_at_index` |
| `20270207200400_notion_integration` | `InstanceSetting.notionClientId`, `notionClientSecretEncrypted`, `IntegrationSync.targetState` |
| `20270208040000_api_client_actor` | `CheckInEvent.actorApiClientId` (ON DELETE SET NULL, with index) and the source `api` on `CheckInEvent` and `RsvpDayCheckIn` |
| `20270208070000_google_sheets_sync` | `InstanceSetting.googleSheetsSyncEnabled` (default false) |
| `20270208190000_mcp_server` | `OrganisationMcpSettings`, `McpUsageDay` |
| `20270209070000_api_idempotency_keys` | `ApiIdempotencyKey` (unique `(apiClientId, keyHash)`, cascade from `ApiClient`) |
| `20270209110000_mcp_oauth` | `McpOAuthClient`, `McpOAuthAuthorizationCode`, `McpOAuthGrant`, `McpOAuthRefreshTokenHistory`; every token stored as a hex SHA-256 digest |
| `20270212060000_collaborator_granted_by` | Nullable `EventCollaborator.grantedByUserId` (no default, foreign key, index or backfill) |
| `20270212070000_ticket_scan_code` | The function `ticket_scan_code()`, `RSVP.scanCode` (`NOT NULL DEFAULT ticket_scan_code()`), the CHECK `RSVP_scan_code_shape` and the unique index `RSVP_scanCode_key`; marks live wallet passes of confirmed registrations for one refresh |

## Conventions

- **Ids** are `String @id @default(cuid())` on almost every model. Exceptions use natural keys: composite ids such as `ApiClientScope (apiClientId, scope)` and `EventSessionSpeaker (eventSessionId, speakerId)`, `EventCrewJoinLink.eventId`, `OperationalHeartbeat.key`, the page visit tables `EventPageDailyStat (eventId, day)`, `EventTrafficSource (eventId, day, source, medium, campaign)` and their group versions keyed by `groupId`, and the form tables `EventFormDailyStat (eventId, day)` and `EventFormFieldDailyStat (eventId, day, fieldKey)` and their group versions keyed by `groupId`. `InstanceSetting` has a plain `id String @id` with no cuid default. `RsvpStatusChange.id` is a UUID set by its trigger (`gen_random_uuid()`). `RSVP.checkInToken` uses `cuid(2)`.
- **Timestamps** are `createdAt DateTime @default(now())`, plus `updatedAt @updatedAt` where edits matter. Prisma stores `DateTime` as `timestamp(3)` holding UTC wall-clock time.
- **Raw SQL timestamps go through `lib/sqlTimestamp.ts`.** A JS `Date` bound into `$queryRaw` is sent as `timestamptz` and shifted by the session `TimeZone`. Use `sqlUtcTimestamp(date)` and `SQL_UTC_NOW` instead (used in `lib/core/attendanceCheck.ts`, `lib/core/judging.ts`, `lib/webhooks/delivery.ts`). `tests/integration/raw-sql-timezone.db.test.ts` covers it.
- **Secrets are stored as digests or ciphertext only.** Examples include `Team.manageTokenHash`, `AttendanceCheck.tokenHash`, `PassBooking.manageTokenHash`, `OrganisationInvite.tokenHash`, `Session.sessionToken` and `MobileSession` token hashes (SHA-256), `MobileRefreshTokenHistory.tokenHash`, `User.mfaSecretEncrypted` (AES-256-GCM under an HKDF subkey) and `User.recoveryCodeHashes` (HMAC). Ticket tokens (`RSVP.checkInToken`), ticket check-in codes (`RSVP.scanCode`) and pass `scanCode`/`viewToken` are stored as is, like before; the web offline roster carries only hashes of the scannable ones, and no roster carries a ticket token. Some field comments (for example on `User.mfaSecretEncrypted`) say "never expose or log".
- **Event timezone** is an IANA string on `Event.timezone` and `EventSeries.timezone`. Format through `lib/format/*`, never ad hoc.
- **Row locks for capacity:** `SELECT … FOR UPDATE` on the `Event` row (or `EventSeries` plus `EventInstance`) before counting. Group bookings lock their events `FOR NO KEY UPDATE` in id order and door check-in reads `FOR KEY SHARE`, so a scan never waits for a booking. See [Mutation cores](/architecture/mutation-cores).
- **Cascades** come from the schema. For example, deleting an `Event` cascades its RSVPs and day check-ins, while deleting a `User` sets `RSVP.userId`, `CheckInEvent.actorUserId`, `RsvpDayCheckIn.actorUserId` and `PassBooking.userId` to null so history survives. `Event.eventGroupId` and `RSVP.passId` use `NoAction`: `deleteEventGroup` (`lib/core/eventGroups.ts`) refuses once people have registered for the group's events (crew aside), then detaches the events (clearing `eventGroupId` and `groupRole`) before deleting the group.

## Invariants

- **Never write a row the constraints above forbid, and never drop one to make code simpler.** Integration tests and `db:verify` rely on their names.
- **Keep `Event.status` and `EventPage.isPublished` in step.** Data migrations `20260915000000_unify_event_publication` and `20261021010000_realign_event_publication` had to repair drift.
- **A team's status equals every member RSVP's status.** It is updated in the same transaction with a guarded `updateMany` (`lib/core/teams.ts`).
- **Migrations are additive and reviewed.** Don't use `db:push` for deployable changes. Add CHECKs as `NOT VALID` and then `VALIDATE` separately, to avoid a long `ACCESS EXCLUSIVE` scan (see `RSVP_crew_shape`). Record new enum values in the rollback notes of `docs/PRODUCTION_RELEASE.md`, because the previous release cannot read rows that use them.

## Making changes

- **Add a column or model:** edit `prisma/schema.prisma`, run `npm run db:migrate` to generate SQL, then read the SQL for locks, nullability, backfills and cascades. Full checklist in [Change the schema](/guides/change-the-schema).
- **Add a constraint Prisma cannot express:** append it to the generated `migration.sql` (with `NOT VALID` and `VALIDATE`), add a rejection case to `tests/integration/schema-invariants.db.test.ts`, and add it to `scripts/verify-production-schema.mjs` if production must have it.
- **Write raw SQL with dates:** import `sqlUtcTimestamp`/`SQL_UTC_NOW`.

## Testing

```bash
npm run test:integration   # schema-invariants, raw-sql-timezone and all *.db.test.ts (disposable TEST_DATABASE_URL only)
npx vitest run tests/unit/migration-safety.test.ts
npm run db:status
npm run db:verify          # against a migrated database
```

## Further reading

- [ARCHITECTURE.md, "Main data areas"](https://github.com/twilighty-abhi/yuyu/blob/main/docs/ARCHITECTURE.md), [PERFORMANCE.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/PERFORMANCE.md) (large-event indexes), [PRODUCTION_RELEASE.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/PRODUCTION_RELEASE.md)
- [Change the schema](/guides/change-the-schema), [Mutation cores](/architecture/mutation-cores), [Permissions](/architecture/permissions), [Glossary](/reference/glossary)
