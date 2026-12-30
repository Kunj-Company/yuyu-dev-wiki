# Permissions

`Organisation` is Yuyu's tenant boundary. Access is decided on the server from three inputs: the **organisation permissions** a `Membership` holds (its built-in role, `OWNER`, `ADMIN` or `MEMBER`, plus any [custom role](/features/custom-roles), resolved through the permission catalogue in `lib/permissionCatalogue.ts`), any `EventCollaborator` grant the user holds on one event or series (exact `EventPermission` values), and, separately, the instance-wide super-admin identity. This page lists the helper functions you call to enforce that, says when to use each, explains how the dashboard's capability object keeps the UI in step with the server, and how grants and invites follow changes to membership. The full control-by-control matrix lives in the handbook's `docs/PERMISSIONS.md`.

## Key files

| Path | Role |
| --- | --- |
| `lib/permissionCatalogue.ts` | The organisation permission catalogue, built-in role sets, `orgPermissionsFor`, `hasOrgPermission`, `ORG_PERMISSIONS_COVERING_GRANT` ([Custom roles](/features/custom-roles)) |
| `lib/permissions.ts` | `getMembership` (with the custom role), permission wrappers, page-style `require*` guards, super-admin |
| `lib/core/organisationRoles.ts`, `lib/organisationRoleRules.ts` | Custom roles, role assignment and co-organiser presets |
| `lib/eventAccess.ts` | Per-event and per-series grant checks |
| `lib/dashboardGuards.ts` | `cache()`d guards awaited by dashboard layouts (real 404s) |
| `lib/eventDashboard/capabilities.ts` | `eventCapabilities` and `seriesCapabilities`: what the dashboard shows |
| `lib/eventDashboard/context.ts` | `loadEventDashboard`: resolves access and computes capabilities |
| `lib/dashboardAttendeeScope.ts` | Which attendee data the dashboard home and organisation overview show, per event |
| `lib/memberInviteCleanup.ts` | Revokes invites and co-organiser grants when membership changes; `lockUserRow`, `memberStillHolds` |
| `lib/core/memberAccessCleanup.ts` | What a member set up stops when they lose the permission it needs: `endMembershipAccess`, `cleanUpLostPermissions`, `loadCollaboratorGrantsForReview` |
| `lib/inviteAcceptance.ts`, `lib/organisationInviteToken.ts` | Accepting organisation and co-organiser invites; hashed organisation invite tokens |
| `lib/judgingPermissions.ts`, `lib/judgingAccess.ts` | `JUDGE` rules and judging context resolvers |
| `lib/core/teams.ts` | `resolveOrganiserEvent` (registration-manager context for teams and crew) |
| `lib/mobile/permissions.ts` | `eventPermissionsFor`: mobile UI flags |
| `lib/help/access.ts` | Help centre audiences |

## How it works

### Roles and grants

