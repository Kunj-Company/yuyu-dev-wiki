# Hackathon judging

One-off events in either registration mode can take project submissions, have judges score them against a rubric, and publish awards. An **entrant** is a team on `TEAM` events or a single RSVP otherwise, and only `CONFIRMED` entrants can submit. The cores live in `lib/core/judging.ts` (submissions, rubric, scoring, awards, results), `lib/core/judgingOps.ts` (automatic assignment and progress) and `lib/judgingScore.ts` (the pure scoring maths). The privacy rule throughout: judges see project content only, and scores and comments are never public.

## Key files

| Path | Role |
| --- | --- |
| `lib/core/judging.ts` | Entrant resolution, submission save/submit/withdraw, submission links, settings, rubric, awards, disqualification, conflict of interest, judging status, publish/unpublish results, judge workspace, organiser results, exports, public results and gallery |
| `lib/core/judgingOps.ts` | `setReviewsPerProject`, `previewAutoAssignment`, `applyAutoAssignment`, `loadJudgingProgress(Page)` |
| `lib/core/judgingEntrants.ts` | *Not submitted* entrants (`listUnsubmittedEntrants`) |
| `lib/core/submissionLifecycle.ts` | `retireSoloSubmissionForTeamTx`, `competitionRecordRemovalRefusalTx`, `teamEntryLockedTx`, `captureSubmissionSnapshotTx`, `restoreSubmissionSnapshotTx` |
| `lib/judgingScore.ts` | `judgeWeightedPercent`, `judgeScales`, `adjustedJudgeScore`, `computeJudgingResultsFromReviews`, `roundToOneDecimal` |
| `lib/judgingAssignment.ts` | `planAutoAssignment` (deterministic, pure), `planFingerprint` |
| `lib/judgingProgress.ts` | `findOutliers`, `isStaleReview`, `effectiveReviewTarget`, limits |
| `lib/judgingAccess.ts`, `lib/judgingPermissions.ts` | `resolveJudgeContext`, `resolveJudgingOrganiser`; `judgingPermissionsFor`, `hasNonJudgePermission` |
| `lib/judgingDto.ts`, `lib/judgingExport.ts`, `lib/judgingPaging.ts`, `lib/judgingOrganiserPaging.ts` | DTOs, CSV, keyset paging |
| `lib/judgingCache.ts` | Per-event cache of the organiser aggregates: `cachedJudgingAggregate`, `invalidateJudgingAggregates`, `judgingDataStamp` |
| `lib/submissionToken.ts`, `lib/hackathonEmails.ts`, `lib/publicJudgingPage.ts` | Submission link token and paths, opt-in email helpers, public page access |
| `app/actions/judging.ts`, `judging-admin.ts`, `judging-ops.ts`, `submissions.ts` | Server Action wrappers |
| `app/submit/[token]/page.tsx`, `app/[orgSlug]/[eventSlug]/projects/page.tsx`, `results/page.tsx` | Solo submission page, public gallery, public results |
| `app/api/exports/events/[eventId]/judging/route.ts` | Scores and submissions CSV (owner/admin) |

## How it works

### Lifecycle and locking

```mermaid
flowchart LR
  A["submissionsEnabled"] --> B["Window open..close"]
  B --> C["DRAFT, SUBMITTED, WITHDRAWN"]
  C --> D["judgingStatus OPEN, entries locked"]
  D --> E["CLOSED, scores frozen"]
  E --> F["Awards from ranked table"]
  F --> G["Publish results"]
```

