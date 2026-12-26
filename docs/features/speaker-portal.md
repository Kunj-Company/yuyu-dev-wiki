# Speaker portal

A private portal for each programme speaker (roadmap 2027, item 4.5). Speakers update their profile (live or after approval), confirm each session's room and time, upload slides that become session resources, answer the organisers' private questions and pick up their share kit. Organisers follow each speaker's progress, and confirmed speakers get a ticket **outside capacity**, like crew. An organisation that never invites a speaker sees no change.

The ideas to keep: **speakers are `EventSpeaker` rows, not accounts**, and their portal link is their credential; **a speaker sees only their own speaker on one event**; **speaker tickets are ordinary registrations that never take a guest place** and that the guest flows refuse to cancel or edit; and **slides are private PDFs**, served publicly only when an organiser shows them.

## Key files

| Path | Role |
| --- | --- |
| `lib/core/speakerPortal.ts` | Organiser side: `inviteSpeakerForUser`, address, access, settings, revision review, questions, slides visibility, tickets, share kit email |
| `lib/core/speakerPortalPublic.ts` | Speaker side: `speakerForCredential`, `listSpeakingForUser`, profile, `confirmSpeakerSession`, `uploadSlidesChunk`, `finishSlidesUpload`, slides removal, `saveSpeakerAnswers` |
| `lib/core/speakerTickets.ts` | `issueSpeakerTicket` |
| `lib/core/speakerSlidesPublic.ts` | Public session resources |
| `lib/speakerPortal.ts`, `lib/speakerPortalToken.ts` | Pure rules and limits (`SPEAKER_PORTAL_DAYS_AFTER_EVENT` 30, `SLIDES_MAX_BYTES` 25 MB, `SLIDES_CHUNK_BYTES` 4 MB, `SPEAKER_QUESTIONS_MAX` 20, `speakerProgressSteps`); portal tokens |
| `lib/registrationKinds.ts` | `takesCapacity`, `isIssuedTicket`: speaker tickets alongside crew and staff passes |
| `lib/eventDashboard/speakerPortal.ts` | The dashboard read model (never the digest) |
| `app/actions/speaker-portal.ts` | Organiser and portal Server Actions |
| `app/speaker/[token]/page.tsx`, `app/account/speaking/page.tsx`, `[speakerId]/page.tsx` | The portal by link, and **Account → Speaking** |
| `app/api/events/[eventId]/speaker-slides/[resourceId]/route.ts`, `app/api/session-resources/[resourceId]/route.ts` | Organiser and public slides downloads |
| `lib/email/speakerPortal.ts` | Invitation and share kit emails |
| `components/event-dashboard/speakers/*`, `components/speaker-portal/*` | **Event page → Speakers** and the portal UI |
| `prisma/migrations/20270210050000_speaker_portal/migration.sql` | Columns, tables and constraints below |

## How it works

### Data

| Model / column | Holds |
| --- | --- |
| `EventSpeaker.email` | The speaker's private address, lower case (CHECK `EventSpeaker_email_lower`). Set by an organiser, or from the proposal when a speaker confirms an accepted talk. Never on a public page, in a webhook, in the machine API or in MCP |
| `EventSpeaker.portalTokenHash`, `invitedAt`, `lastOpenedAt` | Hex SHA-256 of the portal link (unique, CHECK `EventSpeaker_portal_token_hash_shape`), null until invited and after access is turned off; when the link was sent and last opened (written at most once an hour) |
| `EventSessionSpeaker.confirmedAt` | When the speaker confirmed that session. Kept when a save keeps the same start, end and track; cleared when the session moves. A live delay keeps it |
| `EventSpeakerRevision` | A proposed profile change; `status` `SpeakerRevisionStatus` (`PENDING`, `APPROVED`, `REJECTED`). Partial unique index `EventSpeakerRevision_one_pending`: one pending change per speaker |
| `EventSpeakerQuestion`, `EventSpeakerAnswer` | Private questions (registration-field shape, at most 20 per event) and one answer per speaker and question |
| `EventResource.speakerId`, `fileName`, `fileSize` | Slides: a session resource with a private PDF `assetKey`. CHECK `EventResource_speaker_slides_shape` (1 byte to 25 MB); unique `(eventSessionId, speakerId)` |
| `EventPage.speakerEditsLive`, `EventPage.speakerTickets` | Profile changes go live at once (default false); confirmed speakers get a ticket (default true) |
| `RSVP.speakerId` | Marks a speaker ticket (`ON DELETE CASCADE`). CHECK `RSVP_speaker_ticket_shape`: a one-off event, `CONFIRMED`, not crew, staff pass, team, pass, walk-in or child, key `speaker:<speakerId>` (or `removed:<id>` once anonymised); CHECK `RSVP_speaker_key`: only such a row uses a `speaker:` key |

