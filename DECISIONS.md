# Decisions

Decisions made while building and maintaining the Yuyu developer wiki, newest first. Each entry says what was decided and why, so the reasoning is not lost.

## 2026-12-30

### Document the hardening round merged into Yuyu on 2026-12-29 and 2026-12-30 (Yuyu PRs #244 to #251)

- **Decision:** one wiki pull request covers the eight changes, because they share pages (the security checklist, operations, configuration, permissions, personal data and the check-in pages). #252 changed tests only and needs no page.
- **No release digest entry.** Yuyu's `CHANGELOG.md` has no entry for these changes yet (each pull request leaves it for a combined entry), so "Yuyu releases" is unchanged; the digest gets them when that entry lands.
- **Pages describe behaviour and operator steps only.** The security checklist marks the new items *(hardening, December 2026)* and says what each rule is and which files and tests hold it, not what it replaced.
- **Upgrade steps live in one place**, a new "Deployment and security hardening (no migration)" section on [Operations](/deploy/operations), which the Docker, Kubernetes and staging pages link to. The `v2.`/`v3.` rollback queries there were checked against `prisma/schema.prisma`.
- **Numbers come from the code**, for example `checkinStationPinIpFailures` at 10 an hour (`lib/rateLimit.ts`).
- **Stale statements corrected while here:** a password reset no longer clears the MFA wrong-code count; broadcasts need `guests.email`, not owner or admin; custom roles never hold **Manage webhooks**; and the iOS repository's dev-server stack needs `ALLOW_INSECURE_PRODUCTION_TESTS_LOCALLY=1` with a current Yuyu build (noted on [Mobile apps](/build/mobile-apps); the change itself belongs in that repository).

## 2026-12-28

### Document the changes merged into Yuyu on 2026-12-28 (Yuyu PRs #234 to #240)

