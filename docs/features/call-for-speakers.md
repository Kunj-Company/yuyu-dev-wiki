# Call for speakers

An event's organisers collect talk proposals on a public page, review them with scores and private comments, send decisions in one round, and place accepted talks in the schedule (roadmap 2027, item 4.4, complete in three parts: the call and public form, review, decisions). The feature is opt-in per event; an event without a call shows nothing new.

The ideas to keep: **everything a speaker is told comes from `SpeakerProposal.status`**, while the organisers' working decision sits in a separate private column until **Send decisions**; **nobody reviews or decides on a proposal they are a speaker on**; and **proposal links are bearer capabilities** stored only as digests.

## Key files

| Path | Role |
| --- | --- |
| `lib/core/speakerCalls.ts` | The call and proposals: `speakerCallOrganiser`, setup, formats and questions, `submitSpeakerProposal`, `updateSpeakerProposal`, withdraw, `loadProposalByManageToken`; `SPEAKER_CALL_AUDIT` |
| `lib/speakerCall.ts`, `lib/speakerCallTokens.ts` | Pure rules and Zod schemas (`callPhase`, limits), the manage-token helpers (32 random bytes, SHA-256 digest) |
| `lib/core/proposalReviews.ts`, `lib/proposalReview.ts` | Review: `resolveProposalReviewer`, `saveProposalReview`, `deleteProposalReview`, list and CSV loaders; `isSpeakerOnProposal`, `reviewerIsNowSpeaker`, `summariseReviews`, `parseReviewListFilters` |
| `lib/core/proposalDecisions.ts`, `lib/proposalDecisions.ts`, `lib/proposalDecisionMail.ts` | Decisions: `setProposalDecision`, `sendProposalDecisions`, `respondToProposal`, `createDraftSpeaker`, `scheduleProposal`; `canSetDecision`, `canRespondToProposal`, `pendingDigest`; delivery-time checks for decision emails |
| `app/actions/speaker-call.ts`, `speaker-proposals.ts`, `proposal-reviews.ts`, `proposal-decisions.ts` | Server Actions (thin) |
| `app/[orgSlug]/[eventSlug]/call-for-speakers/page.tsx`, `app/proposal/[token]/page.tsx` | Public call page and the private proposal page |
| `app/dashboard/[orgSlug]/event/[eventId]/speaker-call/`, `proposals/`, `proposals/[proposalId]/` | Call setup, review list, one proposal |
| `app/api/exports/events/[eventId]/proposals/route.ts` | Proposals CSV |
| `components/speaker-call/*`, `components/proposal-review/*`, `components/event/UnscheduledProposalsTray.tsx` | Public form, manager, review and decision UI, the schedule tray |
| `lib/email/index.ts`, `lib/email/proposalDecisions.ts` | Receipt and decision emails |
| `prisma/migrations/20270205020000_speaker_call`, `20270209060000_proposal_decisions` | Tables, enums and constraints below |

## How it works

### Data

| Model | Holds |
| --- | --- |
| `SpeakerCall` | One per event: `status` (`SpeakerCallStatus`: `DRAFT`, `OPEN`, `CLOSED`), optional `opensAt`/`closesAt`, plain-text `intro` (up to 4,000), `anonymousReview`, `maxProposalsPerPerson` (1–20, default 3) |
| `SpeakerCallFormat` | Name, length (1–1,440 minutes), description, order. A new call starts with Talk 30, Workshop 90, Lightning talk 5. A used format is archived (`archivedAt`), never deleted |
| `SpeakerCallField` | The call's own questions, same shape as `EventRegistrationField`, validated by `validateAndNormalizeAnswers` |
| `SpeakerProposal` | Title, abstract (up to 1,500), details for reviewers (up to 5,000), format, `ProposalLevel`, `status` (`SpeakerProposalStatus`), submitter name and lower-cased email, `userId` when signed in, `manageTokenHash` when sent by email, `eventSpeakerId` / `eventSessionId` (what it became). Part 3 adds `decision` (`ProposalDecision`: `ACCEPTED`, `WAITLISTED`, `REJECTED`), `decisionSentAt`, `respondedAt`, `responseTokenHash` |
| `ProposalSpeaker`, `ProposalAnswer` | Up to four co-speakers (name, optional email), answers |
| `ProposalReview` | One per reviewer and proposal (unique `(proposalId, reviewerUserId)`): score 1–5, optional `ProposalRecommendation` (`ACCEPT`, `MAYBE`, `REJECT`), private comment up to 2,000 |

