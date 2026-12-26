# Sponsor portal

The sponsor portal gives each sponsor of a one-off event a private page, reached by a link emailed to their contacts. Organisers work in **Event page → Sponsors** (`/dashboard/:orgSlug/event/:eventId?tab=page&sub=sponsors`). It has four parts:

1. **Contacts, profile and deliverables**: portal links, profile changes that wait for approval, a checklist of deliverables with file uploads, and emailing a sponsor's share kit.
2. **Staff passes**: booth staff the sponsor names get confirmed tickets outside capacity.
3. **Leads**: guests who choose to share their name or email with a sponsor, from its booth QR or their own ticket.
4. **Report**: counts of section views, website clicks, booth scans, leads and share-link visits, which organisers can show in the portal.

Sponsors themselves are still added, edited and published in **Page & programme** with `EDIT_DETAILS`. The portal tracks deliverables, never payments or invoices. Sponsor contacts are not accounts and never sign in: the portal link is their only credential. An organisation that never adds a contact sees no change.

## Key files

| Path | Role |
| --- | --- |
| `lib/sponsorPortal.ts`, `lib/sponsorPortalToken.ts` | Limits (`SPONSOR_CONTACTS_MAX = 10`, `SPONSOR_DELIVERABLES_MAX = 30`, `SPONSOR_PORTAL_DAYS_AFTER_EVENT = 90`), link tokens |
| `lib/core/sponsorPortal.ts` | Organiser cores: contacts, invitations, reviewing profile changes, deliverables, share kits, `loadSponsorFileForUser` |
| `lib/core/sponsorPortalPublic.ts` | The portal side: `sponsorContactForToken`, `loadSponsorPortalView`, `submitSponsorProfileWithToken`, `submitSponsorDeliverableWithToken` |
| `lib/sponsorStaff.ts`, `lib/core/sponsorStaff.ts` | Staff pass limits and cores |
| `lib/sponsorBoothCode.ts`, `lib/sponsorLeads.ts`, `lib/core/sponsorLeads.ts` | Booth codes, consent wording, sharing, withdrawing, the leads CSV |
| `lib/sponsorStats.ts`, `lib/sponsorOutTarget.ts`, `lib/core/sponsorReport.ts` | Report counters, the redirect target, the report |
| `lib/sponsorPortalOutbox.ts` | The two portal emails |
| `app/actions/sponsor-portal.ts`, `sponsor-leads.ts`, `sponsor-report.ts` | Thin Server Actions |
| `app/sponsor/[token]/page.tsx` | The portal |
| `app/sponsor/booth/[code]/page.tsx` | The booth page |
| `app/out/sponsor/[id]/route.ts` | The counted website redirect |
| `app/api/events/[eventId]/sponsor-files/[submissionId]/route.ts` | Organiser file downloads |
| `components/event-dashboard/sponsors/*`, `components/sponsor-portal/*`, `components/sponsor-leads/*`, `components/sponsor-report/*` | UI |
| `lib/registrationKinds.ts` | `takesCapacity`, `guestRegistration`, `isIssuedTicket` |

## How it works

### Data model

