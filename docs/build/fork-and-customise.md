# Fork and customise

Forking is the right choice when you want Yuyu under your own name, with changes the maintainers will not take, or with a different set of defaults. This page covers the licence position first, then what to rebrand and where it lives, how configuration works, how to keep a fork in sync, and which parts of the code you must not weaken.

## Check the licence first

::: warning Yuyu is AGPL-3.0-only
Yuyu is licensed under the GNU Affero General Public License, version 3 only (SPDX `AGPL-3.0-only`), Copyright (C) 2026 Abhiram. The full text is `LICENSE` in the repository; `package.json`, the Docker image labels (`org.opencontainers.image.licenses`) and the Helm chart carry the identifier, and the images ship the text at `/app/LICENSE`. Section 13 of the licence matters for a fork: anyone who runs a **modified** version as a network service must offer its users the corresponding source code of that version. Set `SOURCE_CODE_URL` to the public repository or archive that holds your version (see [Source code link](#source-code-link) below). This is not legal advice.
:::

`CONTRIBUTING.md` adds a product boundary that a fork should keep or consciously give up: Yuyu is for **free** events, and "contributions that add payments, ticket sales, ads or third-party trackers won't be accepted". The privacy claims in the README and `docs/SECURITY.md` (no advertising trackers, self-hosted fonts, no third-party font CDN at runtime) are things your users will assume of a Yuyu-derived product.

## Fork and run it

```bash
gh repo fork twilighty-abhi/yuyu --clone
cd yuyu
git remote -v        # origin = your fork, upstream = twilighty-abhi/yuyu
```

Then follow [Local setup](/start/local-setup) and the [Development workflow](/start/workflow). A fork keeps the same branch rules: feature branches from `main`, pull requests, merge commits. Deploying is covered in [Deployment](/reference/deployment) and `docs/DEPLOYMENT_DOCKER.md`.

## What to rebrand

::: tip Many instances need no fork
Since December 2026 a super-admin can do the most common rebranding without changing code, under **Super admin → Settings**:

- **Branding and home page.** An instance name (up to 60 characters) used in page titles, the site header when there is no logo, email headers, footers and sign-offs, and share images. A logo that goes through the usual upload checks and is shown in the site and app header, in emails (as PNG, with an absolute `NEXT_PUBLIC_BASE_URL`) and on share images. A home page path that `/` redirects to instead of the marketing page. A small "Powered by Yuyu" credit stays (`lib/instanceBranding.ts`, migration `20261228000000_instance_branding`).
- **Hosting credit.** Hide the "Hosted on" card and the footer credit, or credit another provider by name with an optional `https://` link (`lib/hostingCredit.ts`).
- **Privacy page** and **Legal pages.** Add an operator name and privacy contact to `/privacy`, or replace the whole text of `/privacy` and `/terms` in a small Markdown subset (`lib/legalPages.ts`, `lib/legalMarkup.ts`). The built-in texts are the maintainers' starting point and say so.

What these settings do not change: the PWA manifest (`app/manifest.ts`, always "Yuyu" with the dot-sign icons), `instanceName` in the mobile API's `/auth/config` (always `"Yuyu"`), the embed credit, the "Powered by Yuyu" lines, the dot sign and the colour tokens. Change those in code, as in the table below.
:::

Yuyu's own identity is the **dot sign**: a 5 by 5 grid of round dots drawing a "Y" in marigold `#FFB547`, with the lowercase wordmark in Bricolage Grotesque. It appears only on Yuyu's own surfaces. Organiser logos, covers, certificates and event accent colours are never restyled with it, and that stays true after a rebrand. See [Brand and dot sign](/design/brand).

| What | Where | Notes |
| --- | --- | --- |
| Logo and dot sign | `components/brand/` (`DotMark`, `DotLockup`, `DotFace`, `DotIcon`, `DotLoader`, `patterns.ts`) | The mark pattern lives in `patterns.ts`. Replace the pattern and lockups together. The face moods are tied to meaning (Sleepy for empty states, Cheering for "You're in") |
| SVG masters and raster outputs | `public/brand/` | Edit the SVG masters, then `npm run brand:generate` rebuilds the favicon, PWA icons, apple-touch icon, default social card and `email-lockup.png`. Commit the masters and the outputs. The script is `scripts/generate-brand-assets.ts` and needs Node 22.18 or newer |
| Colour tokens | `app/styles/tokens.css` (`--yy-brand-marigold`, `--yy-brand-marigold-deep`, `--yy-brand-dot-base`, `--yy-brand-dot-off`, and the neutrals) | `app/globals.css` maps them to Tailwind in `@theme inline`. Change the values, not the component classes. Check contrast in light and dark mode |
| Default event accent | `--yy-accent` and its siblings in `app/styles/tokens.css` | Organisers override it per event with `lib/theme/accent.ts` (`getAccentTokens`). The default is only the fallback |
| Fonts | `app/layout.tsx` imports `@fontsource-variable/bricolage-grotesque`, `@fontsource-variable/figtree` and `@fontsource/jetbrains-mono` | Keep fonts self-hosted. The report PDF embeds static instances from `public/brand/fonts/`, so replace those too (`lib/eventReportPdf.ts`) |
| Site name, titles, PWA | `app/layout.tsx` (title, `applicationName`, `siteName`, Open Graph image) and `app/manifest.ts` | `app/layout.tsx` uses the saved instance name when there is one, and "Yuyu" otherwise. `app/manifest.ts` always says "Yuyu" |
| Instance name shown to apps | `app/api/mobile/v1/auth/config/route.ts` | `instanceName` is the literal `"Yuyu"`. The instance-name setting does not reach it, so a fork must edit it for the mobile apps to show its name |
| Sender name | `DEFAULT_EMAIL_FROM` in `lib/instanceSettings.ts` (`Yuyu Events <noreply@localhost>`), or set the sender in **Super admin → Settings** or `EMAIL_FROM` | The saved value wins, then `EMAIL_FROM`, then the default |
| Email design | `lib/email/`, `public/brand/email-lockup.png` | Emails build the lockup URL from `NEXT_PUBLIC_BASE_URL` with `alt="Yuyu"` |
| Embed credit | `EmbedCredit` in `components/chrome/SiteFooter.tsx` | The text is "Free event, powered by Yuyu" |
| Footer, project links | `components/chrome/SiteFooter.tsx`, `lib/openSource.ts` (`GITHUB_REPO`, the issue, discussion, contributing and licence URLs, and `AUTHOR_NAME`/`AUTHOR_URL` for the "Built by" credit) | The site and event footers credit the author ("Built by Abhiram"). The default hosting credit names the maintainers' hosting company. Hide or replace it in **Super admin → Settings → Hosting credit**, or change the default in `lib/hostingCredit.ts`. The **Source code** link follows `SOURCE_CODE_URL`, not `GITHUB_REPO` |
| Marketing and legal pages | `app/about/`, `app/features/`, `app/privacy/`, `app/terms/`, `components/landing/`, `components/legal/`, `lib/privacyPolicy.ts`, `lib/termsOfUse.ts` | These are the maintainers' words and legal terms. Rewrite them, in code or with **Super admin → Settings → Legal pages**. Do not publish the originals under your name |
| Help content | `content/help/` (`manifest.ts`, MDX articles) | About 140 files under `app`, `components`, `lib` and `content` mention "Yuyu" in total, so search before you ship. Follow `content/help/README.md`: British English, no file names in public sections, and run `npx vitest run tests/unit/help-content.test.ts` after edits |
| Mobile app identity | The `yuyu-android` and `yuyu-ios` repositories | Package `com.twilighty.yuyu`, the default App Links host `yuyu.idliapps.com` and the iOS `bundleIdPrefix` are the maintainers'. See [Android and iOS apps](/build/mobile-apps) |

### Source code link

Every public page and the dashboard link **Source code**: the site footer, the event footer (Privacy · Terms · Source code · Hosted on) and the dashboard account menu (`components/chrome/SourceCodeLink.tsx`). The target is the optional runtime variable `SOURCE_CODE_URL`, read by the root layout on each request (`resolveSourceCodeUrl` in `lib/openSource.ts`) and passed to the client through `SourceCodeUrlProvider`. Unset, it is the official repository. It is not a `NEXT_PUBLIC_` variable, so changing it needs a restart, not a rebuild. The value must be an absolute `https://` URL without credentials, whitespace or control characters, at most 2,048 characters; a production server refuses to start with any other value (`lib/env.ts`), so a typo can't silently fall back to the upstream link. The "Powered by Yuyu" credit and the landing and About links to the repository still point upstream.

The built-in terms of use (`lib/termsOfUse.ts`) name the licence. Terms text saved under **Legal pages** is never changed by an upgrade, so an instance that saved its own copy of the older wording may want to name the AGPL-3.0 there too.

Search for hard-coded strings with `grep -rn "Yuyu" app components lib content`, and expect some unit tests (for example email construction) to assert the current wording. Update those tests with the copy.

## Configuration

Configuration has three layers, in this order of precedence for the settings that have more than one:

1. **Environment variables.** Names and formats are in `.env.example` and `lib/env.ts`. Production needs TLS-backed PostgreSQL, `rediss://` Redis, private S3 storage, stable encryption keys and matching HTTPS `AUTH_URL` and `NEXT_PUBLIC_BASE_URL`. `npm run production:check` validates them. See [Configuration](/reference/configuration).
2. **Instance settings in the database.** SMTP, Google sign-in, backup posture, the operational alerts webhook, the outbox send rate, branding and home page, the hosting credit, the privacy page and the legal pages are edited in **Super admin → Settings**. They override the legacy environment fallbacks, and secrets are encrypted at rest and write-only. Changing the SMTP server or the Google client ID requires entering its secret again.
3. **Code defaults.** Constants such as rate-limit windows (`lib/rateLimit.ts`) and token lifetimes (`lib/mobile/tokens.ts`) are not configurable. Changing them is a code change, with the security review that implies.

Things a rebranded fork usually sets: `NEXT_PUBLIC_BASE_URL` and `AUTH_URL` (build-visible, so a change needs a rebuild), `SUPER_ADMIN_EMAIL`, `ALLOWED_EMBED_ORIGINS` for your own sites, `ALLOWED_ACTION_ORIGINS` (at build time and at runtime) for any other hostname that serves the app, `TRUSTED_PROXY_IP_HEADER` and `TRUSTED_PROXY_HOPS` for its proxy chain, and, if you ship your own mobile apps, `GOOGLE_MOBILE_CLIENT_IDS` (mobile Google sign-in stays off without it), `ANDROID_APP_SHA256_CERT_FINGERPRINTS` and `APPLE_APP_IDS`. Production refuses to start with placeholder, predictable or reused secrets, or with a remote `DATABASE_URL` that does not verify TLS (`sslmode=require&sslaccept=strict`). See [Configuration](/reference/configuration). To add a setting of your own, follow [Add configuration](/guides/add-config).

## Keep in sync with upstream

```bash
git fetch upstream
git switch -c sync/upstream-$(date +%Y%m%d) main
git merge upstream/main          # merge, as upstream itself does
npm install && npx prisma generate
npm run db:status                # new migrations pending?
npm run lint && npx next typegen && npx tsc --noEmit && npm run test:unit
```

What to expect, from the repository's own rules:

- **Keep your changes in few, well-named places.** Edit the files in the rebrand table, add new files for new features, and avoid reformatting upstream files. Merge conflicts then stay in the copy and token files.
- **Migrations are ordered by timestamp and are additive.** Upstream names them `YYYYMMDDHHMMSS_name` under `prisma/migrations/`, and some carry timestamps in the future (`20270103000900_series_schedule_delay_occurrence` was added in December 2026). `prisma migrate deploy` applies them in name order, so a migration of yours must sort after every upstream migration your database has already applied, or a fresh and an upgraded database apply them in different orders. Upstream's CI refuses a new migration that sorts before existing ones (`scripts/check-migration-order.mjs`), and you can run the same script against your own base branch. Expect interleaving when upstream adds more. Applying upstream migrations is a separate release step (`npm run db:deploy`), never application start-up. Read the rollback notes in `docs/PRODUCTION_RELEASE.md` before you apply new enum values: the previous release cannot read rows that use them.
- **Node.js 22.12 or later** is needed to build current upstream (`engines` in `package.json`).
- **Releases are not tagged.** `CHANGELOG.md` names releases by date and `package.json` stays at `0.1.0`, so sync against commits on `main`. Read the changelog's upgrade notes and `docs/PRODUCTION_RELEASE.md` first.
- **Upstream's docs move with the code.** Mobile contract changes arrive in `docs/mobile-api.openapi.yaml` and `docs/mobile-api-fixtures/`. If you run your own mobile apps, refresh their copies at the same time.
- **Re-run the drift check** after merging migrations: `npx prisma migrate diff --from-url "$DATABASE_URL" --to-schema-datamodel prisma/schema.prisma --exit-code` against a disposable, freshly migrated database.

## What not to change

These are the invariants in `AGENTS.md`, `docs/SECURITY.md` and [Security checklist](/reference/security-checklist). A rebrand needs none of them to change. If your fork weakens one, you own the consequence for every organiser on your instance.

| Invariant | Why it matters |
| --- | --- |
| `Organisation` is the tenant boundary. Every dashboard read and write resolves the organisation server-side and checks role. UI visibility is never authorisation | Cross-tenant data leaks |
| Machine API credentials resolve the tenant only from the credential, use explicit scopes, strict DTOs and digest-only storage | A caller-chosen tenant is a data breach |
| Mobile sessions are user identities: token digests only, rotating refresh tokens with reuse revocation, `sessionVersion` binding, all mutations through `lib/core/*` | Stolen or stale tokens, and drifting rules between web and apps |
| Super-admin pages each call `await requireSuperAdminMfa()`, and instance secrets stay write-only and encrypted with `MFA_ENCRYPTION_KEY` material | Enforced by `tests/unit/super-admin-page-guards.test.ts` |
| Event publication sets `Event.status` and `EventPage.isPublished` together in one transaction | Unpublished events must never be reachable |
| Capacity, waitlist and duplicate-RSVP logic stays in transactions with database constraints behind it | Over-booking races |
| Ticket, certificate, invitation, reset, MFA, scheduler and readiness values are bearer secrets and never appear in logs, audit metadata or analytics | Link-based capabilities |
| Production keeps CSP nonces, security headers, trusted proxy-IP handling, Server Action origin checks, Redis fail-closed limits and TLS checks | See [Reverse proxy and TLS](/deploy/reverse-proxy) |
| Cookie route handlers (`/api/rsvp`, `/api/check-in/station`, `/api/feedback`, `/api/client-errors`) keep the same-origin guard and bounded bodies, and a new state-changing route handler gets a recorded decision in `tests/unit/same-origin-guard.test.ts` | Cross-site requests riding a visitor's cookie, and memory-heavy bodies |
| Production keeps the secret-strength and database-TLS start-up checks (`scripts/production-secret-rules.mjs` and `scripts/database-tls-rules.mjs`, used by `lib/env.ts` and `scripts/check-production-env.mjs`) | Published placeholder secrets and unverified database connections |
| Webhook targets stay SSRF-checked at save and at delivery, with the pinned lookup. `WEBHOOKS_ALLOW_PRIVATE_TARGETS` is never set on a deployed instance | Server-side request forgery |
| Uploads go through validation, decode, resize, metadata stripping and WebP re-encoding. Storage stays private | Malicious images, location leaks |
| Email goes through the outbox. Request paths never wait on SMTP | Reliability and bulk-send limits |
| Organiser logos, covers, certificates and accents are not restyled with the brand | `docs/DESIGN.md` §2.3 |

Run the stronger checks in [Testing](/reference/testing) after any change that touches authorisation, mutations, public routes, the APIs or deployment.

## Further reading

- [Ways to build on Yuyu](/build/overview)
- [Brand and dot sign](/design/brand)
- [Configuration](/reference/configuration)
- [Deployment](/reference/deployment)
- [Contributing upstream](/build/contributing)
- [README.md](https://github.com/twilighty-abhi/yuyu/blob/main/README.md)
- [docs/DESIGN.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/DESIGN.md)
