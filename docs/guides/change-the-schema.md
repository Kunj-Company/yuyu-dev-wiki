# Change the schema

## Goal

Ship a Prisma schema change as a reviewed, additive migration that runs safely against a live production database, can be rolled back, and keeps the schema checks green. `prisma/schema.prisma` is authoritative for the data model; the migration SQL in `prisma/migrations/<timestamp>_<name>/migration.sql` is what actually runs.

## Before you start

- Read [Data model](/architecture/data-model) and the lock checklist in `docs/production-operations.md` ("Lock checklist for the team, judging and large-event migrations").
- Have the development database running (`docker compose up -d`, see [Local setup](/start/local-setup)) and a separate disposable `yuyu_test` database for integration tests.
- Never use `npm run db:push` for a change that will be deployed (`AGENTS.md`, `docs/DEVELOPMENT.md`).
- Know which release is running in production. The previous release must keep working against the new schema until the rollout finishes, and possibly after an image rollback.
- Look up the newest migration on `main` (`ls -d prisma/migrations/2*/ | tail -1`). Your migration must sort after it (step 2).

## Steps

### 1. Edit `prisma/schema.prisma`

Prefer changes that are safe for existing rows:

| Change | Safe pattern | Real example |
| --- | --- | --- |
| New column | Nullable, or `NOT NULL` with a **constant** default (no table rewrite) | `Event.emailEntrantsOnResults Boolean @default(false)` (`20261028010000_hackathon_email_toggles`) |
| New table | New table with its own FKs and cascades | `SavedView` (`20261025010000_saved_views`) |
| New enum | New `CREATE TYPE` used only by a new column | `SavedViewSurface`; `EventEntryMode` (`20261230000000_walk_in_entry`) |
| New enum value on an existing enum | `ALTER TYPE ... ADD VALUE`, plus a rollback note (step 6) | `CREW` on `EventPageSectionType` (`20261029000000_event_crew`) |
| New index on a big table | Plan a `CREATE INDEX CONCURRENTLY` pre-build | `20261026000000_large_event_indexes` |

Avoid in a single release: dropping or renaming columns the running release still reads, tightening nullability without a backfill, and changing a column type in place.

Document intent next to the model with `///` comments, as `InstanceSetting` and `WebhookEndpoint.eventTypes` do.

### 2. Generate the migration without applying it

`npm run db:migrate` runs `prisma migrate dev`. Use Prisma's `--create-only` flag so you can edit the SQL before it is applied:

```bash
npm run db:migrate -- --create-only --name my_change
```

Then **rename the folder** so its timestamp sorts after the newest migration in `prisma/migrations/`. `prisma migrate deploy` applies migrations in directory-name order, and several migrations on `main` carry timestamps in the future (for example `20261230000000_walk_in_entry` was added on 2026-12-22, and the newest are dated `20270103…`). `migrate dev` names a new migration with the current time, which can sort before them, and a fresh database and an upgraded one would then apply migrations in different orders (`docs/DEVELOPMENT.md`). Keep the `<14-digit timestamp>_<snake_case_name>` form, and when several branches add migrations at once, sort after theirs too.

Never rename or remove a migration that is already on `main`: production has applied it.

CI enforces this. On every pull request the `quality` job of `ci.yml` fetches the base branch and runs `scripts/check-migration-order.mjs`, which fails when a directory is not named `<14-digit timestamp>_<snake_case_name>`, when a migration on the base branch was removed or renamed, when two migrations share a timestamp, or when a new migration sorts before the newest one on the base branch. Run it yourself before pushing:

```bash
node scripts/check-migration-order.mjs origin/main
```

### 3. Review and hand-edit the SQL

Open `migration.sql` and check indexes, nullability, defaults, cascades and backfills (`AGENTS.md`, "Data, schema, and background work"). Start the file with a comment explaining the change and whether it is purely additive. Recent migrations also state their locks in that comment, as `20261230000000_walk_in_entry` does. From `prisma/migrations/20261028010000_hackathon_email_toggles/migration.sql`:

```sql
-- Hackathon emails become opt-in per event (docs/HACKATHON.md). Purely
-- additive: existing events get false, so publishing results or submitting a
-- project queues no email until an organiser turns the matching switch on.
ALTER TABLE "Event" ADD COLUMN "emailEntrantsOnResults" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Event" ADD COLUMN "emailSubmissionReceipts" BOOLEAN NOT NULL DEFAULT false;
```

Prisma does not model CHECK constraints, so add them by hand. Name them `<Table>_<rule>`, as in `SavedView_name_length`, `EventGroup_max_people_range` (`CHECK ("maxPeoplePerBooking" BETWEEN 1 AND 20)`) or `RSVP_walk_in_needs_pass`. Use them for value ranges and for rules that tie columns together, so the database refuses a bad row even if application code has a bug. On a large table, adding a CHECK `NOT VALID` only avoids a long-held exclusive lock if `VALIDATE CONSTRAINT` runs as a separate, later step. Prisma runs one migration in a single transaction, so when both statements share a migration the lock is still held during the validation scan (roughly 70 ms per million rows, per `docs/production-operations.md`). On a small table that is cheap, as here. From `20261029000000_event_crew`:

```sql
-- Every RSVP row so far has isCrew = false, so the check is added NOT VALID
-- (cheap here because the table is small), then validated in the same migration.
ALTER TABLE "RSVP" ADD CONSTRAINT "RSVP_crew_shape"
  CHECK (NOT "isCrew" OR ("eventId" IS NOT NULL AND "teamId" IS NULL AND "status" = 'CONFIRMED')) NOT VALID;
ALTER TABLE "RSVP" VALIDATE CONSTRAINT "RSVP_crew_shape";
```

Raw SQL that writes or compares timestamps (in a backfill, say) must use the helpers in `lib/sqlTimestamp.ts` in application code. In migration SQL, avoid depending on the server `TimeZone`.

A migration that rewrites existing rows is not purely additive: say so in its comment and its notes. `20270103000700_org_invite_token_hash` hashes every stored organisation invite token into a new `tokenHash` column and keeps the old `NOT NULL` `token` column holding a placeholder, so the previous release's Prisma client can still read the table; a later release drops it. Because an old replica can still write a raw token during a rolling deploy, its release notes give the migration's idempotent `UPDATE` to re-run once every replica runs the new release, and `npm run db:verify` warns while unhashed links remain.

### 4. Check the locks

Prisma applies each migration in one transaction, with no lock timeout. From `docs/production-operations.md`:

- Any `ALTER TABLE` on an existing table takes an **ACCESS EXCLUSIVE** lock. While it waits, every new read and write of that table queues behind it. `Event` and `RSVP` are the hot tables.
- A plain `CREATE INDEX` blocks writes to the table until the build finishes (about 2 seconds per million registrations for the large-event indexes).
- Adding a foreign key to an existing table briefly blocks writes to the referenced table.

For each statement, write down the lock it takes and add a row to the "Recent schema migrations" table in `docs/production-operations.md`. Say plainly when registration and check-in wait for it (any `ALTER TABLE` on `Event` or `RSVP`), and that it should run outside doors-open hours, as the rows for `20261223000000_group_passes` and `20270103000500_outbox_organisation` do. If an index is large, document a `CREATE INDEX CONCURRENTLY IF NOT EXISTS` pre-build, as that page does, and use `IF NOT EXISTS` in the migration so it skips the index when it already exists.

The lock checklist recommends a `lock_timeout` on the migrator's `DATABASE_URL` only, so a blocked migration fails fast and rolls back instead of queueing the site. Spell TLS the way Prisma reads it: `…?sslmode=require&sslaccept=strict&options=-c%20lock_timeout%3D5s` (`sslmode=verify-full` is a `psql` setting that Prisma ignores, and the production check refuses it for a remote database).

### 5. Apply locally and update code

```bash
npm run db:migrate      # applies the edited migration and regenerates the client
npm run db:status
```

Then update the code that reads and writes the new fields. Keep `select` objects explicit, and add new fields to DTOs only when they are meant to leave the server (see [Extend the APIs](/guides/extend-the-apis)).

**A new model needs an entry in the [personal data registry](/features/personal-data)** (`lib/personalData/registry.ts`) in the same pull request. TypeScript refuses a registry without it, and `tests/unit/personal-data-registry.test.ts` checks the entry against the real schema: a model with a foreign key to `User`, `RSVP`, `PassBooking` or `Pass` cannot be classified not personal, and a personal one must say what the export, account deletion, anonymising and retention do with it. A new column that looks personal (an email, phone or user id) on a not-personal model must be listed in its `reviewedFields`.

### 6. Write the release notes and the rollback note

Give every new migration its own entry under "Migrations after the 2026-10-27 release" in `docs/PRODUCTION_RELEASE.md` (`### <migration name>`): what it adds or changes, its locks (linking the row in `docs/production-operations.md`), and a **Rollback** note saying whether an image-only rollback to the previous release keeps working and what to run first if not. Most migrations since the 2026-10-27 release have one; follow that pattern, and list the migration with its lock in the "Upgrade notes" of the `[Unreleased]` section of `CHANGELOG.md`, in apply order.

The previous release's Prisma client **cannot read rows that use a new enum value**. From `docs/PRODUCTION_RELEASE.md`, "Rollback":

> The old release's Prisma client cannot read the new enum values, so once a `JUDGE` co-organiser grant or a `CREW` event-page section has been saved, the old public event pages answer 500 and its dashboards throw.

For every enum value you add to an existing enum, extend that section with:

- a `SELECT count(*)` that shows whether any row uses the value yet (the image-only rollback is safe only while it is 0)
- the minimum cleanup SQL that would let the previous release run again

`AGENTS.md` makes this mandatory: "record new enum values in the rollback notes of `docs/PRODUCTION_RELEASE.md`".

### 7. Add the schema to `db:verify`

