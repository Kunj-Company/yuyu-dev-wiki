# Branding and legal pages

A self-hosted copy of Yuyu can carry its operator's own name, logo and home page, credit its own hosting provider (or none), and publish its own privacy policy and terms of use. All of this lives on the singleton `InstanceSetting` row and is edited by the super-admin under **Super admin → Settings** and **Super admin → Settings → Legal pages**. Every one of these settings is public, non-secret text. With nothing saved, every page looks and reads exactly as Yuyu's own. For access to the settings pages, see [Super admin](/features/super-admin).

## Key files

| Path | Role |
| --- | --- |
| `lib/instanceBranding.ts` | Client-safe types, limits and validators: `parseInstanceName`, `parseHomePath`, `INSTANCE_LOGO_KEY` |
| `lib/instanceBrandingSettings.ts` | `getInstanceBranding` (cached a minute per process), `getInstanceHomePath` (read fresh), `invalidateInstanceBranding` |
| `lib/instanceLogoImage.ts`, `app/api/instance-logo/[file]/route.ts` | PNG copy of the instance logo for email clients and share images |
| `app/actions/instance-branding.ts` | `saveInstanceBranding`, `uploadInstanceLogo`, `removeInstanceLogo` |
| `app/page.tsx` | `/`: redirects to the home page path when one is saved |
| `lib/hostingCredit.ts`, `lib/hostingCreditSettings.ts` | Default provider, `parseHostingCreditUrl`, `resolveHostingCredit` |
| `lib/privacyPolicy.ts` | Built-in privacy policy, `DEFAULT_PRIVACY_CHILDREN_TEXT`, `resolvePrivacyPolicy`, input checks |
| `lib/privacySettings.ts`, `lib/termsSettings.ts` | Per-process cached `/privacy` and `/terms` content |
| `lib/legalMarkup.ts` | The Markdown subset: `parseLegalMarkup`, `checkLegalBody`, `safeLegalHref`, `LEGAL_BODY_MAX` |
| `lib/legalPages.ts` | Which text each page shows: `resolvePrivacyPage`, `resolveTermsPage` |
| `lib/termsOfUse.ts` | Built-in terms of use |
| `app/actions/instance-settings.ts` | `saveHostingCreditSettings`, `resetHostingCreditSettings`, `savePrivacySettings`, `resetPrivacySettings` |
| `app/actions/legal-pages.ts` | `saveLegalPage`, `resetLegalPage` |
| `app/super-admin/settings/page.tsx`, `app/super-admin/settings/legal/page.tsx` | The settings forms |
| `app/privacy/page.tsx`, `app/terms/page.tsx`, `app/about/page.tsx` | The public pages |

## How it works

Every save, reset and remove action calls `requireSuperAdminMfa` and checks the `action` rate-limit bucket (the logo upload uses the `upload` bucket instead). Each one writes `InstanceSetting` with an upsert, records an audit event with booleans or counts only (never the text), and clears this process's cached copy. Other replicas pick up the change within a minute.

### Branding and home page

**Super admin → Settings → Branding and home page** sets three nullable columns:

| Field | Column | Rules |
| --- | --- | --- |
| Instance name | `instanceName` | Plain text on one line, up to 60 characters. No control characters or bidirectional overrides (`parseInstanceName`) |
| Logo | `instanceLogoKey` | An upload, never a URL field. Up to 2 MB, then the usual image checks and re-encoding to a lossless WebP within 800 × 240, stored privately at `instance/instance-logos/<uuid>.webp` (see [Storage and media](/features/storage-and-media)) |
| Home page path | `instanceHomePath` | A path on this site, up to 512 characters (`parseHomePath`) |

The name is used in page titles, the site header (when there is no logo), email headers, footers and sign-offs, and share images. The logo appears in the site and app header, in emails as PNG (from `/api/instance-logo/<id>.png`, and only with an absolute `NEXT_PUBLIC_BASE_URL`) and in share images. With a custom name or logo, a small "Powered by Yuyu" credit stays. The default email footer reads "This email was sent by Yuyu Events. Yuyu is free software under the GNU AGPL v3.0 only."; a branded instance keeps its own name with "Powered by Yuyu." (`lib/email/brand.ts`).