| Who | Can do |
| --- | --- |
| `OWNER` | Every catalogue permission, including the owner-only ones: `members.roles` (roles and custom roles), `api.manage`, `mcp.manage`, `org.retention`, `org.transferOwnership`, `org.delete` |
| `ADMIN` | Every permission except the owner-only ones: events (`events.create`, `events.manage`, `events.publish`, `events.collaborators`), guests, emails, exports, analytics, inviting and removing members, webhooks, email templates, integrations |
| `MEMBER` | `org.view`: opens every event dashboard read-only, and acts on an event only through a grant or a custom role |
| `MEMBER` with a custom role | `org.view` plus the role's grantable permissions. A custom role can never include an owner-only permission, `events.collaborators`, `guests.removeData`, `webhooks.manage` or `integrations.manage`, so it never reaches more than an admin ([Custom roles](/features/custom-roles)) |
| Collaborator | Only the exact grants on one event or series: `EDIT_DETAILS`, `MANAGE_REGISTRATIONS`, `MANAGE_INVITATIONS`, `CHECK_IN`, `PUBLISH_AND_SCHEDULE`, and the event-only, web-only `JUDGE`, `REVIEW_PROPOSALS`, `MANAGE_SPEAKERS`, `MANAGE_SPONSORS` ([Sponsor portal](/features/sponsor-portal)) and `MANAGE_VOLUNTEERS` ([Volunteer shifts](/features/volunteer-shifts)). A member who also holds a grant gets the grant |
| Super-admin | Instance area only: verified email equal to `SUPER_ADMIN_EMAIL`, plus a TOTP step-up ([Auth and sessions](/architecture/auth-and-sessions#super-admin-step-up)) |

A grant never implies another, and no grant reaches organisation-level operations (publishing, the Details form, emails, short links, collaborators, event groups and so on). In the other direction, organisation permissions stand in for grants on every event and series (`ORG_PERMISSIONS_COVERING_GRANT`): `events.manage` covers every grant, and `guests.manage` covers `MANAGE_REGISTRATIONS`, `MANAGE_INVITATIONS` and `CHECK_IN`. The guest CSV downloads are not covered: they need `exports.attendees`, or the real `MANAGE_REGISTRATIONS` grant on that event (`canExportEventGuests`).

Some grants reach further than their name suggests, so grant them with care:

- **`CHECK_IN` reads the whole guest list.** Desk search covers every registration (any status, including pending and declined), and the offline roster holds every confirmed, waitlisted and pending registration with its registration answers. Roster rows carry `scanCodeHash`, `ticketTokenHash` and `passScanCodeHash`. The web offline desk (roster v6) receives no raw codes; the mobile roster still carries raw check-in codes and pass codes, deprecated since mobile contract 1.4.0. `CHECK_IN` staff never receive a ticket token: desk and station results, badge batches and rosters carry the check-in code (`RSVP.scanCode`) or its hash, which only checks its holder in. Ticket links (**Copy ticket**, the "Ticket URL" CSV column) need the registration-management or export permission. `CHECK_IN` also covers **Check in all** for one event-group booking (`checkInBookingForUser`) and adding walk-ins while there is room (`admitWalkInForUser`).
- **Adding a walk-in over capacity** needs `CHECK_IN` to reach the desk **and** `MANAGE_REGISTRATIONS` on the event (or `events.manage` / `guests.manage`). `admitWalkIn` (`lib/core/walkInEntry.ts`) and `addStandaloneWalkIn` (`lib/core/standaloneWalkIns.ts`) re-read the permissions and grant under the `Event` row lock (`deskManagesRegistrations`), so an override sent anyway is answered **Full** and nothing is created. Allowed overrides are audited as `EVENT_WALK_IN_CAPACITY_OVERRIDE`. See [On-the-spot registration](/features/walk-ins).
- **Per-day check-in** (**Separate check-in for each day** and **New day starts at**) is an `EDIT_DETAILS` setting (`setDailyCheckInForUser` in `lib/core/checkInDays.ts`, under the `Event` row lock, audited as `EVENT_DAILY_CHECK_IN_UPDATED`).
- **Walk-in entry mode, places held for walk-ins, the door-station walk-in switches and the door registration QR** change who can register and how many places are free, so they need `events.manage` (`setEntryModeForUser`, `setStationWalkInsForUser`, `createDoorLinkForUser` and friends in `lib/core/walkInSettings.ts`). Co-organisers with `EDIT_DETAILS` see them read-only.
- **`REVIEW_PROPOSALS` is isolated like `JUDGE`** (`ISOLATED_EVENT_GRANTS` in `lib/judgingPermissions.ts`): it opens the call-for-speakers review pages and satisfies no other check. A non-member holding only isolated grants is reviewer-only (`isReviewerOnly` in `lib/eventDashboard/capabilities.ts`) and sees nothing else of the event. Reviewers never see a proposal they are a speaker on. See [Call for speakers](/features/call-for-speakers#who-does-what).
- **`MANAGE_SPEAKERS`** opens **Event page → Speakers**: speakers' private addresses, portal links, profile approvals, private answers, slides and speaker tickets. Owners, admins and `events.manage` roles hold it through their role. It is web-only, so the mobile API leaves it out of `GET /me`. See [Speaker portal](/features/speaker-portal).
- **Programme switches.** **Offer personal agendas** and the "Now and next" notice need `PUBLISH_AND_SCHEDULE`; **Offer share kits** needs `EDIT_DETAILS`; **Track attendance at sessions** needs `events.manage` or `EDIT_DETAILS`. Display links for the "Now and next" screen and the door-station session switches need organisation permissions (`events.publish`, `events.manage`), never a grant. See [Personal agenda](/features/personal-agenda), [Now and next screen](/features/now-and-next), [Share kits](/features/share-kits) and [Session check-in](/features/session-check-in#permissions).
- **Call for speakers set-up and decisions** need `events.manage` (`speakerCallOrganiser`); no co-organiser grant reaches them. **Emailing followers** needs the `followers.email` organisation permission ([Follow an organisation](/features/followers)).
- **`MANAGE_VOLUNTEERS` reads crew contact details.** A volunteer coordinator sees crew names, emails and crew roles on the shift board and in the hours CSV, but cannot add, edit or remove crew (`MANAGE_REGISTRATIONS`).
- **`MANAGE_SPONSORS` covers staff passes.** It sets each sponsor's staff pass limit and removes passes (which cancels those tickets); `MANAGE_REGISTRATIONS` does not, and Guests · People refuses to edit or remove them.
- **Live events and series: who can see and register.** On a published event, changing its privacy or whether it is listed publicly needs `events.publish`, like the status (`changesLiveAudience` in `lib/core/events.ts`, checked again under the row lock); on a published series, changing its privacy does too (`app/actions/series.ts`). Drafts are ordinary editing. The Details and series forms grey these controls out on a live event or series without **Publish events**.
- **Attendance confirmation.** Asking guests to confirm and sending reminders need `guests.email`. Turning **Free the place when a guest says No** on or off, and **Share attendance link** for one guest, also need registration management on the event (`canManageRegistrationsFor`: `events.manage`, `guests.manage` or the event's `MANAGE_REGISTRATIONS` grant), because a No can then cancel the registration (`lib/core/attendanceCheck.ts`).
- **Hackathon entries after judging starts.** Once judging has started or results are published, deleting or renaming a team whose project is in the competition, moving someone into it, and removing or moving away its last member or a solo entrant need judging management (`events.manage`), not only registration management (`organiserCompetitionRefusalTx` in `lib/core/submissionLifecycle.ts`, read inside the transaction). See [Teams](/features/teams) and [Hackathon judging](/features/hackathon-judging).
- **Crew shifts at the check-in desk.** `CHECK_IN` checks crew in or out only of a shift happening now, and undoes a shift check-in only within 10 minutes of it and before a check-out (`deskMayChangeShiftAttendance` in `lib/crewShifts.ts`); everything else needs `MANAGE_VOLUNTEERS` on the Shifts board ([Volunteer shifts](/features/volunteer-shifts)).
- **Event groups** (create, edit, publish, questions) need `canManageEvents`, which is `events.manage` (`app/actions/event-groups.ts`), and so do a group's short link create and regenerate (`createEventGroupShortLink`, `regenerateEventGroupShortLink` in `app/actions/shortLink.ts`, `action` rate limit, audited). Adding a live event that isn't **Public** to a published group also needs `events.publish`, because the group page lists it (`LIVE_GROUP_AUDIENCE_ERROR` in `lib/core/eventGroups.ts`). A group's **Remove personal details** needs `guests.removeData` and a sign-in within the last 10 minutes.
- **Removing guests' personal details** for good (`guests.removeData`, owners and admins, never in a custom role): an event's shorter retention period (with `events.manage`) and an event group's **Remove personal details**. It covers these targeted tools only, not deleting an event or group.
- **A recent sign-in** (10 minutes, `hasRecentAuthentication` in `lib/reauth.ts`, with the usual **Sign in again** prompt) is needed to remove a member, to invite a co-organiser or change or remove their access, to save the organisation's retention policy, and for a group's **Remove personal details**, as for role changes. It is checked before any rate-limit budget is spent. Changing and removing co-organiser access use the general `action` budget, not the `invite` one.

### Organisation helpers (`lib/permissions.ts`, `lib/permissionCatalogue.ts`)

Every organisation-level check names one catalogue permission. There is no role-rank helper: `hasRoleAtLeast`, `isOrgAdmin`, `requireOrgRole`, `guardOrgRole` and `canCreateEvent` are gone, and `tests/unit/permission-catalogue.test.ts` fails on a new direct role comparison that enforces access.

| Function | Signature | Use it when |
| --- | --- | --- |
| `getMembership` | `(userId: string, organisationId: string) => Promise<OrgMembership \| null>` | You already have the organisation id. Loads the membership **with** its custom role (`CUSTOM_ROLE_GRANT_SELECT`), read from the database on every request. The usual first step in a Server Action or core |
| `hasOrgPermission` | `(membership, permission: OrgPermission) => boolean` | The check. No membership holds nothing |
| `hasAnyOrgPermission` | `(membership, permissions: readonly OrgPermission[]) => boolean` | Any-of checks |
| `orgPermissionsFor` | `(membership) => ReadonlySet<OrgPermission>` | The full set, for capability objects and diffs |
| `orgPermissionsCoverGrant` | `(held, grant: EventPermission) => boolean` | Whether organisation permissions stand in for a co-organiser grant |
| `membershipsHoldingWhere` | `(organisationId, permission) => Prisma.MembershipWhereInput` | The same rule as a query filter over many members |
| `canManageEvents`, `canCreateEvents`, `canPublishEvents`, `canManageWebhooks`, `canManageEmailTemplates`, `canManageIntegrations`, `canManageMembers`, `canManageApiAccess`, `canManageRetention`, `canRemoveGuestData`, `canDeleteOrg` | `(m: OrgMembership \| null) => boolean` | One-line wrappers for `events.manage`, `events.create`, `events.publish`, `webhooks.manage`, `emailTemplates.manage`, `integrations.manage`, `members.roles`, `api.manage`, `org.retention`, `guests.removeData`, `org.delete`. See [Organisation email templates](/features/email-templates) and [Retention policies](/features/retention-policies); an event's shorter retention period needs `canManageEvents` and `canRemoveGuestData` |
| `isUserEmailVerified` | `(userId: string) => Promise<boolean>` | Mutation gates that need a verified inbox. It reads the database because the JWT can be stale |
| `requireAuth` | `() => Promise<Session & { user: { id: string } }>` | Pages and actions that need a signed-in user. Redirects to `/login` |
| `requireOrgPermission` | `(orgSlug: string, permissions: OrgPermission \| readonly OrgPermission[]) => Promise<OrgAccessContext>` | Pages (and some actions) that need at least one of the permissions. Redirects to `/dashboard` (no organisation or membership) or `/dashboard/:orgSlug` (permission missing) |
| `requireOrgMembership` | `(orgSlug: string) => Promise<OrgAccessContext>` | `requireOrgPermission(orgSlug, "org.view")` |
| `requireOrgDashboardAccess` | `(orgSlug: string) => Promise<… & { membership: OrgMembership \| null; isCollaborator: boolean }>` | Organisation dashboard pages that collaborators may also open |
| `requireSuperAdmin`, `requireSuperAdminMfa` | `() => Promise<Session & …>` | Super-admin pages and actions. Unauthorised users get `notFound()` |
| `superAdminEmailFor` | `(userId: string) => Promise<string \| null>` | Checking super-admin identity without the MFA step |

The settings pages for these areas check their catalogue permission in their own layouts (`guardOrgPermission`), because the Settings layout admits anyone holding any settings permission. AI assistants (MCP) are governed by `mcp.manage` (owner only, checked by `lib/core/mcpSettings.ts` and the connected-members list), and an assistant connected through OAuth gets only the scopes the member's current permissions allow ([MCP server](/api/mcp#scopes-and-permissions)). Machine API clients have no membership at all: they act through explicit scopes, and the cores check those for an API-client actor ([Mutation cores](/architecture/mutation-cores#actors-people-and-api-clients)).

::: tip Redirect or return?
The `require*` helpers call `redirect()` or `notFound()`, which suits pages. In Server Actions and cores, prefer resolving the organisation yourself, calling `getMembership` and `hasOrgPermission`, and returning a UI-safe `ActionResult` error. `requireBroadcastContext` in `lib/core/broadcasts.ts` shows this: unknown organisation gives "Organisation not found.", no `guests.email` gives "You do not have permission to email attendees.", and an event outside the organisation gives "Event not found.".
:::

### Event and series helpers (`lib/eventAccess.ts`)

```ts
export async function canAccessEvent(params: {
  userId: string;
  organisationId: string;
  eventId?: string;
  eventSeriesId?: string;
  permission: EventPermission;
})
```

- **`canAccessEvent`** returns `false` unless exactly one of `eventId` or `eventSeriesId` is given and the target belongs to `organisationId`. A membership whose permissions cover the grant passes (`events.manage` for every grant, `guests.manage` for the guest grants). Anyone else needs a collaborator row on that exact target whose `permissions` include `permission`. Use it for every grant-gated operation (`CHECK_IN` in `lib/core/checkin.ts`, `EDIT_DETAILS` for page content, `PUBLISH_AND_SCHEDULE` for the programme, `MANAGE_INVITATIONS` for invites).
- **`canViewEventDashboard({ userId, organisationId, eventId? | eventSeriesId? })`** checks for any membership, or any grant on the target. Use it for opening a dashboard, not for acting.
- **`canManageRegistrationsFor({ userId, organisationId, eventId? | eventInstanceId? })`** is for the guest list. For a standalone event it is `canAccessEvent(… MANAGE_REGISTRATIONS)`. For a series occurrence it looks up the instance's series and checks the series-level grant. Every RSVP core uses it, and so does `resolveOrganiserEvent`.

### Context resolvers

These return a small context of ids, or `null`. Callers authenticate first.

| Resolver | Grants access to | Returns |
| --- | --- | --- |
| `resolveOrganiserEvent(userId, organisationSlug, eventId)` (`lib/core/teams.ts`) | `events.manage` / `guests.manage` or `MANAGE_REGISTRATIONS` | `OrganiserEventContext` for teams, crew and team exports |
| `resolveJudgeContext(userId, organisationSlug, eventId)` (`lib/judgingAccess.ts`) | `events.manage` or `JUDGE` | `JudgeContext` with `isAdmin` |
| `resolveJudgingOrganiser(userId, organisationSlug, eventId)` | `events.manage` only | `JudgingOrganiserContext` |

`judgingPermissionsFor(isAdmin, isMember, grant)` (`lib/judgingPermissions.ts`) is the pure rule behind them. `JUDGE` never satisfies any other check, and a non-member whose grants are exactly `[JUDGE]` is `isJudgeOnly`: the dashboard shows only the judging workspace.

### Dashboard guards

Next.js renders a segment's `loading.tsx` as a Suspense boundary around the page but not its own layout. Once the fallback streams, the status is already 200, so a later `notFound()` cannot become a real 404. For that reason every dashboard segment with a `loading.tsx` has a layout that awaits a guard first:

```ts
export default async function CheckInGuardLayout({ children, params }: { … }) {
  const { orgSlug, eventId } = await params;
  await guardEventPermission(orgSlug, eventId, EventPermission.CHECK_IN);
  return children;
}
```

(from `app/dashboard/[orgSlug]/event/[eventId]/check-in/layout.tsx`, props type trimmed)

| Guard (`lib/dashboardGuards.ts`) | Checks |
| --- | --- |
| `guardOrgDashboard(orgSlug)` | Membership or any grant in the organisation |
| `guardOrgPermission(orgSlug, permission \| permissions[])` | `requireOrgPermission`. Pass a module-level array for several, so React's cache recognises repeated calls |
| `guardEventDashboard(orgSlug, eventId)` | Event in the organisation and viewable (a `JUDGE`-only grant counts) |
| `guardEventPermission(orgSlug, eventId, permission)` | Organisation permissions that cover the grant, or that exact grant |
| `guardSeriesDashboard(orgSlug, seriesId)` | Series in the organisation and viewable |
| `guardWebhookEndpoint(orgSlug, endpointId)` | `webhooks.manage` and the endpoint belongs to the organisation |

All are wrapped in React `cache()`, so the page's own identical check is deduplicated. Pages keep their checks as defence in depth. Organisation analytics (`app/dashboard/[orgSlug]/analytics/layout.tsx`) uses `guardOrgPermission(orgSlug, "analytics.view")`, and the Settings segment admits anyone holding one of `ORG_SETTINGS_PERMISSIONS`, each page then checking its own.

### Capability object (UI parity)

`eventCapabilities(viewer, grant)` is a pure function. `viewer` is a built-in role, the set from `orgPermissionsFor` (so custom roles count), or null for a collaborator who is not a member. It returns flags such as `canManageRegistrations`, `canCheckIn`, `canManageCheckInLists` (`EDIT_DETAILS`), `canEditPageContent`, `canManageSchedule`, `canSendEmails` (`guests.email`), `canPublish` (`events.publish`), `canExportAttendees` (`exports.attendees` or the grant), `canManageCollaborators` (`events.collaborators`), `canManageVolunteers`, `canManageSponsors`, `canJudge`, `canManageJudging` and `isJudgeOnly`; `isAdmin` means `events.manage`. `loadEventDashboard` computes it once per request and the dashboard components read it to decide which controls to render. Each flag mirrors the server check of the action behind the control, so the UI never shows a control the server would refuse, nor hides one a grant allows. **The flags are visibility only.** Every action still re-checks. `seriesCapabilities` does the same for series pages.

The mobile API has its own pure equivalent, `eventPermissionsFor(orgPermissions, grant, { submissionsEnabled })`, which takes the caller's `orgPermissionsFor` set. One deliberate difference is that `manageRegistrations` follows only the organisation permissions that cover `MANAGE_REGISTRATIONS` (`events.manage`, `guests.manage`), while the shared RSVP cores also accept the grant. `JUDGE`, `REVIEW_PROPOSALS`, `MANAGE_SPEAKERS`, `MANAGE_SPONSORS` and `MANAGE_VOLUNTEERS` are web-only: `GET /me` leaves them out, and a grant made only of them opens no mobile organiser route (`hasMobileOrganiserPermission`).

### Dashboard home and organisation overview

`/dashboard` and `/dashboard/:orgSlug` list every event and series of the organisations the person belongs to, but attendee data on them follows the event dashboard rule per event. `buildAttendeeScope` in `lib/dashboardAttendeeScope.ts` is built on `eventCapabilities` and `seriesCapabilities`, so the two pages cannot drift from the event dashboard, and the queries are scoped so data the person may not see is never loaded:

| Data | Who sees it |
| --- | --- |
| Registration numbers, fill meters, sign-up activity and attendee names | `events.manage` or `guests.manage`, or `MANAGE_REGISTRATIONS` on that event or series (`canManageRegistrations`) |
| Check-in counts, arrivals and the names at the door | The above, or `CHECK_IN` on that event (`canCheckIn`) |
| Who sent feedback | `events.manage` (`canViewFeedbackResponses`) |
| Programme ("On stage now/next") | Everyone who can see the event |
| Needs you (pending approvals, drafts), management links | Owners and admins, and custom roles with the matching permission (pending-approval counts follow `guests.manage`) |

A plain `MEMBER` without a grant or custom role sees events without attendee names or numbers. Stats count only over the events the person may see, and show "—" when there are none.

### Analytics

| Surface | Who | Check |
| --- | --- | --- |
| Event Analytics tab: key numbers, funnel, sign-ups, the weekday × hour heatmap, lead time and the pace estimate, at the door, check-in lists, attendance replies and reply times, teams, choice-answer counts, page visits, the registration form funnel and **Where people stop** | `events.manage` / `guests.manage`, or `MANAGE_REGISTRATIONS` on the event | `canViewAnalytics` (the registrations capability), at page render. Counts only, never names, tokens or typed answers (`lib/eventDashboard/analytics.ts`, `timing.ts`, `lib/pageAnalytics/read.ts`, `lib/formAnalytics/read.ts`) |
| **How the door ran** (check-ins and undos, busiest minute, best five minutes, desk, app, station and offline, number of staff, each day, each list) | `events.manage` / `guests.manage`, or `MANAGE_REGISTRATIONS` | `canViewAnalytics`; counted in PostgreSQL from check-in history, no guest data (`lib/eventDashboard/doorOps.ts`) |
| **Who checked people in** (check-ins and undos per team member, by name, never email) | `events.manage` | `permissions.isAdmin`; names are loaded only then. Others with the tab see only the number of people |
| **Live now** card and `GET /api/events/:eventId/analytics/live` | `events.manage` / `guests.manage`, or `MANAGE_REGISTRATIONS` on the event | Route: session, organisation from the event row, `eventCapabilities(...).canViewAnalytics` derived on the server; `analyticsLive` limit (60 a minute per user) before any lookup; counts only, `private, no-store`; the same empty `404` for signed-out callers, malformed or unknown ids, other organisations' events and viewers without the capability |
| **Sign-ups, cancellations and the waitlist** (registration status history) | `events.manage` / `guests.manage`, or `MANAGE_REGISTRATIONS` | `canViewAnalytics`; one event's rows, counts and durations only, never registration ids, names or emails (`lib/eventDashboard/statusHistory.ts`) |
| **Compared with your other events** (titles and counts of the organisation's other events) | `analytics.view` | `canCompareEvents`, every query scoped by the organisation id (`lib/eventDashboard/benchmarks.ts`). A collaborator's grant covers one event only, so they don't see it |
| **Emails** card on the Analytics tab | Totals: everyone with the tab. The latest three emails by subject: `guests.email` | `canViewAnalytics`, and `canSendEmails` for the subjects (`lib/eventDashboard/emailReach.ts`) |
| Feedback tab **Responses** summary (response rate, responses per day, rating and choice counts) | `events.manage` | `canViewFeedbackResponses`; answers only, never joined to registrations (`lib/eventDashboard/feedback.ts`) |
| Series **How each date went** (going, waitlist, checked in, turnout, how far ahead people signed up) | `events.manage` / `guests.manage`, or `MANAGE_REGISTRATIONS` on the series | `canManageRegistrations`; counts only, kept to the series (`loadSeriesOccurrenceStats`, `loadSeriesLeadTimes`) |
| Event group **How the group is going**, its **Page visits** card and its **Registration form** and **Where people stop** cards (`/dashboard/:orgSlug/groups/:groupId`) | `events.manage` | The page's `requireOrgPermission(events.manage)`; the group is found inside the organisation (another organisation's group is a 404) before any loader runs. `loadGroupAnalytics` (`lib/eventGroupAnalytics.ts`) returns counts only, with buckets of 1 to 4 people shown as "fewer than 5"; `loadGroupFormFunnel` and `loadGroupFieldDropOff` (`lib/formAnalytics/read.ts`) return counts per step and question key only. A grouped event's Analytics tab shows a note in place of its form cards, with a link to the group's page for `events.manage` holders only |
| Organisation analytics (`/dashboard/:orgSlug/analytics`) and its sidebar link | `analytics.view` | Segment layout `guardOrgPermission(analytics.view)` and the page's own `requireOrgPermission(analytics.view)`; every query scoped by the organisation id. Filters only narrow: a group filter is resolved inside the organisation (another organisation's id is ignored), and "returning" means an earlier place in this organisation only. `orgAnalyticsView` soft limit (120 loads a minute per user, then a notice instead of the numbers) |
| Organisation analytics CSV (`/api/exports/orgs/:orgSlug/analytics`) | `analytics.view` | `hasOrgPermission(membership, "analytics.view")` in the route; strict parsing of every parameter; `orgAnalyticsExport` rate limit (20 an hour per user); audited as `ORG_ANALYTICS_EXPORTED` with the period, basis, zone, filter names and row count, never filter values; an empty `404` for every refusal and any malformed parameter |
| Super admin → Adoption, and the switch **Count page visits and registration form use** | Super-admin | `requireSuperAdminMfa` in the page and in `setPageAnalyticsEnabled` |

See [Analytics](/features/analytics).

### Grants and invites follow membership

Access changes take effect in the same transaction as the change that causes them. Removal, leaving and co-organiser invite acceptance all lock the affected `User` row first (`lockUserRow` in `lib/memberInviteCleanup.ts`), so an acceptance racing a removal either commits first (and its grant is then removed) or finds the invites gone.

- **Removing a member or a member leaving** deletes their `EventCollaborator` grants on the organisation's events and series and unused co-organiser invites addressed to their email there (`removeCoOrganiserAccess`; the count is recorded in the audit metadata as `coOrganiserGrantsRemoved`). The remove dialog says how many co-organiser roles end.
- **Removing, demoting to member, or the leaving of an owner or admin** deletes the unused organisation invite links and co-organiser invites they created (`revokeInvitesCreatedBy`; the count is recorded in the audit metadata as `invitesRevoked`).
- **A role change, a custom role edit or archive** deletes only the kind of invite the person can no longer create (`revokeInvitesForLostPermissions` in `lib/core/organisationRoles.ts`): member links when they lose `members.invite`, co-organiser invites when they lose `events.collaborators`. A role assignment locks the person's `User` row like removal does.
- **Revoking or changing a co-organiser grant** deletes unused invites for that person on that event or series. A new invite replaces earlier unused ones for the same email and target, and accepting one retires the others (`retireCollaboratorInvites`).
- **Acceptance refuses an invite created before the grant's last change** (`EventCollaborator.updatedAt`), so an older invite can neither restore revoked access nor widen narrowed grants. It compares the invite's email with the signed-in account's email.
- **Organisation invite links are stored hashed.** Only a SHA-256 digest is kept (`OrganisationInvite.tokenHash`, `lib/organisationInviteToken.ts`). The link is shown once, when it is created, and the Members page lists open links without URLs. The legacy `token` column holds a `hashed:` placeholder until a later release drops it.

### When a member loses access

What a member set up stops with their power to set it up. One module, `lib/core/memberAccessCleanup.ts`, is called inside the transaction of every path where a member loses an organisation permission:

| Path | Function | Permissions treated as lost |
| --- | --- | --- |
| Removed (`removeMember`) | `endMembershipAccess` | All |
| Leaves (`leaveOrganisation`) | `endMembershipAccess` | All |
| Account deleted (`deleteAccountNow`, for each organisation they were still in) | `endMembershipAccess` | All |
| Role changed (`setMemberRole`) | `cleanUpLostPermissions` | The difference between the old and new role |
| Custom role edited or archived (`updateOrganisationRole`, `archiveOrganisationRole`) | `cleanUpLostPermissions`, for every member holding the role | What the role no longer gives |

Each rule is keyed to the permission the object needs, and every query carries the organisation id, so the same person's objects in another organisation, and other members' objects, are never touched. A member who keeps the permission through a custom role keeps what they set up.

| Lost permission | What happens | Audit |
| --- | --- | --- |
| `integrations.manage` | Every connection the member made (`IntegrationConnection.connectedByUserId`) is disconnected through the ordinary disconnect path (`lib/integrations/disconnect.ts`): stored credentials, syncs, row maps and the quota window are deleted in the transaction. The provider is not asked to revoke the grant ([Integrations](/features/integrations#when-the-member-who-connected-it-loses-access)). Copies already made stay in the outside service | `INTEGRATION_DISCONNECTED` per connection (`automatic: true`) |
| `webhooks.manage` | Every endpoint the member answers for (`WebhookEndpoint.createdByUserId`) is **paused**, not deleted: `enabled = false`, `disabledReason = "creator_lost_access"`, queued deliveries marked failed. The webhooks page shows **Paused: needs review**; anyone holding `webhooks.manage` turns it back on and answers for it from then on. Because no custom role can hold `webhooks.manage`, every role change, custom role edit or archive that leaves the member without it pauses their endpoints (`lostAfterChange`), and delivery checks the recorded creator before each send and pauses the endpoint the same way (`pauseEndpointIfCreatorLostAccess`, called from `lib/webhooks/delivery.ts`) ([Webhooks](/api/webhooks#when-the-member-who-answers-for-an-endpoint-loses-access)) | `WEBHOOK_ENDPOINT_PAUSED` per endpoint (host, `automatic: true`) |
| `events.collaborators` | The member's unused co-organiser invites are deleted (above). Grants they already **gave** to other accounts are other people's access and are never deleted automatically: `EventCollaborator.grantedByUserId` records who gave each grant (the creator of the accepted invite, or whoever last changed or confirmed it), and grants whose giver no longer holds `events.collaborators` are listed for review on the Members page and marked **Needs review** in the event's co-organisers card (`loadCollaboratorGrantsForReview`). Someone who manages co-organisers chooses **Keep access** (`confirmEventCollaborator` in `app/actions/event-collaborators.ts`, which makes them the recorded giver) or **Remove access** | `coOrganiserGrantsToReview` on the membership event; `EVENT_COLLABORATOR_CONFIRMED` on keep |
| `members.invite` | The member's unused invite links are deleted (above) | `invitesRevoked` |
| `api.manage` | Nothing stops: machine API clients belong to the organisation. Active clients the member created are counted so the owners can rotate credentials | `apiClientsKept` |

The membership's own audit event (`MEMBER_REMOVED`, `ORGANISATION_MEMBER_LEFT`, `MEMBERSHIP_ROLE_CHANGED`, `ORGANISATION_ROLE_UPDATED`, `ORGANISATION_ROLE_ARCHIVED`, or `MEMBER_ACCESS_ENDED` with no actor for an account deletion) carries the counts: `integrationsDisconnected`, `integrationSyncsStopped`, `webhooksPaused`, `coOrganiserGrantsToReview`, `apiClientsKept`. Audit metadata holds counts, provider names and webhook hosts only. When anything was disconnected or paused, or needs review, every other owner gets a `member-access-notice` email (essential; counts only, never who the member was; dropped at delivery unless the recipient still owns the organisation). The remove and role-change dialogs say what will stop.

`grantedByUserId` is nullable and was not backfilled (migration `20270212060000_collaborator_granted_by`): grants made before it was recorded have no giver and are never listed for review. It has no foreign key, so a grant still shows for review after its giver's account is deleted. A grant leaves the review list when it is kept, changed or removed, and when its giver holds `events.collaborators` again.

Creating a connection, a webhook endpoint, a member invite link or a co-organiser invite, and taking a webhook endpoint over (changing its URL or event types, rotating its secret, turning it on), read the member's permission again inside the transaction, under the member's `User` row lock and their custom role `FOR SHARE` (`memberStillHolds` in `lib/memberInviteCleanup.ts`). One that races a removal, leaving or role change either commits first and is cleaned up, or is refused. Disconnecting deletes one `IntegrationSyncRow` per registration per sync by cascade, so these transactions pass an explicit 60-second limit (`MEMBERSHIP_CHANGE_TRANSACTION`) instead of Prisma's default.

## Invariants

- **Name the permission.** Check organisation access with `hasOrgPermission` / `requireOrgPermission` / `guardOrgPermission` on a membership loaded with its custom role (`getMembership`), never by comparing roles.
- **Resolve the organisation from the slug (or the machine credential), never from a client-supplied organisation id**, then re-read every target with an `organisationId` predicate. A foreign id must behave like an unknown one.
- **UI visibility is never authorisation.** Every Server Action and route handler checks access itself.
- **Grants are exact.** Never write `has(A) || has(B)` to let one grant stand in for another, and never let `JUDGE` or `REVIEW_PROPOSALS` satisfy any check outside its own workspace. `tests/unit/event-capabilities.test.ts` and `tests/unit/judging-permissions.test.ts` pin the rules.
- **Standalone grants never reach a series, and series grants never reach a standalone event.** `canAccessEvent` takes exactly one target.
- **Refusals on dashboard pages are real HTTP statuses** (404, or 307 to `/dashboard`, the organisation or sign-in). Put any new `loading.tsx` below a guard layout. `tests/unit/dashboard-loading-boundaries.test.ts` checks this.
- **Saved views are not grants.** A view only selects filters; the list's own check runs first.
- **Attendee data is scoped in the query, not hidden in the UI.** The dashboard home and organisation overview load only what `lib/dashboardAttendeeScope.ts` allows.
- **A membership change and the grants and invites it ends commit together**, after locking the person's `User` row.
- **What a member set up stops with the permission it needs**, in the same transaction and bound to the organisation: connections are disconnected, webhook endpoints paused, and co-organiser grants they gave listed for review, never deleted. A new kind of member-created object that keeps acting on its own gets a rule in `lib/core/memberAccessCleanup.ts`.
- **Super-admin is not an organisation role.** Every super-admin page calls `requireSuperAdminMfa()` itself.

## Making changes

- **Gate a new event action by a grant:** in the core or action, resolve the organisation, call `canAccessEvent({ …, permission: EventPermission.X })`, and return an error such as "You do not have permission to …" (the wording also maps to mobile `FORBIDDEN`). Add or reuse a flag in `eventCapabilities` and use it in the component. Add the row to `docs/PERMISSIONS.md` and a case to `tests/unit/event-capabilities.test.ts`.
- **Gate a new organisation operation:** pick (or add) a catalogue permission and check it with `hasOrgPermission` in the core and `requireOrgPermission` or `guardOrgPermission` on the page. See [Custom roles](/features/custom-roles#making-changes).
- **Add a new grant:** add the enum value to `EventPermission` with a migration (record it in the rollback notes, because the old release cannot read it), add its entry to `ORG_PERMISSIONS_COVERING_GRANT`, extend `eventCapabilities`, the collaborator invite UI and presets, and decide whether the mobile contract knows it (`eventPermissionSchema`; otherwise it is web-only). If the enum value ships before its screen, list it in `RESERVED_EVENT_GRANTS` so nobody can be given it yet. See [Change the schema](/guides/change-the-schema).
- **Add a guarded dashboard page with a loading screen:** add a `layout.tsx` in the same segment that awaits the matching `guard*`, then add the `loading.tsx`. See [Add a page or route](/guides/add-a-page-or-route).

## Testing

| What | File |
| --- | --- |
| Permission catalogue and custom roles | `tests/unit/permission-catalogue.test.ts`, `tests/unit/custom-roles.test.ts`, `tests/integration/permission-catalogue.db.test.ts`, `tests/integration/custom-roles.db.test.ts` |
| Capability table | `tests/unit/event-capabilities.test.ts` |
| Grant checks | `tests/unit/event-access.test.ts`, `tests/integration/collaborator-permissions.db.test.ts` |
| Judging roles | `tests/unit/judging-permissions.test.ts` |
| Loading boundaries | `tests/unit/dashboard-loading-boundaries.test.ts` |
| Super-admin | `tests/unit/super-admin-permissions.test.ts`, `tests/unit/super-admin-page-guards.test.ts` |
| Dashboard home scope | `tests/unit/dashboard-attendee-scope.test.ts`, `tests/integration/dashboard-member-scope.db.test.ts`, `tests/integration/dashboard-member-guest-data.db.test.ts` |
| Grants and invites after membership changes | `tests/integration/access-after-removal.db.test.ts`, `tests/integration/member-invite-cleanup.db.test.ts`, `tests/integration/collaborator-stale-invites.db.test.ts`, `tests/integration/org-invite-token-hash.db.test.ts` |
| Walk-in permissions | `tests/unit/walk-in-rules.test.ts`, `tests/integration/walk-in-entry.db.test.ts`, `tests/integration/standalone-walk-ins.db.test.ts` |
| Help audiences | `tests/unit/help-access.test.ts` |

```bash
npx vitest run tests/unit/event-capabilities.test.ts tests/unit/event-access.test.ts
npm run test:integration
```

## Further reading

- [PERMISSIONS.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/PERMISSIONS.md) (full matrix), [SECURITY.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/SECURITY.md#authorization-and-tenancy), [HACKATHON.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/HACKATHON.md)
- [Custom roles & permission catalogue](/features/custom-roles), [Mutation cores](/architecture/mutation-cores), [Auth and sessions](/architecture/auth-and-sessions), [Add a page or route](/guides/add-a-page-or-route), [Security checklist](/reference/security-checklist)