`scripts/verify-production-schema.mjs` (`npm run db:verify`) checks that production has the tables, columns, constraints, indexes and triggers the app relies on. Add your new table, column, constraint or index name to the matching list. For example, the `Event` column list includes `"emailEntrantsOnResults", "emailSubmissionReceipts"`, the constraint list includes `"RSVP_crew_shape"`, and the event-group work added `"Pass"`, `"PassBooking"`, `"RSVP.passId"`, `"RSVP_pass_attendee_key"` and the walk-in columns. It can also check a foreign key's delete rule (`RSVP_passId_fkey` must be `ON DELETE NO ACTION`) and print a warning for data a migration left to finish, as it does for unhashed invite links.

### 8. Pin the migration in a test

`tests/unit/migration-safety.test.ts` reads migration files and asserts what they do and don't contain. Add a case for your migration:

```ts
it("adds the hackathon email switches as NOT NULL DEFAULT false columns without rewriting rows", () => {
  const sql = readFileSync(resolve(root, "prisma/migrations/20261028010000_hackathon_email_toggles/migration.sql"), "utf8");
  expect(sql).not.toMatch(/\bDROP\b/i);
  expect(sql).not.toMatch(/^\s*UPDATE\s/im);
  expect(sql).toContain('ALTER TABLE "Event" ADD COLUMN "emailEntrantsOnResults" BOOLEAN NOT NULL DEFAULT false;');
  expect(sql).toContain('ALTER TABLE "Event" ADD COLUMN "emailSubmissionReceipts" BOOLEAN NOT NULL DEFAULT false;');
  expect(sql.match(/ADD COLUMN/g)).toHaveLength(2);
});
```

When you extend `db:verify`, pin that too: "makes the production schema check require the event-group pass and walk-in objects" in the same file asserts that the script names each new object.

If you added a CHECK or cascade that protects an invariant, also cover it against PostgreSQL. `tests/integration/schema-invariants.db.test.ts` holds the general database CHECKs; feature suites such as `saved-views.db.test.ts` cover their own CHECKs and cascades.

### 9. Check for drift

CI checks migrations three ways: the `migration-integrity` job of `ci.yml` runs `db:deploy` and `db:verify` on a fresh PostgreSQL 16, the `quality` job runs the migration-order check (step 2) on pull requests, and the Quality gate (`.github/workflows/quality.yml`) migrates a fresh database, runs `db:verify`, requires no drift, and later builds the migration image and runs `npx prisma migrate status` from it against that database. The drift check (`DATABASE_URL` is set in the job environment):

```bash
npx prisma migrate diff --from-url "postgresql://yuyu:yuyu_dev@localhost:5432/yuyu_test" --to-schema-datamodel prisma/schema.prisma --exit-code
```

Run the same command locally against your migrated development database.

::: warning
Do not run integration tests or `migrate diff` experiments against a non-disposable database. `TEST_DATABASE_URL` must point at `yuyu_test`, never `yuyu_dev` or production.
:::

## Checklist

- [ ] Change is additive: nullable or constant-default columns, new tables, new enums (or the notes say what it rewrites)
- [ ] Migration folder sorts after the newest migration on `main`; `node scripts/check-migration-order.mjs origin/main` passes; no migration on `main` renamed
- [ ] `migration.sql` starts with a comment explaining the change and whether it is purely additive
- [ ] Hand-written CHECKs are named `<Table>_<rule>`; CHECKs on existing tables use `NOT VALID` then `VALIDATE`
- [ ] Lock for each statement recorded; row added to "Recent schema migrations" in `docs/production-operations.md`
- [ ] Large indexes have a documented `CONCURRENTLY` pre-build and use `IF NOT EXISTS`
- [ ] Entry added under "Migrations after the 2026-10-27 release" in `docs/PRODUCTION_RELEASE.md` (adds, locks, rollback) and the migration listed in the `CHANGELOG.md` upgrade notes
- [ ] New enum values on existing enums listed in the `docs/PRODUCTION_RELEASE.md` rollback notes, with a count query and cleanup SQL
- [ ] `scripts/verify-production-schema.mjs` lists the new tables, columns, constraints and indexes
- [ ] Case added to `tests/unit/migration-safety.test.ts`
- [ ] Integration coverage for new constraints and cascades
- [ ] New models classified in `lib/personalData/registry.ts`, and personal ones added to the table in `docs/PERSONAL_DATA.md`
- [ ] `migrate diff --exit-code` reports no drift

## Verify

```bash
node scripts/check-migration-order.mjs origin/main
npm run db:status
npm run db:verify
npx prisma migrate diff --from-url "$DATABASE_URL" --to-schema-datamodel prisma/schema.prisma --exit-code
npx vitest run tests/unit/migration-safety.test.ts
npx next typegen && npx tsc --noEmit
DATABASE_URL="postgresql://yuyu:yuyu_dev@localhost:5432/yuyu_test" npm run db:deploy
TEST_DATABASE_URL="postgresql://yuyu:yuyu_dev@localhost:5432/yuyu_test" npm run test:integration
```

In production the migration runs once as a release job with `npm run db:deploy` (the Helm migration Job, when enabled), never at application start. See [Deployment](/reference/deployment).