Event fields: `submissionsEnabled`, `submissionsOpenAt` / `submissionsCloseAt` (CHECK keeps close after open; once judging has started the closing time can't be moved back into the future), `judgingStatus` (`NOT_STARTED`, `OPEN`, `CLOSED`), `judgesSeeAll`, `projectGalleryPublic`, `resultsPublishedAt`, `resultsAnnouncedAt`, `reviewsPerProject` (CHECK 1..20), `scoreNormalization` (`RAW` or `ZSCORE`), and the opt-in `emailEntrantsOnResults` and `emailSubmissionReceipts` (both default `false`).

Locking is deliberate: **entrant and judge writes take `FOR SHARE` on the `Event` row** (`lockEventShared`), **organiser changes take `FOR UPDATE`** (`lockEventForOrganiser`, scoped by `organisationId`). Closing the window, freezing the rubric or closing judging therefore serialises with in-flight submissions and scores. The window is compared with server time inside the write transaction (`isSubmissionWindowOpen`, which also requires `PUBLISHED`).

`setJudgingStatus` transitions:

| To | Allowed when |
| --- | --- |
| `OPEN` | Submissions on, results not published, at least one criterion. A submission window that is still open is closed at that moment (`submissionsCloseAt` becomes now, recorded as `submissionsClosedEarly`); opening judging before the window has opened is refused |
| `CLOSED` | Currently `OPEN` |
| `NOT_STARTED` | No scores or reviews exist and results are not published |

The status is written with `updateMany({ where: { judgingStatus: from } })` and audited `JUDGING_STATUS_CHANGED` in the same transaction.

Every organiser change writes its audit event in the same transaction as the change: settings, rubric changes (`JUDGING_CRITERION_CREATED`, `_UPDATED`, `_DELETED`, `JUDGING_CRITERIA_REORDERED`), judge assignment (`JUDGE_ASSIGNED`, `JUDGE_UNASSIGNED`, `JUDGES_AUTO_ASSIGNED`), award winners (`AWARD_WINNER_SET`, `AWARD_WINNER_REMOVED`, with `resultsPublished` saying whether results were already public), disqualification, judging status and results. Criterion and award names and disqualification reasons are organiser text and stay out of audit metadata.

### Submissions and entrant authority

`Submission` has exactly one of `teamId` or `rsvpId` (CHECK, each unique). `SubmissionStatus` is `DRAFT`, `SUBMITTED`, `WITHDRAWN`, `DISQUALIFIED`. Entrant authority is an `EntrantAuth` re-verified inside every transaction:

| Kind | From |
| --- | --- |
| `team-token` | Leader's `/team/:manageToken` (hash compared) |
| `team-member` | Signed-in team member at `/account/submissions/:eventId` |
| `solo-owner` | Signed-in owner of a solo RSVP |
| `solo-link` | `/submit/:token`: 32 random bytes, SHA-256 stored in `SubmissionLink`, emailed only to the registration's address |

`requestSubmissionLink` replaces the row (retiring the old link) and refuses crew and unconfirmed registrations; the action applies the `invite` rate limit per RSVP. Holding a ticket alone never opens a submission. Joining a team calls `retireSoloSubmissionForTeamTx`: a `SUBMITTED` solo project blocks the move, drafts and withdrawn ones are discarded. `submission-received` receipts are queued only when `emailSubmissionReceipts` is on.

### Submissions lock when judging opens

Judges must score what entrants submitted, and a published winner must stay as published. So once judging has started (`judgingStatus` is not `NOT_STARTED`) or results are published (`entrantChangesLocked`, checked under the `Event` lock):

- Entrants can no longer save, submit, edit or withdraw a project, whatever the window says ("Judging has started, so projects can no longer be changed or withdrawn. Contact the organisers."). The entrant page shows the project read-only.
- An entrant can't erase a project that is in the competition (`SUBMITTED` or `DISQUALIFIED`): disbanding the team, a solo entrant cancelling their registration, and the last member leaving are refused (`competitionRecordRemovalRefusalTx`). Other members can still leave; the team and its project stay.
- A team whose project is in the competition can't be changed from the entrant side (`teamEntryLockedTx`): no member added by the leader, no join by link or form, no solo registration moved in, no invitation or request sent or accepted, and no rename (the team name is what judges, results and awards show).

Organisers keep their own controls: rename, move, disqualify and reinstate, awards, reopening judging while results are unpublished, and deleting a team or registration with undo (which restores the judging record). Once judging has started or results are published, deleting or renaming a team whose project is in the competition, moving someone into it, and removing or moving away its last member or a solo entrant need judging management (`events.manage`): a co-organiser with only registration management gets "Judging has started and this entry's project is part of the competition, so only someone who manages judging can change or remove it now." (`organiserCompetitionRefusalTx` in `lib/core/submissionLifecycle.ts`, which reads the membership inside the transaction). Before judging starts nothing changes. Before judging starts, a disbanded team or cancelled solo RSVP still takes its submission with it (cascade).

### Judges and conflict of interest

Judges are organisation owners/admins or collaborators with the `JUDGE` grant. A judge-only collaborator (`hasNonJudgePermission` false) sees only the judging workspace. With `judgesSeeAll = false`, judges see only `JudgeAssignment` rows.

`conflictKeysFor(tx, eventId, userIds)` collects, for each judge, the RSVP and team ids of the registrations on the event that are the judge's own: those their account owns, **and** registrations without an account under the judge's account email (`attendeeKey` `guest:<that email>`, or a `guestEmail` equal to it in any letter case). That covers teammates added by a leader, guest sign-ups and organiser-added guests, which carry no account id. `hasConflictOfInterest` hides and refuses those entries at read and write, and automatic assignment never assigns them.

A review a judge already submitted stops counting once they conflict with the entry, with one exception (`reviewCountsDespiteConflict`): when the conflict comes only from registrations without an account that were all created **after** the review was submitted. Entrants control who registers under which address, so otherwise a team could void a judge's review by adding that judge's email after being scored. Such reviews keep counting and the Results tab lists how many there are (`lateConflictReviews`) for organisers to check. A judge registered under a different address can only be spotted by the organisers.

`saveJudgeScores` writes `JudgeScore` (unique per submission, judge, criterion; integers 0..`maxScore`). `submitJudgeReview` sets `JudgeReview.submittedAt` once every criterion is scored. Refusal codes for the mobile API: `JUDGING_CLOSED`, `INCOMPLETE_SCORES`, `NOT_VISIBLE`.

### Result score

For judge $j$ and submission $s$, with criteria $c$ of weight $w_c$ (1..10) and maximum $M_c$ (1..10), and score $x_{j,s,c}$ clamped to $[0, M_c]$ (an unscored criterion counts as 0), `judgeWeightedPercent` computes:

$$
p_{j,s} = 100 \cdot \frac{\sum_c w_c \, x_{j,s,c} / M_c}{\sum_c w_c}
$$

The raw result is the mean over the set $J_s$ of counted judges (a submitted review, still able to judge the event, no conflict of interest), rounded half away from zero to one decimal:

$$
R_s = \operatorname{round}_1\!\left(\frac{1}{|J_s|} \sum_{j \in J_s} p_{j,s}\right)
$$

**Adjust for harsh/generous judges** (`ZSCORE`). For each judge, $\mu_j$ and $\sigma_j$ are the mean and **population** standard deviation of that judge's $p_{j,s}$ over their counted reviews. `adjustedJudgeScore` maps each score to:

$$
a_{j,s} = \min\!\left(100,\ \max\!\left(0,\ 50 + 15 \cdot \frac{p_{j,s} - \mu_j}{\sigma_j}\right)\right)
$$

A judge with fewer than 3 counted reviews (`ZSCORE_MIN_REVIEWS`) or $\sigma_j \le 10^{-9}$ keeps $a_{j,s} = p_{j,s}$. The adjusted result $A_s$ is the rounded mean of $a_{j,s}$ over $J_s$. Both $R_s$ and $A_s$ are always computed; `scoreNormalization` only picks which one ranks. Ranking is standard competition ranking on the rounded score (ties share a rank: 1, 1, 3); submissions without a counted review have no score and no rank.

`loadJudgingResults` reads counted reviews already aggregated per review in SQL and calls `computeJudgingResultsFromReviews`. `tests/integration/judging-results-equivalence.db.test.ts` checks this path against the earlier in-memory implementation.

### Operations

- **Automatic assignment**: `planAutoAssignment` gives each submitted project `perProject` judges from the chosen pool, never a conflicted judge, balancing load with a min-heap and breaking ties on a hash of judge and project ids, so the same input always yields the same plan. `applyAutoAssignment` recomputes the plan and compares `planFingerprint` with the preview's, refusing if anything changed.
- **Progress**: `findOutliers` flags a judge more than 2 population SD from the others' mean on a project (with 3 or more judges), or, with exactly two judges, more than 25 points apart. `isStaleReview` flags saved, unsubmitted scores older than 24 h. Sections page 25 at a time.
- **Disqualify / reinstate**: private reason stored on the submission, audited; a disqualified or withdrawn project loses its award places.

### Judging aggregate cache

On a large hackathon the organiser ranking (`loadJudgingResults`, also used by the Awards picker and saved-view presets), the Progress model (`loadJudgingProgress`, `loadJudgingProgressPage`) and the Judges list (`loadJudgeProgress`) each read every judge's work on every project. `lib/judgingCache.ts` keeps the computed model in process memory so repeated views reuse it:

- Only events with at least 100 projects (`JUDGING_CACHE_MIN_PROJECTS`) are cached; smaller ones are computed on every request and never touch Redis. At most 24 entries per process, each kept 30 s (`JUDGING_CACHE_TTL_MS`); concurrent requests share one computation, and values are frozen.
- An entry is used only while every part of its key still matches, each read fresh per request: the judging settings that shape the result, a per-event **judging version** that every judging core bumps after its transaction commits (`invalidateJudgingAggregates`, kept in Redis under `yuyu:judging-version:` when `REDIS_URL` is set, so a write on one replica reaches all of them), a stamp of the event's projects and teams (count and summed `updatedAt`), and a digest of the eligible judges and their conflicts of interest.
- If Redis can't be read, the aggregate is computed without the cache, never served stale. Changes outside the application (direct SQL, an entrant renaming their account) show within 30 s.
- Each loader checks the event against the caller's organisation and the owner/admin role **before** it looks at the cache. The judge workspace, the mobile judging API, public results, the gallery and the CSV export use their own, uncached loaders.

The judge conflict-of-interest lookup reads registrations without an account with one equality on the lower-cased `guestEmail` (plus the `guest:` attendee key) instead of a pattern per judge.

### Awards and results

`EventAward` and `EventAwardWinner` (unique per award and place, and per award and submission) are filled by hand; only submitted projects can win. `publishResults` requires `CLOSED`, is idempotent, and under the organiser lock sets `resultsPublishedAt`. When `emailEntrantsOnResults` is on, the first announcement queues one `results-published` email per confirmed registration (deduplicated by address) and sets `resultsAnnouncedAt`; when off, nothing is queued and `sendResultsAnnouncement` can send later under the same lock. Unpublish and republish never email an address twice. The public pages (`/results`, `/projects`) use `loadPublicResults` and `loadProjectGallery` and follow the event page's access rules, returning a real 404 otherwise. The gallery appears only when `isProjectGalleryVisible` (window closed and `projectGalleryPublic`).

## Invariants

- **Organiser `FOR UPDATE`, entrant and judge `FOR SHARE`.** New writes must take the right lock on the `Event` row so status changes serialise with in-flight work.
- **Re-scope every id.** Each id from a browser is re-read with its `eventId`, and the event with its `organisationId`. `tests/integration/judging.db.test.ts` re-scopes entrant, organiser and judge ids to other events and organisations.
- **Window checked against server time in the transaction**, never only in the UI.
- **Rubric frozen after `NOT_STARTED`; scores frozen after `OPEN`.**
- **Conflict of interest at read, write and assignment.** Use `conflictKeysFor` + `hasConflictOfInterest` in any new judge-facing query, and `reviewCountsDespiteConflict` wherever submitted reviews are counted (results and progress both do).
- **Entries lock at judging open.** New entrant-side writes must check `entrantChangesLocked` (projects) or `teamEntryLockedTx` / `competitionRecordRemovalRefusalTx` (rosters and removals) under the `Event` lock.
- **Audit in the same transaction**, without organiser text in the metadata.
- **No private data in judge or public DTOs.** No emails, answers, tickets, scores, comments or disqualification reasons outside the organiser views. `tests/unit/judging-dto.test.ts` enforces it.
- **Hackathon emails are opt-in.** Never add an automatic send; both switches default to off and are copied on clone.
- **Every judging write invalidates the cache.** A new core that changes scores, reviews, assignments, the rubric, awards, settings or entries must call `invalidateJudgingAggregates(eventId)` after commit, and the organisation check must stay before `cachedJudgingAggregate`.
- **Scoring maths lives in `lib/judgingScore.ts` only.** Organiser tables, the CSV and the awards picker all use `computeJudgingResultsFromReviews`.
- **Crew are not entrants.** Submission and link cores filter `isCrew: false`.

## Making changes

**Change the scoring formula**

1. Edit `lib/judgingScore.ts` and keep `computeJudgingResults` and `computeJudgingResultsFromReviews` arithmetically identical.
2. Update `tests/unit/judging-score.test.ts` with fixed vectors, including ties and one-decimal rounding.
3. Run `tests/integration/judging-results-equivalence.db.test.ts`; update its reference implementation deliberately if the change is intended.
4. Update the formula in the in-app help and [HACKATHON.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/HACKATHON.md).

**Add a judging setting**: add the `Event` column (with a CHECK if bounded), extend the settings validator, write it in `updateJudgingSettings` under `lockEventForOrganiser` with an audit event, copy it in `cloneEvent`, and expose it in the setup DTO.

**Add a judge-side endpoint**: resolve with `resolveJudgeContext`, take `FOR SHARE`, apply visibility (`judgesSeeAll` or assignment, `SUBMITTED`, no conflict) and return a `JudgingRefusalCode` for refusals so the mobile API can map it.

## Testing

| Test | Covers |
| --- | --- |
| `tests/unit/judging-score.test.ts` | Formula, rounding, tie ranks |
| `tests/unit/judging-assignment.test.ts`, `judging-progress.test.ts`, `judging-validators.test.ts`, `judging-dto.test.ts`, `judging-permissions.test.ts`, `judging-outbox.test.ts` | Assignment, outliers, validation, DTO privacy, JUDGE grant, emails |
| `tests/unit/submission-actions.test.ts`, `submission-account.test.ts`, `judge-workspace.test.ts`, `hackathon-emails.test.ts`, `project-links.test.ts` | Entrant and judge surfaces |
| `tests/integration/judging-conflict-guest-email.db.test.ts`, `hackathon-entrant-lock.db.test.ts`, `judging-audit.db.test.ts` | Conflicts by guest email (including a late conflict), entry and roster locks after judging opens, audit rows |
| `tests/unit/judging-cache.test.ts`, `tests/integration/judging-aggregate-cache.db.test.ts` | Cache hits, the 100-project threshold, version bumps across replicas, stamps, TTL, Redis outage; every judging write reaches the next read; another organisation and judges get nothing |
| `tests/integration/judging.db.test.ts`, `judging-core.db.test.ts`, `judging-ops.db.test.ts`, `judging-results-equivalence.db.test.ts`, `judging-normalise-next.db.test.ts`, `judging-paging.db.test.ts`, `judging-organiser-paging.db.test.ts`, `hackathon-email-toggles.db.test.ts` | Database-backed rules and concurrency |
| `tests/e2e/judging.spec.ts`, `judging-ops.spec.ts`, `gallery.spec.ts` | Browser flows |

```bash
npx vitest run tests/unit/judging-score.test.ts tests/unit/judging-dto.test.ts
npm run test:integration -- tests/integration/judging.db.test.ts tests/integration/judging-results-equivalence.db.test.ts
npx playwright test tests/e2e/judging.spec.ts
```

## Further reading

- [HACKATHON.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/HACKATHON.md): the design contract
- [Teams](/features/teams) for team entrants
- [Permissions](/architecture/permissions) for the `JUDGE` grant
- [Mobile API](/api/mobile-api) for the judge workspace endpoints