The migration also adds `MANAGE_SPEAKERS` to `EventPermission`. **Page & programme** refuses to delete a speaker who still holds a ticket.

### Portal links and Account → Speaking

- `inviteSpeakerForUser` needs the speaker's address and an open portal, creates 32 random bytes (base64url), stores the digest, sets `invitedAt` and queues one `speaker-portal-invite`, in one transaction under the speaker row lock. **Send new link** retires the previous link; **Turn off link** clears the digest; changing the address clears it too.
- `/speaker/:token` checks the token's shape before any lookup and needs the portal to be open: links work until 30 days after the event ends, whatever its status, so speakers can add slides afterwards. Everything else is a plain `404`.
- The page is `force-dynamic`, `noindex`, `Referrer-Policy: no-referrer` and never stored (`proxy.ts`, which also covers `/account/speaking/:speakerId`); `robots.txt` disallows `/speaker/`, and `speaker` is a reserved organisation slug.
- **Account → Speaking** matches `EventSpeaker.email` against the signed-in user's address **only when it is verified**, and only for speakers whose link is on, on an event whose portal is open. The tab appears only when there is at least one match, and every portal action re-checks it.

### What a speaker does

| Action | Rules |
| --- | --- |
| Profile | Name, headline, organisation, bio (`sanitizeRichText`), `http(s)` links, optional new photo through the normal image pipeline. With `speakerEditsLive` the row changes now; otherwise a pending revision replaces any earlier one under the speaker row lock. The slug never changes from the portal |
| Confirm a session | `confirmSpeakerSession` locks the speaker row, checks the session is theirs and the event hasn't ended or been cancelled, sets `confirmedAt`, and issues the speaker ticket on a new confirmation when the setting is on |
| Slides | A PDF up to 25 MB per session, sent in parts of at most 4 MB (each a Server Action under the 6 MB limit), stored privately under `organisations/<id>/speaker-slides/`. The first part must start with `%PDF-`; `finishSlidesUpload` joins and re-checks the parts and upserts the resource. New slides start hidden. Unfinished parts are swept by the hourly orphan clean-up a day later |
| Questions | `saveSpeakerAnswers` validates like registration answers, under the `Event` row in share mode |
| Share kit | Shown once the speaker is published and the event's kits are on ([Share kits](/features/share-kits)) |

A speaker sees their profile, sessions (day, time, room), slides, questions and answers, and whether they hold a ticket (never the ticket link). Never other speakers or guests.

### What organisers do

In **Event page → Speakers** (`?tab=page&sub=speakers`), with the event grant `MANAGE_SPEAKERS` (owners and admins, and `events.manage` roles, through their role; one-off events only; web only). Speakers are still added and published in **Page & programme** (`EDIT_DETAILS`) and placed in sessions in the schedule (`PUBLISH_AND_SCHEDULE`).

| Action | Audit |
| --- | --- |
| Set or clear the private address (refused while a ticket is held) | `SPEAKER_EMAIL_SET` |
| Invite or send a new link; turn a link off | `SPEAKER_PORTAL_INVITED` (`reissued`), `SPEAKER_PORTAL_ACCESS_TURNED_OFF` |
| Edits live, tickets on confirmation | `SPEAKER_PORTAL_SETTINGS_SAVED` |
| Approve or decline a profile change (compare-and-set from `PENDING`) | `SPEAKER_PROFILE_CHANGE_APPROVED`, `SPEAKER_PROFILE_CHANGE_DECLINED` |
| Private questions | `SPEAKER_QUESTION_SAVED`, `SPEAKER_QUESTION_DELETED` |
| Show or hide slides on the session page | `SPEAKER_SLIDES_VISIBILITY_SET` |
| Send or remove a ticket | `SPEAKER_TICKET_ISSUED` (`byOrganiser`), `SPEAKER_TICKET_REMOVED` |
| Email the share kit | `SPEAKER_SHARE_KIT_EMAILED` |

Portal actions are audited without a user: `SPEAKER_PROFILE_CHANGE_SUBMITTED` or `SPEAKER_PROFILE_UPDATED`, `SPEAKER_SESSION_CONFIRMED`, `SPEAKER_ANSWERS_SAVED` (count only), `SPEAKER_SLIDES_UPLOADED`, `SPEAKER_SLIDES_REMOVED`. Metadata holds ids, flags and counts only.