- **Decision:** one wiki pull request covers the seven changes, because they share pages (the security checklist, data model, permissions, operations, feature list, glossary and the release digest). The earlier pull request for the form and answer limits (#237) was checked against merged `main` and merged on its own first; this one adds the remaining limits from that change.
- **Numbers come from the code, not from pull request descriptions.** The per-address door registration caps are 600 an hour and 3,000 a day (`lib/rateLimit.ts`); an earlier description of that change gave other figures.
- **The digest keeps the wiki's own section, "Unreleased: after the 2027 roadmap release"**, although upstream lists these entries in its single "after the 2026-10-27 release" section, as for the badge designer.
- **Ticket token and check-in code get their own section on [Tickets & check-in](/features/tickets-and-check-in)**, and the other pages link to it instead of repeating the table. The glossary keeps "Check-in token" for `RSVP.checkInToken`, the column's name, and adds "Check-in code" for `RSVP.scanCode`.
- **"When a member loses access" lives on the permissions page**, beside "Grants and invites follow membership", with short sections on the integrations and webhooks pages that link to it.
- **Mobile contract 1.11.0 is listed as reserved**, as the OpenAPI file says, with no description of routes, because nothing for it is in the contract document on `main`.
- **Two stale statements were corrected while here**, both checked against the repositories: the mobile contract number on the build overview and client apps pages (1.6.0, now 1.12.0), and the row on the mobile apps page that said Android did not match roster hashes (its `main` does). The rest of the mobile apps status table still carries its 23 December date and was not re-verified.

## 2026-12-27

### Document the badge designer for blank paper or pre-printed cards (Yuyu PR #233)

- **Decision:** the new design settings are described on the existing [Badges & bulk printing](/features/badges) page, in new "Blank paper and pre-printed cards" and "Background images" sections, not on a new page. They are part of the same `EventBadgeDesign.design` JSON and the same core, and no migration came with them.
- **The release digest gets a new "Unreleased: after the 2027 roadmap release" section**, because the roadmap section describes what PR #231 merged and this change came after it.

## 2026-12-26

### Document the 2027 roadmap release (Yuyu `feat/roadmap-2027` into `main`)

- **Decision:** the roadmap is documented in one wiki pull request, built from four area branches (privacy and email; attendee and programme; door, organisation and operations; API, integrations and MCP) and merged with keep-both resolutions in the shared tables. It documents the release as a whole and merges only after the Yuyu release pull request lands in `main`. `SOURCE_COMMIT` and the "About these docs" commit stay at `0906edfe`: the area pages were checked against `feat/roadmap-2027` (`82fb52d5`, then `a7f87413` for the email template fix), not as a full re-verification of every page.
- **One page per feature module, in the existing sections.** New feature pages sit in the Features sidebar beside their neighbours: the email and privacy pages right after **Email & broadcasts**, the programme and audience pages after **Events & websites**, **Session check-in** after **Per-day check-in**, walk-ins, badges and wallet passes after check-in, shifts and the sponsor portal after crew, push after the email and privacy pages, integrations after Analytics and custom roles before Super admin. No new sidebar group. Pairs that are one module in the code share a page: session check-in and its mobile part (contract 1.9.0); the call for speakers' set-up, review and decisions; the permission catalogue and custom roles (`/features/custom-roles`); the integrations framework with Google Sheets and Notion (`/features/integrations`); organisation email templates with the 8.1 agent reference (`/features/email-templates`).
- **MCP is an API page** (`/api/mcp`, beside the machine and mobile APIs, so it also appears in the Integrate menu), because it wraps `/api/v1`. The machine API page was rewritten rather than patched: the old page described a read-only API with three scopes.
- **Privacy pages are feature pages, not architecture pages**, to keep one page per module. The personal data registry page summarises the registry and links to Yuyu's `docs/PERSONAL_DATA.md`, which the registry test keeps complete, instead of copying the per-model table. Likewise the custom roles page holds the catalogue with Owner, Admin, Member and Custom columns but leaves the "Checked by" column to Yuyu's `PERMISSIONS.md`.
- **Permissions are described in catalogue terms.** Rows that said "owner/admin" now name the permission the code checks (`events.manage`, `guests.manage`, `analytics.view`, `guests.email`). The removed helpers (`hasRoleAtLeast`, `isOrgAdmin`, `requireOrgRole`, `guardOrgRole`, `canCreateEvent`) are named once, as gone, so readers of older code know what replaced them; the guides were updated to `guardOrgPermission` and `requireOrgPermission`. The catalogue has 22 permissions on the branch (upstream's changelog says 18, the number when 1.1 shipped).
- **`takesCapacity` quotes the real definition** (`lib/registrationKinds.ts`, re-exported by `lib/teamUnits.ts`), which leaves out crew, sponsor staff passes and speaker tickets, on the crew, teams and registration pages.
- **Shared tables were merged, not split by area:** one migrations table in name order on the data model page (the attendee branch had put nine migration rows in the CHECK table by mistake; they were moved), one model map that now lists all 138 models (the door branch's 20 models had no row), rate limits as one row per area in the configuration table, and one testing table for the roadmap plus the existing API table. Security checklist items are tagged *(roadmap 2027)*, in line with the earlier *(December 2026)* tags.
- **Operations rows 27 to 66** come from Yuyu's `docs/PRODUCTION_RELEASE.md`: each row's locks and rollback text is that document's own text with its relative links removed, so the wiki does not paraphrase lock profiles. Row 27 is `20270115000000_organisation_email_templates` (Yuyu #164), which was on `main` but not yet documented; the December entry's note about renumbering is resolved by inserting it there.
- **Where Yuyu's docs and code disagree, the wiki follows the code:**
  - `docs/EMAIL_TEMPLATES.md` and `EMAIL_PREFERENCES.md` name three or four opt-out template kinds; `catalog.ts` marks six (`optOut: true`, including `crew-shift-schedule` and `crew-shift-change`).
  - `docs/ACCOUNT_DELETION.md` says push devices, followers and agenda items "do not exist yet"; they exist and are in the registry.
  - `docs/EMAIL_BOUNCES.md` says the super-admin Email page needs a fresh step-up for every action; the code uses the standard `requireSuperAdminMfa` (10-minute proof) and the `action` bucket.
  - The `schema.prisma` comment on `EventPermission.REVIEW_PROPOSALS` still calls it reserved; `RESERVED_EVENT_GRANTS` is empty and the grant is assignable since the review step.
  - `docs/API.md` and `docs/MCP.md` say an hourly retention pass deletes idempotency keys, MCP usage rows and OAuth data; `purgeExpiredOperationalData` runs in every email pass, once a minute (only the orphan-upload sweep is hourly).
  - `docs/MCP.md`'s example 401 message differs from `lib/mcp/handler.ts` ("A valid API credential or access token is required.").
  - `docs/INTEGRATIONS.md` says the integrations page is behind the Settings layout's admin guard; it has its own layout calling `guardOrgPermission('integrations.manage')`.
- **The mobile API page states the code's contract version (1.10.0)** and lists 1.7.0 to 1.10.0, contributed by three areas.
- **Template placeholders in inline code use `<code v-pre>`.** VitePress renders `{{…}}` inside backticks as an empty `<code>`; the broadcasts, ticket and certificate pages showed empty placeholders. The README and `AGENTS.md` advice ("wrap it in inline code") was wrong and now says `<code v-pre>`.
- **Roadmap board:** the shipped cards were removed (account deletion, calendar feeds, the machine API for concrete consumers, tenant retention policies, custom roles), "Scheduled reminders and unsubscribe management" became "Scheduled reminders", and two items Yuyu's `FUTURE_PHASES.md` gained were added (places per session, offline list and session check-in in the apps). "Cache judging aggregates for large hackathons" was removed as well: it shipped in #139 and its card had been left behind.
- **Component library:** re-synced from `a7f87413`, because the shared chrome changed (the sidebar's Event groups, Analytics and Settings items follow permissions through `nav`, a custom role's name replaces "Member", the kiosk check moved to `lib/kioskPath.ts` and also covers "Now and next" screens, and the footer links **Your registrations**). `lib/kioskPath.ts` was added to the sync list, and the `AppShell` shim and examples gained `nav` and `customRoleName` so owners and admins still see their menu items in the gallery. The snapshot still lacks the **Developer docs** menu item from `main` (#195), as it did before; a sync after the release merge picks both up.
- **Links to Yuyu docs new in the roadmap** (`SPEAKER_CALL.md`, `SPEAKER_PORTAL.md`, `FOLLOWERS.md`, `SESSION_CHECK_IN.md`, `SPONSOR_PORTAL.md`, `MCP.md`, `INTEGRATIONS.md` and others) point at `blob/main`, so they resolve once the release is merged, which is also when this pull request merges.

## 2026-12-25

### Registration form counts for event group forms (Yuyu PR #180)

- **Decision:** the group form is documented as a subsection of the Analytics page's **Registration form** section (`/features/analytics#event-group-forms`), with a short summary on the Event groups page and links from the reference, architecture and design pages. It is the event form's counting with a second scope (its own tables, Redis prefix `yuyu:fga:` and flush), so describing it beside the event rules avoids repeating them.
- **Model count:** the data model page now says 86 models, which is what `prisma/schema.prisma` holds on the branch. That count includes `OrganisationEmailTemplate` from Yuyu #164 (organisation email templates), which was merged after the last re-verification and is not yet documented in this wiki. For the same reason the group form migration is row 26 in the Operations migration table, although `20270115000000_organisation_email_templates` sorts before it; renumber when #164 is documented.
- **Rollback wording follows the code, not a guess:** Operations says an older release ignores the two new tables, as Yuyu's `docs/PRODUCTION_RELEASE.md` does. It does not say the older release ignores `funnel` on a group booking, because the older `groupBookingSchema` is strict.
- **No roadmap change:** no card on the board was this feature.

### Every Yuyu change updates the wiki in the same piece of work

- **Decision:** Yuyu's `AGENTS.md` and `CLAUDE.md` now ask every agent that changes Yuyu to update this wiki too: the affected pages on a `docs/<short-name>` branch, a passing `npm run build`, and a wiki pull request linked from the Yuyu pull request, merged only after the Yuyu change is merged. A Yuyu change that affects no page says so in its pull request. This repository gained its own `AGENTS.md` and `CLAUDE.md` with the rules agents need here.
- **Why:** the wiki was brought up to date in large re-verification passes, so it fell behind between them. Updating it with each change keeps it current, and merging the wiki pull request after the Yuyu one keeps the rule that the public wiki describes only merged behaviour.
- **`SOURCE_COMMIT` keeps its meaning:** a single change does not move it. It still records the last full re-verification of the whole wiki; the row in "Changes to this wiki" names the Yuyu pull request each smaller update covers.

## 2026-12-24

### Re-verify the wiki against Yuyu `0906edfe` after the analytics release

- **Decision:** The wiki moves from Yuyu `21952ef7` to `0906edfe` (server `main` later on 2026-12-24). This adds server PRs #158 to #163, #165 to #170 and #173:
  - the last-place registration dialog fix (#158)
  - page visits on speaker and session pages (#159) and on event group pages, with group booking credit (#162)
  - the changelog follow-ups (#160, #173)
  - the grouped-event "Invalid input." fix, with Zod jitless in the browser and the hidden-select id (#161)
  - email reach (#163), group analytics (#165), the registration form funnel (#166), door operations and **Live now** (#167), event analytics insights (#168) and the registration status history (#169)
  - the organisation analytics workspace (#170)

  #164 (organisation email templates) is still open and is not covered. The non-design pages, the changelog, the roadmap, `SOURCE_COMMIT`, the README and the "About these docs" note were updated on this branch. The design section and the component library were updated separately (#10), against `46fb0b65`; `0906edfe` changed only Yuyu's `CHANGELOG.md` and `README.md`.
- **One Analytics page, rewritten.** `/features/analytics` now covers all six surfaces (event tab, Feedback summary, series, event group, organisation workspace, Adoption) and the four things recorded for analytics: page visits, registration form use, the status history and broadcast delivery counts. The feature pages (registration, event groups, email, tickets, super admin) carry the parts that belong to their own code, such as the status history reasons per core, delivery counting in the outbox and door analytics, and link back.
- **The new HTTP routes are documented as web routes, not APIs.** `GET /api/events/:eventId/analytics/live` and `POST /api/form-events` are web-only, like `POST /api/visits`. They are listed on the Analytics page, in the architecture overview and in the security checklist, not under `/api`. The machine and mobile contracts did not change. The mobile page only notes that broadcasts sent from the app are counted and tagged too, while its DTO still carries `recipientCount` only.
- **The status history is described by behaviour.** The wiki documents what the trigger records, that it never blocks a write, and why its table has no foreign keys (lock order with bookings and promotions). It also gives the grant an operator with a separate runtime role needs. Like Yuyu, it treats the history as a read model, not an audit trail.
- **Analytics UI stays documented as patterns, not gallery entries** (from the design-system update, #10). The event tab cards, the group section and the organisation workspace are documented in `docs/design/patterns.md`, because there is no shared chart component and the organisation pieces depend on analytics-only code.
- **The organisation filter bar's native `<select>` is a documented exception** to "no native select" (#10). Its selects and date inputs sit in plain GET forms so the filters work without JavaScript. Yuyu's `docs/DESIGN.md` still says dropdowns never use the browser's picker, so the wiki records the exception the code makes.
- **`PageVisitsCard` keeps an `organisation` scope, but the organisation workspace no longer uses it** (#10). Organisation analytics shows visits in its own **Page visits** tab (`TrafficCards`), and the card is used on the event tab and the group page. The Analytics page says so.
- **Roadmap:** nothing on the board shipped. The card "Email reach in the mobile API" was added, the one new item in Yuyu's `docs/FUTURE_PHASES.md`.
- **Changelog sources:** at `0906edfe` the upstream `CHANGELOG.md` covers the analytics release and #158 and #161, but #163 has no entry of its own (only its migration in the upgrade notes). The wiki's digest takes that bullet from the pull request and `docs/FEATURES.md`, and says so.
- **Where Yuyu's own docs disagree or drift**, the wiki follows the code:
  - `docs/TESTING.md` and `docs/production-operations.md` contain merge leftovers: duplicate paragraphs and rows, and an older privacy bullet that still names the switch **Page visits**. The wiki uses the newer text and the switch's real title, **Count page visits and registration form use**.
  - `docs/FUTURE_PHASES.md` names `broadcastDtoSchema` in `lib/mobile/organiser.ts`, which does not exist; the broadcast schemas are in `lib/mobile/schemas.ts`.
  - `docs/FEATURES.md` mentions an organisation form-funnel rollup (`loadOrgFormFunnel`). It exists in `lib/formAnalytics/read.ts`, but no page renders it at `0906edfe`, and the wiki says so.
  - The Analytics tab's **Emails** card adds up the latest 500 broadcasts (`SUMMARY_BROADCASTS`), not literally every one.
- **Also corrected:** the data model page's model count was out of date before this release, and is now 83.

### Re-verify the wiki against Yuyu `21952ef7` and document analytics on one page

- **Decision:** The wiki moves from Yuyu `b770fe66` to `21952ef7` (server `main` on 2026-12-24), which adds server PRs #132 to #157: the analytics work (#152 deeper event Analytics tab, #153 organisation analytics, #154 and #157 the super-admin Adoption page, #155 cookieless page visit counting), registering children (#147, #150), event-group short links (#149), the AGPL-3.0-only licence and **Source code** link (#133), mobile contract 1.6.0 with the known-device token (#132), phone numbers from any country (#148), the startup check that exits on a refused configuration (#144), and smaller fixes (#136, #138, #139, #140, #151). The non-design pages, the changelog, the roadmap, `SOURCE_COMMIT`, the README and the "About these docs" note were updated on one branch; the design section and the component library were updated separately (#7) against `d9ad9729`; no component changed between the two commits.
- **One Analytics page:** event analytics, organisation analytics, page visits and the Adoption page are documented together on `/features/analytics`, because they share loaders, permissions (counts only, `canViewAnalytics` or owner/admin) and the page visit card. Other pages (super admin, registration, events, data model, background jobs, permissions, operations, references) carry short entries that link to it.
- **Why:** page visits are the first feature that collects something new about visitors, so developers need the privacy rules (no cookie, no stored address or user agent, a daily salt that never reaches PostgreSQL, the same empty `204` for every request) in one place, with the Redis keys, the flush, the migration and the rollback note beside them.
- **Analytics stay out of the component library.** The analytics cards (`AnalyticsSections`, `OrgAnalyticsSections`, `PageVisitsCard`) and the Adoption page are page-specific server components that load their own data, so they are not gallery entries. They are documented as patterns in `docs/design/patterns.md` instead.
- **Roadmap:** the card "Cross-event and organisation analytics" was replaced by "Organisation analytics in the machine and mobile APIs", the item Yuyu's `docs/FUTURE_PHASES.md` lists in its place.
- **Changelog sources:** at `21952ef7` the upstream `CHANGELOG.md` covers the analytics PRs (added by #156) but has no entries for #136, #139 and #140. The wiki's digest takes those from their pull requests, and says so.
- **Yuyu disagrees with itself once:** the #147 pull request description says children get a copy of the parent's answers, but the merged code, `docs/FEATURES.md` and `CHANGELOG.md` say children answer no custom questions. The wiki follows the code.

## 2026-12-23

### Re-verify the wiki against Yuyu `b770fe66` after the December security release

- **Decision:** The wiki moves from Yuyu `b223291` (November) to `b770fe66` (server `main` on 2026-12-23), which adds event groups with passes, walk-ins and fast scan, separate check-in for each day, instance branding and editable legal pages, a configurable email sending rate, and the December 2026 security and reliability release (server PRs #110 to #119, #127, #128, #130 and #131). The update is split by section across parallel branches. This one covers the get-started pages, the guides, the changelog, the roadmap, the home page, `SOURCE_COMMIT` and the component library snapshot. The other sections are updated on their own branches against the same commit.
- **Why:** The guides are where contributors learn the rules, and the release added rules every new change must follow: rate-limit buckets and client addresses from trusted proxy hops, the same-origin guard and body caps for route handlers (enforced by an inventory test), migration naming and order (enforced in CI), the outbox kind lists, mobile contract versions, and refusing control characters.
- **How security changes are described:** by behaviour, with the files that implement them, never as steps to exploit the old behaviour, because production can lag behind `main` and both repositories are public.
- **Roadmap:** follow-ups that are open issues on the Yuyu repository are now cards with an `issue` number, linked from the board (#120, caching judging aggregates for large hackathons). The card "One-time inbox verification for certificates" was removed because a certificate requested by typing an email address is now emailed as a signed link to the registration's own address, even though Yuyu's `docs/FUTURE_PHASES.md` still lists the item.
- **Only merged behaviour:** the wiki is public and production can lag behind `main`, so pages, the changelog, roadmap cards and pull requests describe only behaviour that is merged, and say nothing about security work that is still open. Open security or reliability work from an audit gets no roadmap card until it is merged.
- **Component library:** `library:sync` now also vendors `components/chrome/HostingCredit.tsx`, `components/chrome/InstanceBranding.tsx`, `lib/hostingCredit.ts`, `lib/instanceBranding.ts` and `lib/safeHttpUrl.ts`, which the site header and footers import since instance branding. `lib/signOut.client.ts` is replaced by a shim (`library/src/shims/signOut-client.ts`), because the real module clears offline check-in rosters, which the gallery doesn't have. With no saved branding the components render as before, which is what the gallery shows.

## 2026-11-17

### Deploy on Cloudflare as static assets from Git, and remove the GitHub Pages workflow

- **Decision:** The wiki is hosted on Cloudflare, built from Git by Cloudflare's Workers Builds (build command `npm run build`, deploy command `npx wrangler deploy`, `NODE_VERSION=22`, no `VITEPRESS_BASE`). `wrangler.toml` uses the Workers static-assets format (`[assets] directory = "./docs/.vitepress/dist"`, `not_found_handling = "404-page"`), and `npm run deploy:cloudflare` does the same by hand. `docs/public/_headers` sets security headers and immutable caching for `/assets/*` only. `.github/workflows/deploy.yml` was deleted.
- **Why:** The GitHub Pages workflow failed on every push because Pages was never enabled on the repository, and Cloudflare was the chosen host. The headers file is kept to two rules because mid-path wildcards in `_headers` were not verified.
- **Correction:** The first `wrangler.toml` used classic Pages settings (`pages_build_output_dir`). The first Cloudflare build then failed at its deploy step: `wrangler deploy` refuses a Pages-style config and reported a missing entry point. The config was changed to the assets format and checked with `wrangler deploy --dry-run` on the same Wrangler version (4.164.0), which read all 462 files. Whether the live deploy and the `_headers` file work on Cloudflare has not yet been seen.
- **Not done:** No Cloudflare deploy workflow was added, as it would need secrets. The old workflow is in git history (`git show e2985c7:.github/workflows/deploy.yml`).

### The home page version card never reads the git remote

- **Decision:** The "Documentation version" card shows the last wiki commit (hash, author, date in IST and UTC, message), the Yuyu commit verified against, and the build time. The wiki repo URL is a fixed constant (`WIKI_REPO_URL` overrides it), and the Yuyu commit is the `SOURCE_COMMIT` constant in `docs/.vitepress/config.mts`.
- **Why:** A CI checkout's remote URL can carry credentials, and this value is published on a public page. IST is shown first because that is the maintainer's time zone, with UTC beside it. The dev server reads git once at start-up, so restart it to refresh the hash.

### Upcoming features come from Yuyu's own list, with priorities as a suggestion

- **Decision:** `/roadmap` is a read-only kanban board (High, Medium, Low) built from Yuyu's `docs/FUTURE_PHASES.md`, with the cards in `docs/.vitepress/theme/roadmap.json`. The priorities are this wiki's own judgement, and the page says so.
- **Why:** Yuyu's list has no ranking, and nothing may be invented. High means security, privacy and gaps in features that already ship. Medium means planned work with a clear need. Low means nice to have, or only if organisers ask.

### Contributors are people with commits, read from GitHub

- **Decision:** `/contributors` lists people with commits across `yuyu`, `yuyu-android`, `yuyu-ios` and this wiki. `npm run contributors` refreshes `contributors.json`, using `GITHUB_TOKEN` or the `gh` login because some repositories are private.
- **Why:** Membership of the `Kunj-Company` organisation does not show contribution. GitHub shows 2 people with commits (twilighty-abhi, 787 commits, and praveen902012, 1 commit), not the 3 expected. No third person was added, because that would be invented.

### Mobile app downloads carry an alpha warning, and iOS has no build

- **Decision:** `/build/download-apps` links the public Android repository and its two releases (`v0.1.0` and the rolling pre-release), with a prominent "alpha, not stable, use at your own risk" warning that is repeated on the mobile apps page. For iOS it says plainly that the repository is private and no build has been published.
- **Why:** Only Android has downloadable builds. The iOS release workflow builds an unsigned `.ipa` only on a version tag, and none has been released. Whether the Android release APK is signed with a real key was not confirmed, so the page makes no claim about it.

### Navigation regrouped into six items

- **Decision:** The top bar is now Get started, Product, Build, Design, Deploy and Reference. Product holds the feature list, feature modules, downloads, roadmap, changelog and contributors. Build holds Understand, Integrate and Extend groups.
- **Why:** Nine top-level items, with the newest added piecemeal, were crowded. The groups follow what a reader wants to do.

### Wide tables scroll sideways

- **Decision:** `.vp-doc table` uses `display: block; overflow-x: auto` in `yuyu.css`.
- **Why:** The theme forced `display: table; overflow: hidden`, which overrode VitePress's own behaviour, so wide tables (such as the testing reference) overflowed under the page outline.

### The changelog is a digest of Yuyu's, not a copy

- **Decision:** `/changelog` condenses Yuyu's `CHANGELOG.md` per release for developers, links the upstream file as the authority, and ends with a "Changes to this wiki" table taken from git history. A missing migration (`20261024020000_judging_results_announced`) was added so the table lists all 13 in the 2026-10-27 release.
- **Why:** Copying would drift. A digest with links to wiki pages is more useful and cheaper to keep right.

### Every page was checked against the Yuyu source, then fixed

- **Decision:** All wiki pages were fact-checked and proofread against Yuyu at commit `b223291` by seven read-only agents (about 2,000 claims). Three confirmed errors and the imprecise claims were fixed: the `--s3-endpoint` requirement, the outbox worker singleton, the footer wording, the schema-drift commands and others. Items that cannot be checked from the repository (Figma counts, iOS internals, derived accent colours) were left as they are.
- **Why:** The wiki claims to match the source. The `.env.example` comment in Yuyu that calls `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY` a "build arg" is stale in Yuyu itself, not in the wiki.

## Open items

- Ask the Yuyu maintainers to remove "one-time inbox verification for certificates" from `docs/FUTURE_PHASES.md`, or say what is still missing.
- Check the live Cloudflare site after the next build, including that `_headers` is applied, including the nav dropdowns and table scrolling in a browser.
- Decide whether to remove `/features/feature-list` ("What Yuyu can do"). The request for an upcoming-features board suggested the feature list may not have been wanted, so it was kept pending an answer.
- The iOS repository is private. Offering an iOS build means making it public or publishing a release.
- If a third contributor is expected, find out who it is. They appear on the page only once they have commits.
