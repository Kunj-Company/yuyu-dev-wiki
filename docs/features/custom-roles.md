# Custom roles & the permission catalogue

Every organisation-level check in Yuyu names one permission from a fixed catalogue (`lib/permissionCatalogue.ts`). The built-in roles (`OWNER`, `ADMIN`, `MEMBER`) are sets of catalogue permissions, and an owner can define **custom roles**: further sets, drawn from the same catalogue, that a member holds on top of `org.view`. **Co-organiser presets** are saved sets of event grants that fill in the co-organiser invite form. This page covers all three. The helper functions and how grants combine with organisation permissions are on [Tenancy & permissions](/architecture/permissions).

## Key files

| Path | Role |
| --- | --- |
| `lib/permissionCatalogue.ts` | `ORG_PERMISSION_CATALOGUE` (id, label, description, group, `grantable`), `BUILT_IN_ROLE_PERMISSIONS`, `GRANTABLE_ORG_PERMISSIONS`, `orgPermissionsFor`, `hasOrgPermission`, `hasAnyOrgPermission`, `ORG_PERMISSIONS_COVERING_GRANT`, `orgPermissionsCoverGrant`, `ORG_SETTINGS_PERMISSIONS`, `diffOrgPermissions`, `RESERVED_EVENT_GRANTS`. Pure and type-only on Prisma, so client components can read labels from it |
| `lib/permissions.ts` | `getMembership` (loads the membership **with** its custom role), `membershipsHoldingWhere` (the same rule as a Prisma filter), `requireOrgPermission`, `requireOrgMembership`, and one-line wrappers such as `canManageEvents` |
| `lib/dashboardGuards.ts` | `guardOrgPermission(orgSlug, permission \| permissions[])`, the `cache()`d page guard |
| `lib/organisationRoleRules.ts` | Zod schemas and limits shared by the actions, the cores and the forms: `MAX_CUSTOM_ROLES = 25`, `MAX_COLLABORATOR_PRESETS = 30`, names up to 60 characters, descriptions up to 300, reserved names |
| `lib/core/organisationRoles.ts` | `createOrganisationRole`, `updateOrganisationRole`, `archiveOrganisationRole`, `restoreOrganisationRole`, `setMemberRole`, `revokeInvitesForLostPermissions`, and the preset cores |
| `app/actions/organisation-roles.ts` | Thin Server Actions for Settings → Roles: sign-in, the `action` rate limit, input parsing, a recent sign-in for role changes |
| `app/actions/membership.ts` | `updateMemberRole` (calls `setMemberRole`), `removeMember` |
| `app/actions/org-invites.ts`, `lib/inviteAcceptance.ts` | Invite links that carry a custom role, and accepting them |
| `app/dashboard/[orgSlug]/settings/roles/page.tsx`, `components/org-roles/RolesManager.tsx`, `PresetsManager.tsx` | Settings → Roles |
| `prisma/migrations/20270204100000_custom_roles/migration.sql` | `OrganisationRole`, `CollaboratorPreset`, `Membership.customRoleId`, `OrganisationInvite.customRoleId` and their CHECKs |

## How it works

### The catalogue

Each permission has a stable id of the form `<area>.<action>`, a label, a one-sentence description, a group (Organisation, Events, Guests, Insights, People, Integrations) and a `grantable` flag. Ids are stored in custom roles, so **never rename one**.

