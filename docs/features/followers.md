# Follow an organisation

People can follow an organisation and get an email when it announces a new event (roadmap 2027, item 3.3). Organisers decide, event by event, whether to tell their followers. They see how many people follow them, never who.

The ideas to keep: **a follow by email is double opt-in**, so nobody can make another address follow; **the public request answers the same for every address**, so it never reveals who follows; and **an announcement is sent only when an organiser presses the button, at most once per event**.

## Key files

| Path | Role |
| --- | --- |
| `lib/core/followers.ts` | Every rule: `followOrganisationForUser`, `unfollowOrganisationForUser`, `requestFollowByEmail`, `peekFollowConfirmation`, `confirmFollowWithToken`, `listFollowedOrganisations`, `countFollowers`, `loadFollowerGrowth`, `endFollowsForEmailKey`, `loadFollowerAnnouncementState`, `announceEventToFollowersForUser` |
| `lib/followers/rules.ts` | Pure rules: `FOLLOW_SOURCES`, the confirmation token (32 bytes, SHA-256 digest), `FOLLOW_CONFIRM_TTL_MS` (7 days), `FOLLOW_CONFIRM_RESEND_MS` (10 minutes), `announcementBlock`, `announcementStillDeliverable` |
| `app/actions/followers.ts` | Signed-in follow, unfollow and announce (thin wrappers) |
| `app/api/follow/route.ts`, `app/api/follow/confirm/route.ts` | The signed-out request and the confirmation `POST` |
| `app/follow/confirm/[token]/page.tsx` | The confirmation page with **Yes, follow** |
| `app/api/mobile/v1/me/following/route.ts`, `[orgSlug]/route.ts` | Mobile list, follow and unfollow |
| `lib/email/followers.ts` | The confirmation and announcement emails |
| `components/followers/*`, `components/org-analytics/FollowersCard.tsx` | Follow button, registration tick box, announce card, analytics card |
| `prisma/migrations/20270206180100_organisation_followers/migration.sql` | `OrganisationFollower`, `Event.followersNotifiedAt`, `Event.followersNotifiedCount` |

## How it works

### Data

`OrganisationFollower` has one row per organisation and address (unique `(organisationId, email)`):

| Column | Meaning |
| --- | --- |
| `organisationId` | The organisation followed (cascades on delete) |
| `userId` | Set only for a signed-in follow with a verified address (cascades on account deletion) |
| `email` | Where announcements go: trimmed, NFC, lower case (`normaliseEmailAddress`) |
| `emailKey` | HMAC of the address (`lib/email/emailKey.ts`), so an unsubscribe, which carries only the key, can end the follow. Null when the instance has no `MFA_ENCRYPTION_KEY` |
| `confirmedAt` | Null until confirmed. Only confirmed rows count or receive email |
| `source` | `organisation_page`, `event_page`, `registration` or `mobile_app` (CHECK `OrganisationFollower_known_source`) |
| `confirmTokenHash`, `confirmExpiresAt`, `confirmSentAt` | The confirmation link's SHA-256 digest (CHECK `OrganisationFollower_token_hash_shape`), its expiry, and when the last email was queued |

A follow belongs to an account when its `userId` is the account, or its `email` is the account's **verified** address. An unverified address matches nothing.

### Following