With a home page path saved, `/` redirects (307) to it instead of showing the marketing page. `parseHomePath` accepts only a path that starts with a single `/` and has no scheme, host, backslash, whitespace, control character or dot segment, and still none after percent-decoding, so a value such as `/%2F/example.com` cannot become a protocol-relative URL in a browser. `/` itself (which would redirect to itself), `/api` and `/_next` are refused. The path is checked on save and again when read, and `getInstanceHomePath` reads it fresh rather than from the cache.

Audited as `INSTANCE_BRANDING_UPDATED` (whether a name and a home path are set), `INSTANCE_LOGO_UPLOADED` and `INSTANCE_LOGO_REMOVED`.

### Hosting credit

The "Hosted on" card on the About page and the credit in the site and event footers come from **Super admin → Settings → Hosting credit** (`hostingCreditEnabled`, `hostingCreditName`, `hostingCreditUrl`, `hostingCreditDescription`, `hostingCreditShowLogo`). The operator can hide the credit, or credit another provider by name (up to 60 characters) with an optional link and a one-line description (up to 300 characters). **Reset to default** restores the built-in IdliStack credit. `resolveHostingCredit` turns the saved columns into what is rendered:

- Nothing saved gives exactly the default credit, with its built-in logo and link.
- The link must be an absolute `https://` address with a host and no credentials (`parseHostingCreditUrl`). Without a saved link, a custom provider's name is plain text: it never inherits the default link.
- **Only the default provider shows a logo**, from Yuyu's own `/public/brand` files. There is no image URL field, so the credit never loads images from other sites.
- Unsafe saved values (control characters, a bad link) are dropped rather than rendered.

Audited as `HOSTING_CREDIT_UPDATED` and `HOSTING_CREDIT_RESET`.