| Model / field | Holds |
| --- | --- |
| `EventSponsorContact` | `sponsorId`, `name`, `email` (lower case, CHECK), `portalTokenHash` (hex SHA-256, CHECK, unique; null until invited and after the link is turned off), `invitedAt`, `lastOpenedAt`. Unique `(sponsorId, email)`; at most 10 per sponsor, counted under the `EventSponsor` row lock |
| `EventSponsorRevision` | A proposed profile change: `description`, `websiteUrl`, `logoUrl` (null keeps the logo). `status` `PENDING`/`APPROVED`/`REJECTED` (`SponsorRevisionStatus`); reviewed exactly when not pending (CHECK). Partial unique index `EventSponsorRevision_one_pending`: one pending change per sponsor |
| `EventSponsorDeliverable` | One checklist item per event: `title`, `description`, `dueOn` (a `DATE`), `requiresFile`, `tiers` (empty means every sponsor), `sortOrder`. At most 30 per event, under the `Event` row lock |
| `EventSponsorDeliverableSubmission` | One sponsor's progress on one item (unique `(deliverableId, sponsorId)`): `status` `SUBMITTED`/`ACCEPTED`/`CHANGES_REQUESTED` (`SponsorDeliverableStatus`), `note`, an optional private file (`fileKey`, `fileName`, `fileType`, `fileSize`, all or none, at most 5 MB, CHECK), who sent it, and the review |
| `EventSponsor.staffPassLimit` | 0 (default, none) to 100 (CHECK `EventSponsor_staff_pass_limit_range`) |
| `RSVP.sponsorId` | Marks a staff pass (`ON DELETE CASCADE`). CHECK `RSVP_sponsor_staff_shape`: a one-off event registration that is `CONFIRMED`, not crew, team, pass, walk-in or child, keyed `sponsor:<sponsorId>:<email>` (or `removed:<id>` once anonymised). CHECK `RSVP_sponsor_key`: only such a registration uses a `sponsor:` key |
| `EventSponsor.boothCode` | 128 random bits, base64url (22 characters, CHECK `EventSponsor_booth_code_shape`, unique). Null means lead capture is off |
| `SponsorLead` | One guest's choice to share with one sponsor (unique `(sponsorId, rsvpId)`): `sharesName`, `sharesEmail` (CHECK: at least one), `consentAt`, `consentVersion`. Holds which fields, never their values. Cascades with the sponsor and the registration |
| `EventSponsor.reportShared` | Show the report in the portal (default false) |
| `EventSponsorDailyStat` | Per sponsor and UTC day (primary key `(sponsorId, day)`): `websiteClicks`, `boothScans` (CHECK non-negative) |
| `EventPageDailyStat.sponsorSectionViews` | Page loads per event and day where the Partners section came into view |

Everything cascades with its sponsor or event; contacts and reviewing users referenced by revisions and submissions are `ON DELETE SET NULL`. **Page & programme** refuses to delete a sponsor that still has staff passes (checked under the sponsor row lock), so tickets are removed only in Event page → Sponsors.

Migrations: `20270204130200_sponsor_portal` (also adds the `MANAGE_SPONSORS` enum value), `20270208030000_sponsor_staff_passes`, `20270208060000_sponsor_leads`, `20270209100000_sponsor_report`.

### Portal links

- `inviteSponsorContactForUser` creates 32 random bytes in base64url, stores the SHA-256 digest, sets `invitedAt` and queues one `sponsor-portal-invite` email, in one transaction. **Send new link** is the same action, so every invitation retires the previous link. **Turn off link** clears the digest; removing a contact deletes the row.
- `/sponsor/:token` checks the token's shape before any lookup, finds the contact by digest, and works until 90 days after the event ends, whatever the event's status. Everything else is a plain 404.
- The page is `force-dynamic`, `noindex`, `Referrer-Policy: no-referrer` and `private, no-store`; `robots.txt` disallows `/sponsor/`, and `sponsor` is a reserved organisation slug.
- Opening the page records `lastOpenedAt` at most once an hour. Organisers see **Not invited**, **Invited**, **Opened the portal** or **Link turned off**; the dashboard never selects the digest.

### What a contact sees and does

Only their own sponsor on one event: its name, tier, logo, description and website, the deliverables for its tier with its own progress and the organisers' notes, and the share kit once it can be served. Never other contacts (not even their emails), other sponsors or guests.