The **Follow** button is on the organisation page and on every event page (under **Hosted by**, not in an organiser's preview). The registration confirmation offers **Hear about future events from …**, unticked; it is hidden from someone who already follows, on team join links and on series dates.

- **Signed in with a verified address:** confirmed at once.
- **Everyone else:** a confirmation email first. Opening `/follow/confirm/:token` changes nothing, because mail scanners open links; only the button's `POST /api/follow/confirm` does. The link works once and for 7 days. The page is `noindex`, never stored (`isNoStorePage` in `proxy.ts`) and sent with `Referrer-Policy: no-referrer`; `follow` is a reserved organisation slug.

`POST /api/follow` (`{ organisationSlug, email, source }`) answers `{ ok: true, status: "confirmation_sent" }` for every valid address: one that already follows (no email), one sent a link in the last 10 minutes (no new email), and a new one. A later request replaces the link, and the earlier email is dropped at delivery if still queued. The route is same-origin JSON only, at most 4 KB, and rate limited per address and per mailbox before any database work. An unknown organisation is a `404`, because organisation pages are public anyway.

### Telling followers

The publish dialog on the event Overview offers **Email *N* followers about this event** (unticked), and the **Emails** tab has **Tell your followers** for an event published another way.

- **Only qualifying events** (`announcementBlock`): live (published, page released), listed (**Everyone**, or approval with public listing), and not ended. Invite-only, unlisted approval and hidden-link events never notify.
- **At most once.** `Event.followersNotifiedAt` is set in the transaction that queues the emails, under the `Event` row lock. With no followers, nothing is queued and the event keeps its announcement for later.
- **Who.** Holders of the `followers.email` organisation permission (owners, admins, and custom roles that include it; see [Permissions](/architecture/permissions)). Audited as `EVENT_FOLLOWERS_NOTIFIED` with the recipient count only.
- **At delivery** the worker drops a message when the event no longer qualifies, the person stopped following, or they unsubscribed. Otherwise it reads the event's current title, time and place.

### Unsubscribing and counts

- Every announcement carries the organisation-wide unsubscribe link. Unsubscribing from an organisation's announcements ends the follow of that address (`optOutOfEmail` deletes matching rows by `emailKey`), so the count never includes people who stopped the emails. Following again removes that opt-out.
- Signed-in people unfollow from the button, **Account → Organisations → Organisations you follow**, or the app.
- **Organisation analytics** (`analytics.view`) has a **Followers** card: following now, new in the last 30 days, and new followers per month for 12 months. No screen, export, API or webhook gives an organiser follower addresses.

### Mobile API

`GET /me/following`, `PUT /me/following/:orgSlug` (`following`, or `confirmation_sent` for an unverified account) and `DELETE /me/following/:orgSlug`. Idempotent, strict DTOs, sharing the website's `follow` limit. See [Mobile API](/api/mobile-api#auth-and-me).

### Emails, limits, audit

| Item | Value |
| --- | --- |
| Outbox kinds | `follower-confirm` (category `essential`, carries a link so it is deleted after delivery, guest sign-up tier), `follower-new-event` (category `org_announcements`, in `BULK_OUTBOX_KINDS`). Both in `OUTBOX_KINDS_ADDED_AFTER_1_1`, and both organisation email templates (group **Followers**) |
| Rate limits | `followRequestIp` 30/hour per address and `followRequestEmail` 5/hour per mailbox (`POST /api/follow`), `followConfirm` 30/min per address, `follow` 60/hour per user (web and mobile), `followerAnnouncement` 10/hour per user |
| Audit | `EVENT_FOLLOWERS_NOTIFIED` (count only) |
| Retention | Unconfirmed requests are deleted once their link expires (`lib/retention.ts`, hourly) |
| Personal data | The export lists `organisationFollows` (never the digest or key); account deletion removes follows tied to the account and, through `deleteOrganisationFollowsForAccount`, those made with its address |

## Invariants

- **Double opt-in for everything except a signed-in, verified follow.** Never confirm a follow from a GET.
- **One answer for every address** on the public request, and the same `400` for every link that doesn't work.
- **Counts only for organisers.** Never expose follower addresses in any organiser surface, export, API or webhook.
- **Never automatic.** Only an organiser's press queues an announcement, and only once per event.

## Testing

| Test | Covers |
| --- | --- |
| `tests/unit/followers.test.ts` | Token rules, announcement blocks, request schema |
| `tests/integration/organisation-followers.db.test.ts` | Follow and confirm, the same answer, announce once under the lock, delivery-time drops, unsubscribe ending a follow, analytics, export and deletion |
| `tests/e2e/org-followers.spec.ts` | Following from the pages and announcing on publish |

## Further reading

- [Email and broadcasts](/features/email-and-broadcasts) for queue tiers and delivery-time checks
- Yuyu's [FOLLOWERS.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/FOLLOWERS.md), the design contract