CHECK constraints repeat every Zod limit. `SpeakerProposal_decision_pending_only` allows a `decision` only while the status is `SUBMITTED` or `WAITLISTED`; `SpeakerProposal_response_token_hash_shape` holds the digest shape. `status` is what the speaker has been told: `SUBMITTED`, `WITHDRAWN` (the speaker), `ACCEPTED`, `WAITLISTED`, `REJECTED` (**Send decisions**), `CONFIRMED`, `DECLINED` (the speaker's answer); `DRAFT` is unused. The speaker call migration also adds the `REVIEW_PROPOSALS` value to `EventPermission`.

### Who does what

| Action | Who |
| --- | --- |
| Set up, open, close and reopen the call; formats; questions | `events.manage` (owners, admins, custom roles with it; `speakerCallOrganiser`). No co-organiser grant |
| Send a proposal | Anyone who can see the event page, while the call is open |
| Edit (while open) or withdraw (until a decision) | Whoever holds the manage link, or the signed-in speaker (proposals sent from their account, and ones sent signed out to their verified address) |
| Review | `events.manage`, and co-organisers with the event's `REVIEW_PROPOSALS` grant (`resolveProposalReviewer`) |
| See every review, averages and withdrawn proposals | `events.manage` |
| Proposals CSV | `events.manage` **and** `exports.attendees` |
| Set a decision, **Send decisions**, place in the schedule | `events.manage` (`lib/core/proposalDecisions.ts`) |
| Confirm or decline an acceptance | Holder of the manage or acceptance link, or the signed-in speaker |

`REVIEW_PROPOSALS` is isolated like `JUDGE` (`ISOLATED_EVENT_GRANTS` in `lib/judgingPermissions.ts`): it opens the review pages and satisfies no other check, one-off events only, and the mobile API drops it. A reviewer-only co-organiser sees nothing of the event but the review link (`isReviewerOnly` in `lib/eventDashboard/capabilities.ts`). See [Permissions](/architecture/permissions).

### The call and the public form

`callPhase` turns status and window into `draft` (not public), `upcoming`, `open` or `closed`. Only `open` takes proposals and edits. Opening needs an active format, and a call with proposals can't go back to draft. The call page (`/:orgSlug/:eventSlug/call-for-speakers`) follows the event page's visibility exactly; a draft call is shown only to people who can preview the event page, with no form.

`submitSpeakerProposal` takes the `SpeakerCall` row lock, re-checks the phase, counts the person's proposals (all but withdrawn, by account and by address), validates format and answers, creates the proposal and queues the receipt in one transaction, so simultaneous proposals can't pass the per-person limit together. Signed in, the account's email is used and an email in the request is ignored. Signed out, a 256-bit manage token is generated, only its digest is stored, and the raw value goes only into the queued receipt.

`/proposal/:token` checks the token's shape before any lookup and shows the same "no longer valid" page for unknown, malformed and replaced tokens. It is `no-store`, `no-referrer` and not indexed; `/proposal/` is disallowed in `robots.txt` and `proposal` is a reserved organisation slug. Signed-in speakers see **Your proposals** on the call page instead. A proposal sent from an account belongs to that account alone: another account that later verifies the same address does not see, edit, withdraw or answer it, and it is not in that account's export or deletion. Proposals sent signed out match the verified address (`OR: [{ userId }, { userId: null, submitterEmail }]` in `lib/core/speakerCalls.ts`); an unverified address matches nothing.

### Review

The list is `/dashboard/:orgSlug/event/:eventId/proposals`; the layout checks access before anything renders, so a refusal is a real `404`.

- **Organisers** see every proposal but drafts (withdrawn ones only when filtered for), names, emails, answers, every review with its reviewer, the average, the count and the recommendation tally.
- **Reviewers** see submitted and decided proposals only, never an email address or EMAIL/PHONE answers, and only their own review, so reviews stay independent. With **Anonymous review**, they see no speaker names either.
- **Never a proposal you're on.** `isSpeakerOnProposal` matches the account, the submitter address or a co-speaker address (any case; verified or not, because this rule only ever hides). Reviewers never see such a proposal at all; organisers see it marked and can't review or decide on it. A reviewer who becomes a speaker on a proposal after reviewing it has that review marked "Not counted" and left out of the average (`reviewerIsNowSpeaker`, `summariseReviews`).
- `saveProposalReview` locks the proposal row, checks the call, the speaker rule and the status, then upserts the one review. Reviews change only while the proposal is `SUBMITTED`; a sent decision freezes them.
- Filters live in the URL (`parseReviewListFilters`). The list reads up to 5,000 matching proposals and shows 50 a page.
- **CSV** (`GET /api/exports/events/:eventId/proposals`): streamed in batches of 200, formula-neutralised cells, every refusal the same empty `no-store` `404`, audited as `SPEAKER_PROPOSALS_EXPORTED` with the row count and filter names, never the search text.

### Decisions

1. **Set a decision.** `setProposalDecision` writes only the private `decision` column, under the call lock then the proposal lock. Speakers, reviewers and the export still see **Submitted**. `canSetDecision` allows accept, waitlist, reject or none on `SUBMITTED`, and accept or reject on a sent `WAITLISTED`; a sent acceptance or rejection is final.
2. **Send decisions.** `sendProposalDecisions`, in one transaction under the call lock, recomputes `pendingDigest` (SHA-256 of the sorted `id:decision` pairs) and refuses when it differs from the one the page showed, so a decision another organiser changed meanwhile is never sent unseen. It then sets each status, clears `decision`, stamps `decisionSentAt`, creates a fresh response token (digest only) for an acceptance of a proposal sent by email, and queues one email per proposal. Two organisers pressing at once send once.
3. **The speaker answers.** `respondToProposal` (open while `ACCEPTED` and before the event ends) confirms or declines once. **Confirm** creates a draft `EventSpeaker` (`createDraftSpeaker`, reusing an existing one for the same submitter in this call, and copying the address the speaker used), links it, adds it to an already placed session, and sets `CONFIRMED`. **Decline** sets `DECLINED`.
4. **Place in the schedule.** Call organisers see an **Unscheduled** tray in the schedule editor. `scheduleProposal` creates a **draft** session in a chosen track with the proposal's title, its abstract as escaped paragraphs (never the reviewer notes or answers), the format name as the type, and the confirmed speaker. Deleting the session puts the proposal back in the tray.

### Emails

| Outbox kind | Sent | Notes |
| --- | --- | --- |
| `proposal-received` | On every proposal | Carries the raw manage token for an email proposal, so it is deleted after delivery; dropped if the proposal is gone, withdrawn or its link replaced |
| `proposal-accepted`, `proposal-waitlisted`, `proposal-rejected` | **Send decisions** | The acceptance carries the response link for an email proposal (`respondUrl`, a private link value); dropped when the status no longer matches the email or the digest changed |

All four are category `essential` (they answer the person's own proposal), not bulk kinds, listed in `OUTBOX_KINDS_ADDED_AFTER_1_1`, and designable as organisation email templates (**Call for speakers**: **Proposal received**, **Proposal accepted**, **Proposal waitlisted**, **Proposal not selected**; Standard presets keep the built-in wording).

### Limits, audit and personal data

| Item | Value |
| --- | --- |
| Rate limits | `proposalSubmit` 20/hour per address and per mailbox (`lib/mailboxKey.ts`) or account; `proposalManage` 30/min per link or account (edits, withdrawals, answers); reviews and decisions use the per-user `action` bucket |
| Audit | `SPEAKER_CALL_CREATED`, `_UPDATED`, `_STATUS_CHANGED`, `_FORMAT_SAVED`, `_FORMAT_REMOVED`, `_FIELD_SAVED`, `_FIELD_DELETED`; `SPEAKER_PROPOSAL_SUBMITTED`, `_UPDATED`, `_WITHDRAWN`, `_DECISION_SET`, `_DECISIONS_SENT`, `_CONFIRMED`, `_DECLINED`, `_SCHEDULED`; `PROPOSAL_REVIEW_SAVED`, `PROPOSAL_REVIEW_DELETED`; `SPEAKER_PROPOSALS_EXPORTED`. Ids, decisions, counts and "account" or "link" only; never a token, an address, a score or text |
| Personal export | `speakerProposals`: proposals sent from the account, or sent signed out to its verified address, with co-speakers, answers, the told status, `decisionSentAt`, `respondedAt`. Never link digests, an unsent `decision` or reviews |
| Account deletion | Deletes the same proposals (with co-speakers, answers and reviews). A programme speaker or session made from a proposal is organiser content and stays. A reviewer's reviews go with their account |

## Invariants

- **`status` is what the speaker was told; `decision` is private.** Never show, export or email a `decision` before **Send decisions**.
- **No review or decision by a speaker on the proposal.** Check `isSpeakerOnProposal` on every read and write, and again when organisers read reviews.
- **Lock order:** the `SpeakerCall` row, then the proposal row, for submissions, withdrawals, decisions, sends, answers and placements.
- **Tokens are capabilities.** Manage and response tokens are shape-checked, stored as SHA-256 digests, and appear only in their queued emails.
- **Never automatic.** Decision emails go only when an organiser presses **Send decisions**.
- **A proposal sent from an account is reached only by that account.** Address matching applies only to proposals sent signed out.

## Testing

| Test | Covers |
| --- | --- |
| `tests/unit/speaker-call.test.ts`, `proposal-review.test.ts`, `proposal-decisions.test.ts` | Phases, limits, filters, the speaker rule, review summaries, decision transitions, the digest |
| `tests/integration/speaker-call.db.test.ts`, `proposal-review.db.test.ts`, `proposal-decisions.db.test.ts` | Locks and races, permissions, reviewer isolation, CSV, sends, confirmations, placement, export and deletion |
| `tests/e2e/speaker-call.spec.ts`, `proposal-review.spec.ts`, `proposal-decisions.spec.ts` | The public form, reviewing, sending decisions and confirming |

## Further reading

- [Speaker portal](/features/speaker-portal), which takes over once a speaker is on the programme
- Yuyu's [SPEAKER_CALL.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/SPEAKER_CALL.md), the design contract
