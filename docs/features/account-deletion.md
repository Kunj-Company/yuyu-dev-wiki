# Account deletion, email change and guests' data

People can delete their own account, with a seven-day grace period and a **Keep my account** link; change the email address they sign in with; and, if they registered without an account, see, cancel and remove the registrations made with their address through an emailed link at `/my-data`. Deletion anonymises past registrations through the [personal data registry](/features/personal-data), so event counts and history stay correct. This page covers roadmap item 2.2.

## Key files

| Path | Role |
| --- | --- |
| `lib/core/accountDeletion.ts` | Blockers (`checkAccountDeletion`), `requestAccountDeletion`, `keepAccount`, support start and cancel, `deleteAccountNow`, `processDueAccountDeletions` |
| `lib/core/accountEmail.ts` | `requestEmailChange`, `confirmEmailChange`, `cancelEmailChange` |
| `lib/core/accountSecurity.ts` | `revokeUserBoundCredentials`: ends web sessions, app sessions, the calendar feed link and connected AI assistants in one place |
| `lib/core/guestData.ts`, `lib/guestData/rules.ts` | Guests' data requests: `requestGuestDataLink`, `loadGuestDataView`, `cancelGuestRegistration`, `cancelGuestBooking`, `removeGuestDetails`; token shape, lifetimes, row rules |
| `lib/accountLifecycleMail.ts`, `lib/email/accountLifecycle.ts` | The five outbox kinds and their wording |
| `app/actions/account-deletion.ts`, `app/actions/account-email.ts`, `app/actions/guest-data.ts` | Server Actions |
| `app/account/security/delete/`, `app/(auth)/keep-account/`, `app/(auth)/confirm-email/`, `app/my-data/`, `app/super-admin/deletions/` | Pages |

## How it works

### Asking for deletion

**Account → Security → Delete account** (`/account/security/delete`):

1. **Sign in again.** The action needs a sign-in within the last 10 minutes (`hasRecentAuthentication`); otherwise it answers `reauthRequired` and the page links to the login. The account also proves itself (`verifyAccountProof` in `lib/accountProof.ts`): with two-step verification on, an authenticator or recovery code, counted with the account's other second-factor attempts (`lib/mfaLockout.ts`, surface `delete_account`), and a used recovery code is audited `MFA_RECOVERY_CODE_USED`; without it, a password account gives its current password; an account that signs in with Google only needs nothing beyond the recent sign-in.
2. **Blockers** (`checkAccountDeletion`):
   - **Sole owner of an organisation with other members.** There is no ownership hand-over yet, so the way out is removing the other members or deleting the organisation. Owners whose own deletion is pending do not count as owners.
   - **Sole member of an organisation** is not a blocker: the person types the organisation's exact name to delete it with the account. It is deleted **straight away** (audited `ORGANISATION_DELETED` with `context: account_deletion`) and is not restored by Keep my account.
   - **An open judging review** the person started and has not submitted, on an event whose judging is open, while they can still judge there.
3. **Confirmation**, in one transaction: lock the `User` row, then every organisation the person owns (id order); re-check the blockers under those locks; delete confirmed organisations; set `deleteRequestedAt` and `deleteScheduledAt` (now + 7 days, `ACCOUNT_DELETION_GRACE_DAYS`); bump `sessionVersion`; `revokeUserBoundCredentials`; clear a pending email change; store the Keep my account link's digest; queue `account-deletion-scheduled`; audit `ACCOUNT_DELETION_REQUESTED`. Two co-owners asking at once serialise on the organisation lock, so the second sees the first as leaving and is refused.

**While pending, sign-in stops**: password sign-in answers `account_deletion_pending` only after a correct password and second factor (the mobile app gets `INVALID_REQUEST` with the same explanation); Google sign-in redirects to `/login?error=account_deletion_pending`; the JWT callback (`lib/auth.ts`) and `issueMobileSession` refuse a pending account whatever the path. Nothing else changes until the deletion runs.

### Keep my account

The email links to `/keep-account?token=…`. The token is 32 random bytes as hex, stored only as its SHA-256 digest in `VerificationToken` (`keep-account:<userId>`), expiring at the deletion time. **Opening the page changes nothing** (a mail scanner cannot cancel anything); the **Keep my account** button runs `keepAccount`, which consumes the link once, clears the deletion fields under the row lock and audits `ACCOUNT_DELETION_CANCELLED` (`source: link`). The page is `no-store`, `noindex` and `no-referrer`. The queued email is re-checked at delivery: it goes only while that same deletion is still pending.