The footers carry two fixed items beside it. The site footer reads "Built by Abhiram" before the hosting credit, and the compact event footer's left side (`EventFooterBrand`) reads "Free event, powered by Yuyu · Built by Abhiram", with the author's name and link from `AUTHOR_NAME` and `AUTHOR_URL` in `lib/openSource.ts`; the embed credit still says only "powered by Yuyu". Both footers and the dashboard account menu also link **Source code** (the event footer as Privacy · Terms · Source code · Hosted on), whose target is the `SOURCE_CODE_URL` variable, not a setting (see [Configuration](/reference/configuration)). The site footer and the account menu then link **Developer docs** to this wiki (https://yuyu-wiki.hi-480.workers.dev/, `DEVELOPER_DOCS_URL`). That address is fixed and the same on every instance, so it has neither a variable nor a setting.

### Privacy page settings

**Super admin → Settings → Privacy page** adds operator details to the built-in privacy policy at `/privacy`:

| Field | Column | Rules |
| --- | --- | --- |
| Operator name | `privacyOperatorName` | Plain text on one line, up to 120 characters |
| Privacy contact email | `privacyContactEmail` | An email address, up to 254 characters |
| Children's section | `privacyChildrenEnabled`, `privacyChildrenText` | Off by default. Plain text up to 6,000 characters. Blank uses the built-in text |

The children's section replaces the built-in "Yuyu is not designed for children" with what event groups collect about minors (the minor flag, guardian name and phone, guardian consent with time and wording version, and question answers), why, who sees it and when it is deleted. The built-in wording is `DEFAULT_PRIVACY_CHILDREN_TEXT` in `lib/privacyPolicy.ts`, and **a person must review it** before an instance relies on it. `privacyUpdatedAt` becomes the page's date while any of these settings changes the wording. The text is plain text only, never HTML. Audited as `PRIVACY_SETTINGS_UPDATED` (which parts are set) and `PRIVACY_SETTINGS_RESET`.

### Editable legal pages

**Super admin → Settings → Legal pages** (`/super-admin/settings/legal`) replaces the whole text of the privacy policy (`privacyPolicyBody`) and the terms of use (`termsBody`). Each editor starts from the current built-in text (for the privacy policy, with its saved operator name, contact email and children's section applied) written in a small Markdown subset (`lib/legalMarkup.ts`):

- `## ` sections and `### ` subheadings, paragraphs, `- ` and `1. ` lists, and `**bold**`
- links to `http(s)` addresses, same-site paths, `#fragments` or `mailto:` (`safeLegalHref`)

Raw HTML is never rendered. `checkLegalBody` refuses unsafe links such as `javascript:` on save and caps the text at 60,000 characters (`LEGAL_BODY_MAX`). **Preview** uses the public page's renderer.

`resolvePrivacyPage` and `resolveTermsPage` decide what each page shows. A saved text replaces the built-in text and its "starting point" notice. For the privacy policy, a saved text wins over the privacy page settings above, which then apply only to the built-in text. Saving sets "Last updated" to the save date, unless **Minor correction** is ticked and a custom text was already saved (`keepDate`). **Reset to built-in text** restores the built-in text and its date. Audited as `LEGAL_PAGE_UPDATED` (page, length, section count and whether the date changed, never the text) and `LEGAL_PAGE_RESET`.

## Invariants

- **Nothing saved means Yuyu's own pages, unchanged.** Every resolver must return the built-in values for a missing row or null columns.
- **These settings are public text, never HTML.** Names and descriptions are plain text on one line. Legal texts go through `lib/legalMarkup.ts`, and links through `safeLegalHref` or `parseHostingCreditUrl`.
- **No external images.** The instance logo is an upload stored under the instance key, and only the default hosting provider has a logo. Do not add an image URL field.
- **The home path stays on this site.** Validate with `parseHomePath` on save and on read.
- **Audit metadata never contains the text** of a name, policy or link.
- **Built-in legal text that a person has not reviewed must say so.** The default children's section is a starting point, not legal advice.

## Making changes

- **Change the built-in privacy policy or terms.** Edit `lib/privacyPolicy.ts` or `lib/termsOfUse.ts` and move the built-in date. Saved custom texts are unaffected. The built-in terms name the AGPL-3.0-only licence and the **Source code** link (dated 23 December 2026), and `tests/unit/legal-pages.test.ts` pins their hash, so a wording change updates the pin deliberately. The built-in privacy policy has a **Page visit counts** section, which also covers registration form counting on event and event group pages, and a note on the tab-only `sessionStorage` used to credit registrations to a visit's source and to count each form step once (dated 25 December 2026, `BASE_PRIVACY_UPDATED`); `tests/unit/privacy-policy.test.ts` pins its wording the same way. See [Analytics](/features/analytics#page-visits).
- **Allow a new Markdown construct in legal pages.** Extend the parser and `checkLegalBody` in `lib/legalMarkup.ts`, the public renderer, and `tests/unit/legal-markup.test.ts`. Keep raw HTML out.
- **Use the instance name somewhere new.** Read it from `getInstanceBranding()` on the server (it never throws), or receive `InstanceBranding` as a prop in a client component.

## Testing

| File | Covers |
| --- | --- |
| `tests/unit/instance-branding.test.ts`, `tests/integration/instance-branding.db.test.ts`, `tests/e2e/instance-branding.spec.ts` | Name and home path validation, logo, redirect, rendering |
| `tests/unit/hosting-credit.test.ts`, `hosting-credit-settings.test.ts`, `hosting-credit-render.test.ts`, `tests/integration/hosting-credit.db.test.ts` | Credit resolution, settings actions, rendering |
| `tests/unit/privacy-policy.test.ts`, `tests/integration/privacy-settings.db.test.ts`, `tests/e2e/privacy-settings.spec.ts` | Privacy page settings |
| `tests/unit/legal-markup.test.ts`, `legal-pages.test.ts`, `tests/integration/legal-pages.db.test.ts`, `tests/e2e/legal-pages.spec.ts` | Markdown subset, page resolution, save and reset |

```bash
npx vitest run tests/unit/instance-branding.test.ts tests/unit/hosting-credit.test.ts tests/unit/legal-markup.test.ts tests/unit/privacy-policy.test.ts
TEST_DATABASE_URL="postgresql://yuyu:yuyu_dev@localhost:5432/yuyu_test" npm run test:integration -- tests/integration/legal-pages.db.test.ts tests/integration/privacy-settings.db.test.ts
```

## Further reading

- [docs/FEATURES.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/FEATURES.md) (Administration and operations)
- [docs/EVENT_GROUPS.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/EVENT_GROUPS.md) for what event groups collect about minors
- [Super admin](/features/super-admin)
- [Storage and media](/features/storage-and-media)
