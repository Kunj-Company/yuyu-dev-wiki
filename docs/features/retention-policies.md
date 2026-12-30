# Retention policies

Organisations can choose to remove guests' personal details a set time after each event ends; the super-admin can cap that time for every organisation and set how long the audit log is kept. **Everything is off by default**: with nothing chosen, no organisation, event or instance sees any change. Removal anonymises registrations and bookings through the [personal data registry](/features/personal-data), so counts, check-ins and analytics stay. Owners get an email at least 14 days before anything is removed. A daily job, run from the one-minute scheduler, does the work in small batches. This page covers roadmap item 2.3.

## Key files

| Path | Role |
| --- | --- |
| `lib/retention/policy.ts` | The offered periods, `effectivePeriods`, `retentionSchedule`, `dueStages`, `needsNotice`, validation. Pure and shared by forms, the dashboard and the job |
| `lib/retention/settings.ts` | Loading the policy for an organisation, event, group or instance |
| `lib/retention/notices.ts` | `withdrawRetentionNotices`, `isRetentionNoticeCurrent`, `markRetentionNoticeDelivered` |
| `lib/retention/job.ts` | `runRetentionPolicies`, `claimRetentionRun`, `runRetentionWork`; batch and budget constants |
| `lib/core/retention.ts` | `updateOrganisationRetention`, `updateEventRetention`, `updateInstanceRetention` (validate, withdraw notices, audit) |
| `app/actions/retention.ts` | Thin Server Actions: access, rate limit, Zod |
| `lib/email/retentionNotice.ts` | The `retention-notice` email |
| `lib/personalData/policyRetention.ts` | The registry's retention policy handlers |
| `components/org/RetentionPolicyForm.tsx`, `components/event-dashboard/EventRetentionCard.tsx`, `components/event-dashboard/RetentionNotice.tsx`, `components/super-admin/RetentionSettingsForm.tsx` | The settings forms and the Overview notice |

## How it works

### Settings

| Where | Who | Setting | Values | Default |
| --- | --- | --- | --- | --- |
| Organisation → Settings → **Retention** | Owner (`org.retention`, owner-only, after a sign-in within the last 10 minutes; admins and custom roles with `org.settings` see it read-only) | Guests' personal details | off, 3, 6, 12, 24 or 36 months after an event ends | off |
| | | Registration answers (may go sooner) | with the rest, 1, 3, 6, 12, 24 or 36 months, never longer than the above | with the rest |
| | | Feedback free text | keep, 1, 3, 6, 12, 24 or 36 months | keep |
| Event → Settings → **Retention** | Owners and admins (`events.manage` and `guests.removeData`, which no custom role can hold) | A shorter period for this event | follow the organisation, or 1 to 36 months, never longer than the organisation's | follow |
| Super admin → Settings → **Retention** | Super-admin (`requireSuperAdminMfa`) | Longest any organisation may keep guests' details | no limit, 3 to 36 months | no limit |
| | | Audit log | keep everything, 12, 24, 36, 60 or 84 months | keep |

The columns are `Organisation.retentionGuestMonths`, `retentionAnswerMonths`, `retentionFeedbackTextMonths`; `Event.retentionMonths`; `InstanceSetting.retentionMaxGuestMonths`, `auditLogRetentionMonths`. CHECK constraints keep each in its offered list, and `lib/retention/policy.ts` holds the same lists (`GUEST_RETENTION_MONTHS`, `EARLY_RETENTION_MONTHS`, `AUDIT_RETENTION_MONTHS`). All three actions use the `action` rate-limit bucket. An event in an event group has no period of its own: it follows its group.

### Which period applies

`effectivePeriods` works out three parts for each target:

- **guests**: the smallest of the instance limit, the organisation's period and the event's own shorter period. The instance limit is a maximum for every organisation, so it applies even when the organisation's own policy is off.
- **answers**: the organisation's answers period, never longer than guests.
- **feedbackText**: only when the organisation chose a period for it (capped by the event's own). Anonymised feedback no longer names anyone, so without a period it stays.

| Target | Counts from | Own shorter period | Parts |
| --- | --- | --- | --- |
| Event not in a group | Its end | Yes | answers, feedbackText, guests |
| Event in a group | The group's end (the later of the group's end and its last event's end) | No | answers, feedbackText, guests |
| Event group | The same | No | answers (group questions), guests (bookings) |
| Series date | Its own end | No | guests |

### What each part removes

Each registry handler removes at most one batch per call and returns 0 when nothing is left (`runPolicyRetention`).

| Part | Event | Event group | Series date |
| --- | --- | --- | --- |
| answers | `RsvpAnswer` deleted | `PassAnswer` deleted | – |
| feedbackText | Text, long text, email and phone feedback answers deleted; ratings and choices stay | – | – |
| guests | Every `RSVP` anonymised through `anonymiseRegistrations` (and with it every model that has a registration anonymise handler, including the queued, sent and failed outbox email about those registrations, so a pending one is never sent); `EventInvite` deleted; email and phone feedback answers deleted | Every `PassBooking` anonymised through `anonymiseBookings` | Every `RSVP` of the date anonymised |

What stays: every row's status, check-ins, team names, projects and results, `RsvpStatusChange`, the daily count tables and every analytics number. A series' invite list stays while the series exists. Accounts are never deleted by a retention policy.

### Notice before removal

Nothing is removed sooner than **14 days** after the owners' notice was **delivered** (`RETENTION_NOTICE_DAYS`):

1. When a target's first pending part becomes due within 14 days and no notice stands for it, the job records one on its `RetentionState` row (`noticeAt` and a random `noticeBatch`) and queues one `retention-notice` email per owner, listing all of that organisation's newly noticed targets (at most 50 items, then "and N more"), with a link to Settings.
2. Delivery re-checks that the recipient is still an owner at the address on their account and that the notice is still current, and drops the message otherwise. When the first owner's email is handed to the mail server, `noticeDeliveredAt` is set on every row of that batch. If SMTP is down, nothing is removed; a notice still undelivered after 14 days is queued again under a new batch. When no owner can be emailed at all, the notice counts as delivered when recorded (`recipients: 0` in the audit), so the policy still applies.
3. A part is removed once its due date has passed **and** the notice was delivered at least 14 days ago. Turning a policy on for events that ended long ago therefore gives 14 days' warning, not an immediate removal.
4. **Any change** to a policy (organisation, event or instance limit) withdraws every notice that still has a part left to remove, and the owners are told again under the new policy. Saving the same values again withdraws nothing.

The event dashboard's **Overview** shows "Personal details will be removed on …" to people who manage its guests, and the date it happened afterwards.

### The daily job

`runRetentionPolicies` is called by every scheduler pass (`runOutboxScheduler`, from the in-process worker or `POST /api/internal/outbox`) and never fails that pass:

- **Claim.** `claimRetentionRun` upserts the `OperationalHeartbeat` row `retention-policies` only when the last complete run is more than a day old and no claim is younger than 10 minutes, atomically, so one replica works at a time. Once the day's run is done, a pass costs one read.
- **Work.** For each organisation with a period (every organisation when the instance limit is set): plan its targets, send notices in one transaction per organisation, then remove due parts in batches of 200 rows (`RETENTION_BATCH`), each in its own transaction under the target's row lock (`Event` `FOR UPDATE`; `EventGroup` `FOR UPDATE` then its events `FOR SHARE` in id order; `EventInstance` `FOR UPDATE`). Each batch re-reads the notice and each target re-reads the policy.
- **Budget.** A pass works for at most 15 seconds (`RETENTION_PASS_BUDGET_MS`). If time runs out it records the last finished organisation in `OperationalHeartbeat.resumeAfter` and the next pass resumes after it. The run counts as complete only when everything due is done.
- **Audit log.** With an audit retention set, entries older than that are deleted in batches of 5,000.
- **Heartbeat.** A complete run sets `lastSucceededAt`, with the targets changed and failed; failed targets raise an operational alert and are retried the next day. Super admin → Operations shows the last run.
- **Late additions.** A target whose guests were removed but which has since gained a registration is processed again at the next run, without a new notice.

### Audit

Counts only, never names, addresses, titles or answers:

| Action | Actor | Metadata |
| --- | --- | --- |
| `RETENTION_POLICY_UPDATED` | Owner | The three periods, `noticesWithdrawn` |
| `EVENT_RETENTION_UPDATED` | Owner or admin | `months` |
| `INSTANCE_RETENTION_UPDATED` | Super-admin | New and previous values, `noticesWithdrawn` |
| `RETENTION_NOTICE_QUEUED` | None (the job) | `targets`, `recipients` |
| `RETENTION_PERSONAL_DATA_REMOVED` | None (the job) | `stage`, `rows`, `finished`; target type and id |
| `AUDIT_LOG_PURGED` | None (the job) | `deleted`, `olderThanMonths` |

### Data

Migration `20270204130100_retention_policies` adds the nullable period columns with their CHECKs (added `NOT VALID`, then validated), `OperationalHeartbeat.resumeAfter`, and `RetentionState`: one row per noticed event, event group or series date (exactly one of `eventId`, `eventGroupId`, `eventInstanceId`, each unique and cascading), with `noticeAt`, `noticeBatch` (indexed), `noticeDeliveredAt`, `answersRemovedAt`, `feedbackTextRemovedAt` and `guestsRemovedAt`. Ids and times only, classified not personal. The `retention-notice` kind is `essential` and in `OUTBOX_KINDS_ADDED_AFTER_1_1`.

## Invariants

- **Off by default.** No period chosen means no notice, no removal and no change.
- **Never remove without a delivered notice at least 14 days old**, and withdraw notices whenever a policy changes.
- **Remove through the registry** (`runPolicyRetention`), in bounded batches under the target's lock, so a model added later is covered and counts stay correct.
- **Never fail the scheduler pass**, and never hold one longer than the 15-second budget.
- **Never delete accounts** in a retention policy.

## Testing

| File | Covers |
| --- | --- |
| `tests/unit/retention-policy.test.ts` | Periods, calendar months, schedule, notice and removal timing, validation |
| `tests/unit/personal-data-registry.test.ts` | Which models each part reaches |
| `tests/unit/retention-notice-email.test.ts` | Payload checks and escaping |
| `tests/integration/retention-policies.db.test.ts` | Off by default, staged removal in batches, other tenants untouched, hand-over between passes, racing passes, groups and series dates, permissions, withdrawn and resent notices, the instance and audit limits |
| `tests/e2e/retention-policies.spec.ts` | Owner and admin flows |

## Further reading

- [docs/RETENTION.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/RETENTION.md)
- [Personal data registry](/features/personal-data), [Background jobs](/architecture/background-jobs), [Tenancy and permissions](/architecture/permissions)
