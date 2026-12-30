# Personal data registry

The personal data registry is how Yuyu knows where personal data lives and what happens to it. `lib/personalData/registry.ts` classifies **every Prisma model**, in schema order, as personal or not personal. For each personal model it answers four questions (what goes in the personal export, what account deletion does, what anonymising a registration or booking does, and what retention removes), each with a rule and, where code has to act, a handler. The personal export, [account deletion](/features/account-deletion), guests' data requests, the event-group **Remove personal details** and [retention policies](/features/retention-policies) all walk the registry instead of listing tables themselves, and a unit test fails when a model is added without an entry. This page covers roadmap item 2.1.

## Key files

| Path | Role |
| --- | --- |
| `lib/personalData/registry.ts` | `personalDataRegistry`: one entry per model |
| `lib/personalData/types.ts` | The rule types: export, deletion, anonymise, retention and `Disclosure` |
| `lib/personalData/run.ts` | Runners: `loadPersonalExport`, `deleteForUser`, `anonymiseRegistrations`, `anonymiseBookings`, `countRetention`/`runRetention`, `runPolicyRetention` |
| `lib/personalData/exportLoaders.ts` | One loader per export section, `ACCOUNT_EXPORT_SECTIONS`, `ACCOUNT_EXPORT_LIMIT` (2,000 rows a section) |
| `lib/personalData/anonymise.ts` | Anonymise handlers for registrations and bookings |
| `lib/personalData/accountDeletion.ts` | Deletion handlers for rows no foreign key reaches (keyed by email, or a user id inside text) |
| `lib/personalData/groupRetention.ts`, `lib/personalData/policyRetention.ts` | Event-group removal and retention policy handlers |
| `lib/personalData/placeholder.ts` | `ANONYMISED_NAME`, `anonymisedEmail`, `isAnonymisedEmail` |
| `lib/accountDataExport.ts`, `app/api/exports/account/` | The personal JSON export (`GET /api/exports/account`) |
| `tests/unit/personal-data-registry.test.ts` | The registry's completeness and consistency checks |

## How it works

### The four questions

| Question | Rule | Handler |
| --- | --- | --- |
| Personal export | `exportForUser`: owns a section (`section` + `load`), is part of one (`includedIn`), or is `excluded` with the reason | `load(client, { userId, user })` |
| Account deletion | `deleteForUser`: `cascade` from a parent, `set-null` (row stays, link cleared), `delete` (handler), `anonymise`, `none` (saying what does remove it), or `account` (the `User` row) | `run(client, { userId, email })` |
| Anonymising a registration or booking | `anonymise`: a handler for the `registration` or `booking` target, `keep` (with the reason), or `not-applicable`. A handler on a model no foreign key ties to the target says how it finds its rows instead (`matchedBy`) | `run(client, ids, now)` |
| Retention | `retention`: `remove` (scoped handlers), `anonymised` (through its registration's or booking's rule), `expires` (an existing clean-up deletes it), or `keep` | `eventGroup: { counter, count, run }`, `policy: [{ target, stage, run }]` |

A not-personal entry gives its reason instead. Handlers take the database client as an argument and never import it, so the registry can be read and tested without a database and every handler runs in the caller's transaction. **Handlers never audit, never open a transaction and never decide whose data may be touched**: callers own access checks, locks and audit.

### Runners

The runners in `lib/personalData/run.ts` walk the personal entries in registry order, so a model added to the registry is covered without changing callers:

- `loadPersonalExport(client, userId)`: the profile first, then every section's loader in parallel. `lib/accountDataExport.ts` shapes it for `GET /api/exports/account` (format version 1; needs a sign-in within the last 10 minutes, otherwise a `403` with `X-Yuyu-Reauth-Required: 1` and the card offers **Sign in again**; `dataExport` bucket, 5 an hour; audited `ACCOUNT_DATA_EXPORTED`). The sections are `user`, `signInProviders`, `memberships`, `registrations`, `feedback`, `passBookings`, `collaborations`, `emailPreferences`, `speakerProposals`, `emailSuppressions`, `organisationFollows`, `connectedApps` and `pushDevices`.
- `anonymiseRegistrations(client, rsvpIds, now)` and `anonymiseBookings(client, bookingIds, now)`: keep each row for counts and remove the person. Used by account deletion, guests' **Remove my details** and the retention policy's guests part. Handlers with `matchedBy` run first, while the registration still holds the person's address.
- `deleteForUser(client, { userId, email })`: deletes the rows no foreign key reaches (verification tokens with the account's identifiers, invitations to its address, outbox messages to it, its follows and its speaker proposals). Run it in the transaction that deletes the `User` row; the database then applies the cascades and set-nulls the registry records.
- `countRetention` / `runRetention(client, { kind: "eventGroup", groupId })`: the organiser's **Remove personal details** after an event group ends (`lib/core/groupPersonalData.ts`, see [Event groups](/features/event-groups)).
- `runPolicyRetention(client, { target, targetId, stage }, limit, now)`: one batch of a retention policy step, through every model's `policy` handlers for that target (`event`, `eventGroup`, `occurrence`) and part (`answers`, `feedbackText`, `guests`).

### Anonymised values

Anonymising keeps the row, its status, check-ins and links (team, pass, crew flag), so event counts, analytics and history stay correct.

- Names become **Deleted person** (`ANONYMISED_NAME`).
- Emails become `removed+<row id>@anonymised.invalid`. `.invalid` never resolves (RFC 2606), and the row id keeps the value unique where an email column is unique per event. Yuyu never mails one: broadcast recipient lists and counts skip it, and the outbox drops any queued message addressed to it before it uses the send allowance (counted as skipped on a broadcast).
- A dedupe key built from an account or email (`user:…`, `guest:…`, and sponsor staff passes' `sponsor:<sponsorId>:<email>`) becomes `removed:<id>`, so the person can register again. Pass and child keys hold only ids and stay.
- A child registered with a parent is anonymised with the parent. Consent time and wording version stay.
- Feedback is detached from the registration, and its certificate stops working (the token and the name-bearing snapshot are cleared). Answers to email and phone questions are deleted; other answers stay with the anonymous response (free text is the retention policy's **Feedback free text** part).
- Answers, agenda stars, sponsor leads, attendance replies, wallet passes, ticket-page push devices, team seeker profiles, join requests and submission links are deleted; crew cards are anonymised; integration sync rows are marked so the next sync overwrites the outside copy.
- Email in the outbox about the registrations is deleted, whether it is waiting, sent or failed, so a pending message is never sent afterwards (`deleteOutboxMessagesForRegistrations` in `lib/personalData/anonymise.ts`). No foreign key reaches a queued message, so the handler matches its payload (`matchedBy`): the registration id (the team decline `rsvp-status` email carries it too), its ticket token (also in a parent's `children` list), its crew card id, an anonymised booking's booking email, and messages to the person's address that name the registration's event, team or submission. Only the guest-facing kinds in `OUTBOX_KINDS_ABOUT_REGISTRATIONS` are looked at, in the registrations' organisations or rows without one. A message a worker is sending at that moment finishes and goes with the outbox clean-up. Account mail (password reset, verification), staff mail the same account got about the event and the mail of a booking that is not itself anonymised stay.
- A booking is marked `dataRemovedAt` (the first time is kept).

### Disclosures

A personal entry lists in `disclosures` each route by which its data can leave Yuyu through an integration an organisation set up: the channel, the scope that must be granted, the columns sent and what is left out. Today the channel is the [machine API](/api/machine-api), with the scopes in `API_PERSONAL_DATA_SCOPES` (`lib/api/v1/scopes.ts`): `participants:read`, `participants:attendance:read`, `registrations:read`, `participants:contact:read`, `participants:answers:read`, `checkins:read`, `programme:read` and `teams:read`. The registry test checks that every listed column exists, that no secret column (token, hash, password, encrypted value) is listed, and that the scopes named are exactly that list, so a new scope returning personal data cannot ship without its entry. AI assistants connected through MCP use the same scopes and DTOs.

### Classification at a glance

Personal models include the account (`User`, `Account`, sessions, connected AI assistants), memberships and collaborations, registrations and everything hanging off them (answers, check-in days, attendance checks, teams' seeker data, submission links, agenda items, sponsor leads, wallet passes, push devices), event-group bookings and passes, crew members and shift assignments, feedback, speaker proposals, the email tables keyed by an email HMAC (`EmailPreference`, `EmailSuppression`, `EmailSoftBounce`, `EmailSendRecord`), followers and audit and check-in actor links. Not personal: organisation and event configuration and content, machine identities, link tables, operational state (`DeliveryTurn`, `OperationalHeartbeat`, `InstanceSetting`, `RetentionState`, `EmailBounceMailboxState`, `EmailFeedbackReceipt`, `EmailProviderWebhook`) and the daily count tables. Yuyu's `docs/PERSONAL_DATA.md` has the full table, model by model; the registry test checks that it names every personal model.

Some choices worth knowing:

- **Email preferences and suppressions outlive the account.** They are keyed by an HMAC of the address, not the account, so a deleted account's opt-outs keep working and a bouncing mailbox stays suppressed.
- **Speaker records and sponsor contacts** are managed by the organiser, not the account, and are not deleted with it.
- **Bookings and proposals follow who made them.** The export and account deletion take the event-group bookings the account made, and bookings made signed out whose contact is the account's verified email; another account's booking that names the address is never exported to the contact or anonymised by the contact's account deletion, places and registrations included. Speaker proposals are matched the same way: those sent from the account, and those sent signed out to its verified address; a proposal sent from one account is never reached by another account that verifies the same address.
- **Judge scores and reviews** are deleted with the account (cascade), as before the registry. Keeping them as "Removed account" is an open follow-up.
- **An integration connection's account label** (what the outside service calls the account) stays when the member who connected it deletes their account, because owners need it to know which outside access they would revoke.

## Invariants

- **A pull request that adds a Prisma model adds its registry entry.** TypeScript refuses a registry without it.
- **Handlers are pure data operations.** They take the client, never audit, never open transactions and never check access.
- **Anonymise, don't delete, rows that counts depend on.** Registrations and bookings keep their rows, statuses and check-ins.
- **Never send mail to an anonymised placeholder.** Check `isAnonymisedEmail` wherever recipients are listed.
- **Every personal-data scope is declared.** A machine API scope that returns personal data needs a `disclosures` entry.

## Making changes

When you add a model, add its entry in `lib/personalData/registry.ts` and describe in the pull request what the export, deletion, anonymising and retention do with it. `tests/unit/personal-data-registry.test.ts` reads the Prisma DMMF and fails when:

- a model is missing, or an entry names no model, or a listed column does not exist;
- a model with a foreign key to `User`, `RSVP`, `PassBooking` or `Pass` is classified not personal, or a not-personal model has a column that looks personal (an email, phone or user id) not listed in `reviewedFields`;
- a `cascade` or `set-null` claim does not match the real foreign key, or a cascade chain does not end at `User`;
- an export section has no loader or two, or an `includedIn` names no section;
- a `registration` or `booking` handler is on a model not keyed that way and gives no `matchedBy`;
- the event-group removal or a retention policy step gains or loses a model, or a model removed by an anonymise handler is marked `keep`.

Update the table in Yuyu's `docs/PERSONAL_DATA.md` too. See [Change the schema](/guides/change-the-schema).

## Testing

| File | Covers |
| --- | --- |
| `tests/unit/personal-data-registry.test.ts` | Completeness, foreign keys, sections, handlers, disclosures, the docs table |
| `tests/integration/personal-data-registry.db.test.ts` | Handlers against a real schema, including the outbox messages deleted on anonymising |
| `tests/integration/guest-data.db.test.ts` | **Remove my details**, including the mail of ended and upcoming registrations |
| `tests/unit/account-data-export.test.ts`, `tests/integration/account-export-bookings.db.test.ts` | The export |
| `tests/integration/group-personal-data.db.test.ts` | Event-group removal through the registry |

## Further reading

- [docs/PERSONAL_DATA.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/PERSONAL_DATA.md)
- [Account deletion and guests' data](/features/account-deletion), [Retention policies](/features/retention-policies), [Data model](/architecture/data-model)