### The scheduled deletion

Every scheduler pass calls `processDueAccountDeletions`, which takes up to 5 due accounts (`ACCOUNT_DELETIONS_PER_PASS`, indexed on `deleteScheduledAt`) and runs `deleteAccountNow` for each. It records `deleteAttemptedAt` first, and an account that fails or has to wait is tried again only after 30 minutes (`ACCOUNT_DELETION_RETRY_MS`), behind accounts not yet tried, so a stuck account never holds up the rest. It never throws; a failure raises an operational alert. Keep my account and support cancellation stop working at the deletion time, so they never race a running deletion.

`deleteAccountNow`:

1. **Owner check.** If the person is now the sole owner of an organisation with other members, the deletion waits, an alert is raised and Super admin → Deletions shows it as waiting.
2. **Upcoming registrations** (not ended, not checked in, not declined) are cancelled one by one through `cancelRsvpForUser` (`lib/core/rsvpCancel.ts`), so the waitlist, team, family and event-group rules apply. This covers the account's own registrations, those of event-group bookings it made and, when its email is verified, registrations made with that address while signed out. A pass registration carries its booking's contact address, so it is matched by address only when its booking was made signed out: another account's booking that names the address is left alone, places and all.
3. **Crew places** on upcoming events are removed through `removeCrewMember` (audited `CREW_MEMBER_REMOVED`, `reason: account_deleted`), and each owner and admin of the organisation gets a `crew-removed-notice` naming the event and role, never the person.
4. **One transaction**, under the `User` row lock (re-checked: still pending and due), then the event groups, events and series dates involved, in that order and in id order: everything left is anonymised (`anonymiseRegistrations`, and `anonymiseBookings` for the bookings the account made and, with a verified email, those made signed out with that address as contact), including the outbox's queued, sent and failed email about those registrations ([Personal data registry](/features/personal-data#anonymised-values)), rows no foreign key reaches are deleted (`deleteForUser`), `ACCOUNT_DELETED` is audited with counts only and no actor, and the `User` row is deleted. Its cascades and set-nulls remove memberships, sessions, MFA, saved views, drafts, co-organiser grants and judging records, and clear the person from audit and check-in records ("Removed account").
5. The profile photo is released at once.

Inside that transaction, for each organisation the person was still a member of, `endMembershipAccess` (`lib/core/memberAccessCleanup.ts`) disconnects the integration connections they made, pauses the webhook endpoints they answer for and counts the co-organiser grants they gave for review, audited as `MEMBER_ACCESS_ENDED` with counts only and no actor; the organisation's other owners get a `member-access-notice`. During the 7-day grace period those connections and endpoints keep running. See [Permissions](/architecture/permissions#when-a-member-loses-access).

Email preferences and bounce suppressions stay, because they are keyed by an HMAC of the address, not the account.

### Super admin

- **Super admin → Deletions** (`/super-admin/deletions`) lists pending deletions soonest first, with **Cancel deletion** while the grace period runs.
- **Super admin → Users → a person → Account deletion → Start deletion** starts one on a support request: the same blockers apply, an organisation the person alone belongs to is never deleted by support, the person is signed out and gets the same email (worded as started by support), and it is audited with the super-admin as actor (`source: support`). A super-admin cannot start one for their own account here.

Both call `requireSuperAdminMfa` and the `action` bucket.

### Changing the account email

**Account → Profile → Email → Change email address**:

1. Needs a sign-in within the last 10 minutes and proof of the account (`verifyAccountProof`): the current password, or with two-step verification on a current authenticator code (surface `change_email`, counted with the account's lockout); an account that signs in with Google only keeps the recent sign-in as its proof. The new address (trimmed, lower case) becomes `User.pendingEmail`, and a one-hour link (`email-change:<userId>`, 256-bit, SHA-256 digest only) goes to it as `email-change-verification`, audited `ACCOUNT_EMAIL_CHANGE_REQUESTED` without addresses. **If another account already uses the address, or it is the configured `SUPER_ADMIN_EMAIL` address, the answer is the same and nothing is sent**, so the form never reveals who has an account. An existing account never takes the `SUPER_ADMIN_EMAIL` address over (`isSuperAdminAddress` in `lib/core/accountEmail.ts`): create the account with that address, or change the account's address first and then set the variable. The current address keeps working until the link is used.
2. `/confirm-email?token=…` shows a button; opening the page changes nothing. **Confirming needs the link and a signed-in session of the account that asked.** `confirmEmailChange(rawToken, actorUserId)` compares the caller with the user the link was issued for, and `confirmEmailChangeAction` passes the session's user id. A signed-out visitor sees **Sign in to continue**, which returns to the page after sign-in (`safeAuthRedirect`); a signed-in visitor sees which account they are using, the confirm button and **Use a different account** (`components/account/ConfirmEmailChangeForm.tsx`). A signed-out caller gets one answer for any link, another account gets a refusal that says nothing about the requesting account, and neither uses up the link. The email to the new address says that an existing account asked to use it, that confirming needs a sign-in to that account, and to ignore the email otherwise. Confirming, under the `User` row lock, swaps the address, marks it verified, bumps `sessionVersion`, calls `revokeUserBoundCredentials`, retires reset, MFA setup and verification links, queues `email-changed-notice` to the old address with the new one masked (`p•••@example.org`) and audits `ACCOUNT_EMAIL_CHANGED`. A link works once; an address taken meanwhile, or one that has become the `SUPER_ADMIN_EMAIL` address, is refused, and that refusal ends the request (link used up, pending address cleared).
3. **Cancel change** clears the pending address and link; a queued link email for a cancelled or replaced change is dropped at delivery.

### Guests without an account

**Asking (`/my-data`).** Anyone types an address. The answer is always the same ("If there are registrations made with that address, we've sent it a link…"). The Server Action answers as soon as the rate limits and the address check pass, and runs the lookup and the link afterwards with `after()` from `next/server`, so neither the answer's timing nor a failure differs between known and unknown addresses. Behind it, `requestGuestDataLink`:

- sends nothing for an anonymised placeholder, or when the address has no guest registration (attendee key `guest:<address>`, no account, not a child row), no sponsor staff pass issued to it and no event-group booking made with it as contact without an account. Registrations tied to an account are managed by signing in;
- otherwise, under a per-address advisory lock, purges the address's expired links and, unless one was sent in the last five minutes (`GUEST_DATA_RESEND_MS`), makes a new one: 32 random bytes as base64url, stored only as its SHA-256 digest in `VerificationToken` (`guest-data:<address>`, one hour), queued as `guest-data-link`. Earlier unexpired links keep working, so someone asking for another person's address cannot cancel that person's link. `GUEST_DATA_LINK_SENT` is audited with no address, link or actor.

**The linked page (`/my-data/:token`).** Opening it changes nothing. It is `no-store`, `noindex` and `no-referrer`, and an unknown, malformed or expired link gets one answer. It shows the address masked, when the link stops working, and the address's guest registrations and bookings (at most 200 of each, `GUEST_DATA_LIST_LIMIT`), never a ticket or other private link:

| Row | Event not ended | Event ended |
| --- | --- | --- |
| Registration | **Cancel registration** through `cancelRsvpForUser` (waitlist, team and family rules apply). Crew places, sponsor staff passes, declined and checked-in registrations cannot be cancelled here | **Remove my details** |
| Event-group booking | **Cancel booking**: every registration in it not checked in (`cancelWholeBookingById`) | **Remove my details** |

**Remove my details** (one row, or **Remove all my details**) anonymises through the registry like account deletion. One transaction locks event groups, then events, then series dates (id order each), re-reads which rows still belong to the address and have ended, and skips the rest, so pressing twice removes once. Each organisation gets one `GUEST_DATA_REMOVED` audit row with counts only (`source: guest_link`, no actor). Pending email about those registrations is deleted from the outbox with them and never sent, and Yuyu's copies of sent ones go too. Every action re-resolves the link and finds rows only among the address's own.

### Rate limits

| Action | Buckets |
| --- | --- |
| Request deletion, request an email change | `auth` (10 a minute) per client address and per account |
| Keep my account, confirm an email change | `auth` per client address and per link |
| Cancel an email change; super-admin start and cancel | `action` per client address and per account |
| `/my-data` request | `guestDataRequestIp` (20 an hour per address) and `guestDataRequestEmail` (5 an hour per delivering mailbox, keyed by a hash of `mailboxKey`), before any database work |
| `/my-data/:token` actions | `guestDataAction` (30 a minute per link) and `guestDataActionIp` (120 a minute per address) |

### Email kinds

All are `essential` (see [Email preferences](/features/email-preferences#categories)) and listed in `OUTBOX_KINDS_ADDED_AFTER_1_1`.

| Kind | To | Notes |
| --- | --- | --- |
| `account-deletion-scheduled` | The account | Keep my account link; in `ACCOUNT_OUTBOX_KINDS`; deleted after delivery |
| `email-change-verification` | The new address | One-hour link; in `ACCOUNT_OUTBOX_KINDS`; deleted after delivery |
| `email-changed-notice` | The old address | No link |
| `crew-removed-notice` | Organisation owners and admins | Event and role only; sent only while the recipient is still an owner or admin |
| `member-access-notice` | The organisation's other owners | Counts of what was disconnected, paused or needs review, never who the member was; sent only while the recipient is still an owner. Also sent for a removal, a leaving and a role change |
| `guest-data-link` | The address typed at `/my-data` | One-hour link; in `ACCOUNT_OUTBOX_KINDS`; deleted after delivery; dropped if the link expired or no longer exists |

### Data

Migration `20270207200300_account_deletion` adds four nullable `User` columns, `deleteRequestedAt`, `deleteScheduledAt`, `deleteAttemptedAt` and `pendingEmail`, and the index `User_deleteScheduledAt_idx`. Links live in `VerificationToken` as digests. Guests' data requests need no migration.

## Invariants

- **Opening a link never changes anything.** Keep my account, email change confirmation and `/my-data/:token` act only on a button press.
- **An email change needs both the new mailbox and the account.** The check that the caller is the account the link was issued for lives in the core (`confirmEmailChange`), not in the page, and a refused caller never uses up the link.
- **Never reveal whether an address has an account or registrations.** The email change and `/my-data` forms answer the same for every address, and `/my-data` does the work after answering.
- **Changing the email and deleting the account need proof of the account on top of a recent sign-in** (`verifyAccountProof`), checked in the core or action, not only in the form.
- **Only what the person made is touched.** A booking another account made that names the person's address is never exported to them or anonymised by their deletion.
- **Links are stored as SHA-256 digests only**, never logged, audited or put in an error.
- **Every "sign out everywhere" path calls `revokeUserBoundCredentials`.** A new kind of user-bound credential is revoked there, once.
- **Cancel through the existing cores** (`cancelRsvpForUser`, `removeCrewMember`, `cancelWholeBookingById`) so waitlist, team, family and group rules apply.
- **Anonymise rather than delete registrations**, through the registry, so counts and history stay correct.
- **Audit with counts only**; the deletion itself has no actor once the account is gone.

## Testing

| File | Covers |
| --- | --- |
| `tests/integration/account-deletion.db.test.ts` | Blockers, typed-name organisation deletion, racing co-owners, MFA, sign-in refused while pending, the keep link, support start and cancel, the scheduled deletion, the owner-safety wait |
| `tests/integration/account-email-change.db.test.ts` | Same answer for a taken address and for the `SUPER_ADMIN_EMAIL` address, signed-out and other-account refusals that keep the link, confirm once, sign-out everywhere, masked notice, races |
| `tests/unit/account-lifecycle-mail.test.ts` | Wording, escaping, masking, payload checks, categories |
| `tests/integration/guest-data.db.test.ts`, `tests/unit/guest-data.test.ts` | One answer for every address, one email per resend window, delivery re-checks, cross-address isolation, cancel and remove, a double press removing once |
| `tests/integration/account-export-bookings.db.test.ts` | Which bookings the export and deletion take: those made by the account and those made signed out with its verified address, never another account's |
| `tests/unit/account-proof.test.ts` | The password or authenticator code asked for on top of a recent sign-in |
| `tests/e2e/account-deletion.spec.ts`, `guest-data.spec.ts` | The browser flows |

## Further reading

- [docs/ACCOUNT_DELETION.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/ACCOUNT_DELETION.md)
- [Personal data registry](/features/personal-data), [Auth and sessions](/architecture/auth-and-sessions), [Super admin](/features/super-admin)