- **Profile.** A new description (plain text, up to 4,000 characters), website (`http(s)` only) and optionally a logo (PNG, JPEG, WebP or GIF up to 5 MB, through the image pipeline: decoded, resized, metadata stripped, re-encoded to WebP under `event-sponsors` uploads). Saved as a pending revision; sending again deletes the old pending row and creates a new one under the sponsor row lock, so an organiser can never approve content they did not see.
- **Deliverables.** A note (up to 1,000 characters) and a file when asked. The file type is read from its first bytes, never its name: PDF, PNG, JPEG, WebP, GIF, SVG, EPS/PostScript or ZIP, up to 5 MB. Stored as sent, privately, under `organisations/<id>/sponsor-files/<uuid>` with a cleaned name. Sending again replaces the file and resets the item to **Waiting for review**. **Mark done** and **Ask for changes** name the submission time the organiser saw and take the same sponsor row lock, so a file sent after the page loaded is refused ("The sponsor sent something new").
- Portal actions are same-origin Server Actions, rate limited per client address and per link (`action`, or `upload` with a file), and audited without a user (`SPONSOR_PROFILE_CHANGE_SUBMITTED`, `SPONSOR_DELIVERABLE_SUBMITTED`).

### What organisers do

Every action resolves the event inside the organisation named by the slug, needs `MANAGE_SPONSORS` on the event (or `events.manage`), matches records through that event, and is audited:

| Action | Audit |
| --- | --- |
| Add or remove a contact | `SPONSOR_CONTACT_ADDED`, `SPONSOR_CONTACT_REMOVED` |
| Invite or send a new link; turn a link off | `SPONSOR_PORTAL_INVITED` (`reissued`), `SPONSOR_PORTAL_ACCESS_TURNED_OFF` |
| Approve or decline a profile change | `SPONSOR_PROFILE_CHANGE_APPROVED`, `_DECLINED` |
| Add, edit, remove a deliverable | `SPONSOR_DELIVERABLE_CREATED`, `_UPDATED`, `_DELETED` |
| Mark done, ask for changes, reopen | `SPONSOR_DELIVERABLE_REVIEWED` (`decision`) |
| Email the share kit to every contact | `SPONSOR_SHARE_KIT_EMAILED` (`recipients`) |
| Set the staff pass limit; remove a staff pass | `SPONSOR_STAFF_LIMIT_SET` (`limit`), `SPONSOR_STAFF_REMOVED` (`byOrganiser`, `checkedIn`) |
| Turn lead capture on or off; replace the booth code | `SPONSOR_LEAD_CAPTURE_SET` (`enabled`), `SPONSOR_BOOTH_CODE_REPLACED` |
| Show or hide the report in the portal | `SPONSOR_REPORT_SHARING_SET` (`shared`) |

Approval is a compare-and-set from `PENDING`, so two organisers approving at once apply it once. Approving copies the description, website and any new logo onto `EventSponsor` and releases the old logo if unused; declining discards a new logo.

**File downloads** (`GET /api/events/:eventId/sponsor-files/:submissionId`): session plus `MANAGE_SPONSORS` on that event, the submission must belong to it, and every refusal is the same empty 404. The response is always an attachment with `Content-Security-Policy: sandbox; default-src 'none'`, `X-Content-Type-Options: nosniff`, `private, no-store` and `no-referrer`, so no file (an SVG, say) is ever rendered as a page of the site. `/api/uploads` never serves these keys.

### Staff passes

- The organiser sets **Staff passes for this sponsor** (0–100); the limit can't go below the passes already named.
- A contact names a person in the portal: a `CONFIRMED` registration with `sponsorId`, the key `sponsor:<sponsorId>:<email>` and the usual ticket email worded for staff (template kind `sponsor-staff-pass`, on the ordinary `rsvp-confirmation` outbox kind). The limit is counted under the `EventSponsor` row lock. Because each pass emails an address the sponsor typed, a sponsor can send at most twice its limit (at least 20) in 24 hours, removals included (`dailyStaffPassCap`, counted from `SPONSOR_STAFF_ADDED` audit rows under the same lock). Webhooks get `registration.created`.
- **Outside capacity.** `takesCapacity` (`lib/registrationKinds.ts`) is `{ isCrew: false, sponsorId: null, speakerId: null }`, so capacity counts, the waitlist and walk-in places leave staff passes out. They still count in headcounts and check in like any ticket.
- **No enumeration.** The `sponsor:` key never equals a guest or account key, so naming an address that already holds a registration changes nothing about it and gets the same answer. Only an address the same sponsor already named is refused. Where Yuyu looks a person up by email, their own registration answers first.
- The portal shows names, addresses masked to the first character and the domain, and check-in state; never a ticket link.
- A contact removes their own sponsor's passes until the event ends and only before check-in; organisers remove any pass at any time. Either way the ticket is deleted and webhooks get `registration.status_changed` (`CANCELLED`).
- **Guest flows refuse a staff pass** like a crew ticket (`isIssuedTicket`): no self-cancel, no edit or remove in Guests · People, no team, project or attendance question.