| Permission | Owner | Admin | Member | Custom roles |
| --- | --- | --- | --- | --- |
| `org.view` (see the organisation, every event dashboard read-only, the member list) | Yes | Yes | Yes | Always included |
| `org.settings` (organisation profile, logo, the wallet passes switch) | Yes | Yes | — | Grantable |
| `org.delete` | Yes | — | — | Never |
| `org.retention` | Yes | — | — | Never |
| `org.transferOwnership` (reserved; no screen yet) | Yes | — | — | Never |
| `events.create` | Yes | Yes | — | Grantable |
| `events.manage` (edit, clone, delete every event, series and event group; stands in for every co-organiser grant) | Yes | Yes | — | Grantable |
| `events.publish` | Yes | Yes | — | Grantable |
| `events.collaborators` (co-organisers and presets) | Yes | Yes | — | Never |
| `guests.manage` (stands in for `MANAGE_REGISTRATIONS`, `MANAGE_INVITATIONS` and `CHECK_IN` on every event) | Yes | Yes | — | Grantable |
| `guests.email` (broadcasts, attendance confirmation, **Send push**) | Yes | Yes | — | Grantable |
| `followers.email` | Yes | Yes | — | Grantable |
| `exports.attendees` (guest CSV downloads) | Yes | Yes | — | Grantable |
| `guests.removeData` (an event's shorter retention period, an event group's **Remove personal details**) | Yes | Yes | — | Never |
| `analytics.view` | Yes | Yes | — | Grantable |
| `members.invite` | Yes | Yes | — | Grantable |
| `members.remove` | Yes | Yes | — | Grantable |
| `members.roles` (change roles, Settings → Roles) | Yes | — | — | Never |
| `webhooks.manage` | Yes | Yes | — | Never |
| `api.manage` | Yes | — | — | Never |
| `mcp.manage` | Yes | — | — | Never |
| `emailTemplates.manage` | Yes | Yes | — | Grantable |
| `integrations.manage` | Yes | Yes | — | Never |