Each card shows **Invited**, **Opened**, **Profile complete**, **Slides uploaded** and **Confirmed** (the last two per session).

### Slides downloads

| Route | Who | Notes |
| --- | --- | --- |
| `GET /api/events/:eventId/speaker-slides/:resourceId` | Signed in with `MANAGE_SPEAKERS` on that event | Every refusal the same empty `404` |
| `GET /api/session-resources/:resourceId` | Anyone who may see the event page (`resolvePublicEventAccess`), for shown slides on a published session | `slidesDownload` 30/min per address, checked before any read (`429` with `Retry-After`) |

Both answer with an attachment, `application/pdf`, `Content-Security-Policy: sandbox; default-src 'none'`, `nosniff`, `no-store` and `no-referrer`. `/api/uploads` never serves these keys (`isPrivateSpeakerSlidesKey` in `lib/storage/index.ts`). The session page lists published resources: slides as a download, other resources as an outside `http(s)` link.

### Speaker tickets

- `issueSpeakerTicket` runs under the speaker row lock (inside a savepoint), needs an address and an event that hasn't ended or been cancelled, reuses a ticket the speaker already holds, and otherwise creates a `CONFIRMED` registration with `speakerId` and key `speaker:<speakerId>`, queues the usual `rsvp-confirmation` (worded with the `speaker-ticket` template kind) and emits `registration.created`.
- It runs on a speaker's **new** confirmation when **Give confirmed speakers a ticket** is on, or when an organiser presses **Send ticket**.
- **Outside capacity.** `takesCapacity` excludes `speakerId` like crew and staff passes, so capacity, the waitlist and walk-in places ignore speaker tickets; they still count in headcounts and check in like any ticket.
- **The guest flows refuse them** (`isIssuedTicket`): no self-cancel on the ticket page, account, mobile API or guest data request page, no organiser edit or remove in Guests · People, no team, project or attendance question. Only **Event page → Speakers** removes one.
- The key never equals a guest or account key, so a speaker who also registered keeps both.

### Emails and limits

| Item | Value |
| --- | --- |
| Outbox kinds | `speaker-portal-invite` (carries the link: re-checked at delivery and deleted after delivery or final failure), `speaker-share-kit` (public links only). Both `essential`, both organiser-pressed, both in `OUTBOX_KINDS_ADDED_AFTER_1_1`. Template kinds `speaker-portal-invite`, `speaker-share-kit`, `speaker-ticket` under **Settings → Email templates → Speakers** |
| Rate limits | Most portal actions use `action` per address and per link or account; photos and slide parts use `speakerPortalUpload` (120/hour per link or person) plus, for links, `speakerPortalUploadIp` (1,200/hour per address); public slides `slidesDownload` (30/min per address) |
| Storage | `EventSpeakerRevision.photoUrl` and `EventResource.assetKey` are listed in `lib/uploadCleanup.ts`, so pending photos and slides are never swept while referenced |
| Personal data | `EventSpeaker` stays organiser content: not exported, not touched by account deletion. `EventSpeakerRevision` and `EventSpeakerAnswer` are personal, not exported, deleted with the speaker or event. A speaker ticket follows the registration rules |
| APIs | `MANAGE_SPEAKERS` is web-only; the mobile contract is unchanged. Machine API and MCP programme reads never return `EventSpeaker.email` or the link |

## Invariants

- **The portal link is a capability**: shape-checked, stored as a digest, only in its queued email, never logged, audited or shown in an error; the dashboard never receives the digest.
- **Account matching needs a verified address** and a link that is on.
- **Speaker tickets never take capacity** and are managed only from **Event page → Speakers**.
- **Slides stay private** until an organiser shows them, and are always served as sandboxed attachments.

## Testing

| Test | Covers |
| --- | --- |
| `tests/unit/speaker-portal.test.ts`, `speaker-portal-actions.test.ts`, `speaker-portal-routes.test.ts` | Rules, progress, action guards, route headers and refusals |
| `tests/integration/speaker-portal.db.test.ts` | Links and account matching, revisions, uploads, confirmations, tickets outside capacity, guest-flow refusals |
| `tests/e2e/speaker-portal.spec.ts` | Inviting a speaker, the portal, slides and a ticket |

## Further reading

- [Call for speakers](/features/call-for-speakers), which creates speakers from accepted proposals
- [Event crew](/features/crew), the other kind of ticket outside capacity
- Yuyu's [SPEAKER_PORTAL.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/SPEAKER_PORTAL.md), the design contract