### Leads

Lead capture is **attendee-initiated only**: the ticket QR is never used for leads, and sponsors never scan anyone.

- **Turning it on** generates a booth code (`generateSponsorBoothCode`) and shows its QR and link, with **Download QR (SVG)**. **Replace booth code** retires the printed code; off clears it. Leads already shared stay until each guest withdraws. Organisers see the lead count, never who shared.
- **The booth code is stored as it is**, unlike the portal link: organisers and the sponsor show it again to reprint the sign, and it only lets a registered guest offer their own details to that sponsor. It is never logged, audited or put in a webhook.
- **The booth page** `/sponsor/booth/:code` checks the code's shape first and answers a plain 404 for an unknown or retired code, lead capture off, or an event that isn't live. It shows exactly what would be sent: a signed-in person's own earliest confirmed registration, or a ticket saved in this browser (email masked), or how to sign in.
- **The ticket page** lists published sponsors with lead capture on under **Share with sponsors**, with **Change what I share** and **Withdraw**.
- **Who can share**: a confirmed one-off registration that is not a child's, not an event-group pass and not this sponsor's own staff pass, with a real address. A ticket belonging to an account shares only with that account signed in. From when the event is live until 24 hours after it ends (`SPONSOR_LEADS_HOURS_AFTER_EVENT`).
- **Consent**: the guest ticks fields and reads the wording (`sponsorLeadConsentText`, `SPONSOR_LEAD_CONSENT_VERSION`); a form showing an older wording is refused. Each share takes `FOR SHARE` on the `EventSponsor` row and re-reads the code, so nothing gets in through a code that was just switched off or replaced. **Withdrawing** deletes the lead at any time.
- **What the sponsor sees**: the count, the newest 500 leads with only the chosen fields, and **Download CSV** (formula-safe; audited as `SPONSOR_LEADS_EXPORTED` with the count only). Values are read from the registration now, so a cancelled or anonymised registration shows nothing.
- Sharing and withdrawing are audited as `SPONSOR_LEAD_SHARED` and `SPONSOR_LEAD_WITHDRAWN` with the sponsor only: no actor and no registration. No email, webhook or integration carries leads.

### Report

`lib/core/sponsorReport.ts` counts, never who:

- **Partners section views**: page loads where the section came into view, sent once per load by `SponsorSectionBeacon` as `POST /api/visits` with `{ e, k: "sponsors" }` into `EventPageDailyStat.sponsorSectionViews` (shared by every sponsor on the page).
- **Website clicks** through `/out/sponsor/:id`; live sponsor links point there with `rel="sponsored noreferrer"`.
- **Booth scans**: opens of a live booth page.
- **Leads** and **share link** visits and registrations from the sponsor's share kit link.

Clicks and scans follow the page visit rules: nothing for Global Privacy Control or Do Not Track, crawlers, or while **Count page visits** is off; the same browser counts once per sponsor in 30 minutes (`sponsorCountRepeat`), one address at most 1,500 a minute (`sponsorCountIp`); people who can edit the page aren't counted. Counts are added after the response (`after()`) and never change where the visitor goes.

**The redirect** answers `302` to the sponsor's website exactly when the event page would show that link to the visitor (a cuid-shaped id, a published sponsor with an `http(s)` website, a published event with its website released, the Partners section on, and a viewer allowed to see the page); everything else is one empty 404, so it never reveals a hidden sponsor or draft event. It only sends visitors to a website an organiser saved or approved, so it is not an open redirect. Both answers are `private, no-store` and `noindex, nofollow`; `robots.txt` disallows `/out/` and `out` is a reserved slug.