Not grantable means: owner-only permissions; `events.collaborators`, because its holder could hand themselves any event grant; `guests.removeData`, because removed details can't be restored; `webhooks.manage`, because an endpoint sends registration events to an address its holder chooses; and `integrations.manage`, because it copies guests' details out of Yuyu. The roles editor shows them greyed out. A role saved while `webhooks.manage` was grantable keeps the id in its stored list, where it grants nothing. So **no custom role can reach more than an admin**. The full table with every server check that enforces each permission is the "Organisation permission catalogue" section of [PERMISSIONS.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/PERMISSIONS.md#organisation-permission-catalogue). `tests/unit/permission-catalogue.test.ts` pins the docs table to the catalogue.

### Resolving a membership's permissions

```ts
// lib/permissionCatalogue.ts
export function orgPermissionsFor(membership: OrgPermissionSubject | null | undefined): ReadonlySet<OrgPermission> {
  if (!membership) return new Set<OrgPermission>();
  if (membership.role !== "MEMBER") return orgPermissionsForRole(membership.role);
  const custom = membership.customRole;
  if (!custom || custom.archivedAt || custom.organisationId !== membership.organisationId) return MEMBER_BASE;
  const extra = grantableOrgPermissions(custom.permissions);
  if (extra.length === 0) return MEMBER_BASE;
  return new Set<OrgPermission>([...MEMBER_BASE, ...extra]);
}
```

- Owners and admins hold their fixed sets whatever is stored.
- A member holds `org.view`, plus the **grantable, known** ids of their custom role, only while the role is active and belongs to the same organisation. An unknown id, a non-grantable id written straight into the database, or a typo grants nothing (`grantableOrgPermissions`).
- No membership holds nothing. A co-organiser who is not a member holds no organisation permission; their access comes only from `EventCollaborator` grants.
- `OrgPermissionSubject.customRole` is a required key, so loading a membership without its custom role is a type error rather than a silent refusal. Select it with `CUSTOM_ROLE_GRANT_SELECT`, as `getMembership` does.
- The membership is read from the database on every request, never from the session token, so a role change applies to the next request on the web and in the mobile API.

`membershipsHoldingWhere(organisationId, permission)` is the same rule as a Prisma `where`, for queries over many people (judge eligibility, the push approval digest).

### Custom roles (`OrganisationRole`)

| Field | Notes |
| --- | --- |
| `name` | 1 to 60 characters (CHECK). Active names are unique per organisation ignoring case (partial unique index `OrganisationRole_organisationId_active_name_key` on `lower("name") WHERE "archivedAt" IS NULL`). Names that read as a built-in role (owner, admin, administrator, member, co-organiser, collaborator) are refused |
| `description` | Up to 300 characters |
| `permissions` | `TEXT[]` of catalogue ids, at most 64 (CHECK). Stored as text so a catalogue change needs no enum migration |
| `archivedAt` | Set when archived; the row stays so it can be restored |

- **Members only.** `Membership.customRoleId` and `OrganisationInvite.customRoleId` are paired with the Member role by CHECKs (`Membership_custom_role_member_only`, `OrganisationInvite_custom_role_member_only`). Making someone an admin clears their custom role; `setMemberRole` refuses an admin with a custom role.
- **Who manages them.** Creating, editing, archiving and restoring roles and assigning them need `members.roles` (the owner) and a sign-in within the last 10 minutes (`hasRecentAuthentication`, `lib/reauth.ts`). Every core re-reads the actor's membership itself.
- **At most 25 active roles** per organisation, counted under the `Organisation` row lock.
- **Editing is compare-and-set.** The editor sends the role's `updatedAt` as `expectedUpdatedAt`; a save on top of a newer version is refused ("This role changed since you opened it"). The editor shows who gains and loses what before saving, and the Members page shows the same diff when assigning a role to one person.
- **Archiving** returns every holder to the plain Member role at once and takes the role off unused invite links (they then add a plain Member). **Restoring** gives it back to nobody, and is refused while another active role has the name.
- **Invites.** Anyone with `members.invite` creates plain Member links. Choosing a custom role for an invite link is assigning it, so it also needs `members.roles`. The newcomer joins with the role only if it is still active and in the same organisation when they accept (`lib/inviteAcceptance.ts` takes the role row `FOR SHARE`).

### Losing a permission revokes invites and stops what the member set up

`revokeInvitesForLostPermissions(tx, organisationId, userIds, lost)` runs in the same transaction as a role edit, an archive or a reassignment. Losing `members.invite` deletes the unused organisation invite links those people created; losing `events.collaborators` deletes their unused co-organiser invites. Accepted invites and existing grants are left alone. The count is recorded as `invitesRevoked` in the audit metadata.

The same transaction calls `cleanUpLostPermissions` (`lib/core/memberAccessCleanup.ts`) for the people concerned and the permissions they lost: losing `integrations.manage` disconnects the integration connections they made, losing `webhooks.manage` pauses the webhook endpoints they answer for (since no custom role holds it, any edit, archive or reassignment that leaves a member without it counts as losing it, `lostAfterChange`, and delivery also pauses such an endpoint before its next send), and losing `events.collaborators` lists the co-organiser grants they gave for review. A member who keeps the permission through their new role keeps what they set up. See [Permissions](/architecture/permissions#when-a-member-loses-access).

### Locking

| Change | Locks |
| --- | --- |
| Create a role | `Organisation` row `FOR UPDATE` (count and name checks) |
| Edit, archive | The role row `FOR UPDATE` |
| Restore | `Organisation`, then the role row |
| Assign a role (`setMemberRole`) | The target's `User` row (`lockUserRow`, the same lock as removal and leaving), then the role row `FOR SHARE`, so an assignment can't land on a role being archived |
| Remove a member (`removeMember`) | Both people's `User` rows in id order, then their custom roles `FOR SHARE`, then re-checks `members.remove` and the target rules |

Target rules are not permissions and stay next to the check (`lib/memberRemoval.ts`, `lib/core/organisationRoles.ts`): nobody removes or changes the owner, an admin removes anyone with the Member role, and a custom role holding `members.remove` removes only plain members (no active custom role).

### Co-organiser presets (`CollaboratorPreset`)

A named set of 1 to 16 `EventPermission` values (CHECK), unique by name per organisation, at most 30 per organisation. Anyone with `events.collaborators` manages them in Settings → Roles (no recent sign-in needed), and the co-organiser invite form offers them as **Start from a preset**. Picking one only fills in the form: grants never link back to a preset, so editing or deleting it changes nobody's access. Presets and invites refuse anything in `RESERVED_EVENT_GRANTS` (empty today).

### Audit actions

| Action | Metadata |
| --- | --- |
| `ORGANISATION_ROLE_CREATED` | `permissions` (comma-joined ids) |
| `ORGANISATION_ROLE_UPDATED` | `gained`, `lost` (comma-joined ids), `members` (holder count), `invitesRevoked`, and the access-loss counts when any (`integrationsDisconnected`, `integrationSyncsStopped`, `webhooksPaused`, `coOrganiserGrantsToReview`, `apiClientsKept`) |
| `ORGANISATION_ROLE_ARCHIVED` | `members`, `invitesRevoked`, the access-loss counts when any |
| `ORGANISATION_ROLE_RESTORED` | None |
| `MEMBERSHIP_ROLE_CHANGED` | `role`, `customRoleId`, `gained`, `lost`, `invitesRevoked` and the access-loss counts when any |
| `ORGANISATION_INVITE_CREATED` | `customRoleId` when the link carries one |
| `COLLABORATOR_PRESET_CREATED`, `_UPDATED`, `_DELETED` | None |

No names or emails go into the metadata.

## Invariants

- **A check names the permission it needs.** There is no role-rank helper (`hasRoleAtLeast`, `isOrgAdmin`, `requireOrgRole` and `guardOrgRole` are gone). Use `hasOrgPermission`, `requireOrgPermission` or `guardOrgPermission`. `tests/unit/permission-catalogue.test.ts` scans `app/`, `components/` and `lib/` and fails on a new direct role comparison that enforces access; the files allowed to compare roles (display labels and target rules) are listed in PERMISSIONS.md.
- **Load the custom role with the membership.** Use `getMembership` or `CUSTOM_ROLE_GRANT_SELECT`; the type makes a bare membership an error.
- **No escalation.** Never make an owner-only permission, `events.collaborators`, `guests.removeData`, `webhooks.manage` or `integrations.manage` grantable. `orgPermissionsFor` ignores them even if stored.
- **Custom roles are for members.** The database CHECKs enforce it.
- **Never rename a catalogue id.** Stored roles refer to it; a renamed id would silently grant nothing.
- **Access changes and the invites they end commit together.**

## Making changes

**Add an organisation permission**

1. Add the entry to `ORG_PERMISSION_CATALOGUE` (label, description, group, `grantable` and `notGrantableReason` when false). Key order is display order.
2. Add it to the built-in sets (`ADMIN_PERMISSIONS` or `OWNER_ONLY_PERMISSIONS`).
3. Check it with `hasOrgPermission` in the core and `requireOrgPermission` / `guardOrgPermission` on pages. If it opens a Settings page, add it to `ORG_SETTINGS_PERMISSIONS`.
4. Add the row to the catalogue table in `docs/PERMISSIONS.md`, and cases to `tests/unit/permission-catalogue.test.ts` and `tests/integration/permission-catalogue.db.test.ts`.

**Let an organisation permission cover a new event grant**: add the grant to `ORG_PERMISSIONS_COVERING_GRANT` (every grant must have an entry; `events.manage` covers all of them).

## Testing

| Test | Covers |
| --- | --- |
| `tests/unit/permission-catalogue.test.ts` | Catalogue shape, built-in sets, docs table parity, the direct-role-check scan |
| `tests/unit/custom-roles.test.ts` | `orgPermissionsFor` edge cases (stored non-grantable ids, archived or foreign roles), schemas, reserved names, diffs, grant cover, dashboard capabilities for custom roles |
| `tests/integration/permission-catalogue.db.test.ts` | Every built-in role against the real server checks |
| `tests/integration/custom-roles.db.test.ts` | Owner-only management after a recent sign-in, unique names, foreign ids, stale edits, assignment, archiving (and racing it), invites revoked, invite links with a role, removal rules, checks repeated under the row lock, presets |
| `tests/e2e/custom-roles.spec.ts` | Creating and assigning a role with the diff, the member's access following; a preset filling in the invite form |

```bash
npx vitest run tests/unit/permission-catalogue.test.ts tests/unit/custom-roles.test.ts
npm run test:integration -- tests/integration/permission-catalogue.db.test.ts tests/integration/custom-roles.db.test.ts
```

## Further reading

- [PERMISSIONS.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/PERMISSIONS.md) ("Organisation permission catalogue", "Custom roles", "Direct organisation role checks")
- [Tenancy & permissions](/architecture/permissions), [Mutation cores](/architecture/mutation-cores), [Security checklist](/reference/security-checklist)