Sponsors see **Your report** only while the organiser shares it: "so far" until the event ends, then final.

### Emails

| Outbox kind | Sent | Re-checked at delivery |
| --- | --- | --- |
| `sponsor-portal-invite` | **Invite to portal** or **Send new link**, to that contact | The contact still holds that exact link at the same address and the portal is open. It carries a capability, so it is deleted after delivery and on a final failure |
| `sponsor-share-kit` | **Email share kit**, one per contact | The kit can still be served and the contact still belongs to the sponsor |

Neither is automatic or bulk. Both are in `OUTBOX_KINDS_ADDED_AFTER_1_1`, have organisation email templates, and are in the `essential` email category (messages to named business contacts), so they carry no unsubscribe link.

### Permissions and APIs

`MANAGE_SPONSORS` covers Event page → Sponsors and everything above, and nothing else: adding, editing and publishing sponsors stays `EDIT_DETAILS`, and `MANAGE_REGISTRATIONS` does not cover staff passes. Refused on a series. It is web-only: the mobile API leaves it out of `GET /me` collaborations and a grant made only of web-only permissions opens no mobile organiser route. A staff pass appears in the mobile guest list and check-in like any confirmed ticket, and the shared cores refuse to cancel or edit it there too. The machine API has no sponsor routes.

### Rate limits

| Bucket | Limit |
| --- | --- |
| `sponsorLead` | 30 a minute per signed-in person or per ticket |
| `sponsorLeadIp` | 1,500 a minute per client address (venue-sized) |
| `sponsorLeadExport` | 20 an hour per portal link and per address |
| `sponsorCountIp` | 1,500 a minute per address (over it, the click just isn't counted) |
| `sponsorCountRepeat` | 1 per 30 minutes per browser and sponsor |

### Personal data and storage

Leads are personal: in the personal export with each registration, deleted when the registration is anonymised or cancelled. Contacts are personal but not linked to an account, so the export and account deletion leave them alone. Staff passes are ordinary guest registrations. The report's counts are not personal. `EventSponsorRevision.logoUrl` and `EventSponsorDeliverableSubmission.fileKey` are listed in `lib/uploadCleanup.ts`, so pending files are never swept and replaced ones are deleted once unreferenced.

## Invariants

- **The portal link is a bearer capability.** Store only its digest; it appears only in the queued email, never in logs, audits, webhooks or errors.
- **A sponsor sees only its own sponsor.** Every portal read goes through `sponsorContactForToken`.
- **Organisers approve exactly what they saw.** Replacing a pending change deletes the old row; reviews are compare-and-set under the sponsor row lock.
- **Sponsor files are never rendered as pages of the site.**
- **Staff passes never take a place**, and guest flows never cancel or edit them. Use `takesCapacity`, `guestRegistration` and `isIssuedTicket`.
- **The ticket QR is never used for leads**, and the audit log never says who shared.
- **The redirect never reveals anything the event page would not show.**

## Testing

| Test | Covers |
| --- | --- |
| `tests/unit/sponsor-portal.test.ts`, `sponsor-portal-routes.test.ts`, `sponsor-staff.test.ts`, `sponsor-leads.test.ts`, `sponsor-report.test.ts` | Schemas, token and code shapes, file sniffing, headers, counting rules |
| `tests/integration/sponsor-portal.db.test.ts`, `sponsor-staff.db.test.ts`, `sponsor-leads.db.test.ts`, `sponsor-report.db.test.ts` | Cores, locks, limits, cross-tenant refusals, CHECKs, the redirect |
| `tests/e2e/sponsor-portal.spec.ts`, `sponsor-staff.spec.ts`, `sponsor-leads.spec.ts`, `sponsor-report.spec.ts` | End to end |

## Further reading

- [SPONSOR_PORTAL.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/SPONSOR_PORTAL.md)
- [Events & websites](/features/events-and-websites), [Registration & RSVP](/features/registration-and-rsvp), [Analytics](/features/analytics), [Storage & media](/features/storage-and-media)
