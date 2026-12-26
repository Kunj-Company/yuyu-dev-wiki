# Organisation email templates

Organisations can redesign the emails Yuyu sends for them: one **layout** (the frame around every email) and the content and subject of each organisation email kind. Anything an organisation does not design keeps Yuyu's built-in email. Templates use a deliberately small language (values and conditions only); every save, preview, test and send sanitises the HTML and checks where each value lands, so a template can never place a recipient's private link where it could leak. If a template no longer passes, or anything fails, the built-in email is sent instead. For AI agents that draft templates there is a self-contained reference, `docs/agents/email-templates.md` (roadmap item 8.1), whose tables are generated from the code and whose examples a unit test runs through the real check.

## Key files

| Path | Role |
| --- | --- |
| `lib/emailTemplates/catalog.ts` | The kinds, their values with types and sample values, the required value of each kind, `optOut` kinds, the layout's values, limits |
| `lib/emailTemplates/engine.ts` | The template language: parse, render, condition depth and error limits |
| `lib/emailTemplates/sanitize.ts` | `checkEmailTemplate` (sanitise and check one template), `verifyRenderedEmail` (last check of a finished email) |
| `lib/emailTemplates/allowlist.ts` | The email-safe tags, attributes and `<meta>` names the sanitiser keeps |
| `lib/emailTemplates/blocks.ts` | Ready-made `html` blocks (children's tickets, passes, wallet buttons, shift lists) with every value escaped |
| `lib/emailTemplates/render.ts` | `composeTemplatedEmail`: content, subject, layout, plain-text part |
| `lib/emailTemplates/presets.ts` | Six layout presets and the Standard, Friendly and Short content presets of each kind |
| `lib/emailTemplates/store.ts` | `organisationEmail()`: what a sender calls at delivery; never throws |
| `lib/emailTemplates/management.ts`, `app/actions/email-templates.ts` | Save, reset, preview, test send, discard a draft |
| `components/email-templates/EmailTemplateEditor.tsx` | The editor |
| `lib/emailTemplates/agentGuide.ts`, `scripts/generate-agent-email-guide.mjs`, `scripts/check-email-template.mjs` | The agent reference's generated tables and the command-line check |
| `docs/agents/email-templates.md`, `tests/unit/agent-email-template-guide.test.ts` | The agent reference and the test that keeps it true |

## How it works

### What can be designed

The catalogue lists each kind with the outbox kind that sends it and the value it cannot work without: for example `registration-confirmed` needs `ticketUrl`, `attendance-check` needs `yesUrl` and `noUrl`, `group-booking` needs `manageUrl`, and `crew-shift-schedule` needs the `shifts` block. Kinds cover registrations (confirmed, waitlisted, pending, declined, crew, speaker and sponsor staff tickets, sign in to register), invitations and attendance checks, teams, event-group bookings, hackathon and certificate emails, followers, the call for speakers, the sponsor and speaker portals, and volunteer shifts.

Not designable: account mail (password reset, verification, two-step lockout notices) and co-organiser invitations, which belong to the instance; organiser broadcasts, which have their own per-send designs (see [Email and broadcasts](/features/email-and-broadcasts)); and mail queued without an organisation.

### Storage

`OrganisationEmailTemplate` (migration `20270115000000_organisation_email_templates`) holds one row per organisation and kind (`@@unique([organisationId, kind])`, cascading with the organisation). `kind` is a string checked against the catalogue, so a release can add kinds without an enum value the previous release cannot read. `html` is stored sanitised, `subject` is null for the layout, and `accentColor` (`#rrggbb`) is used only on the layout row. CHECKs bound the kind shape, the HTML length (100,000 characters, under Gmail's clipping) and the colour. No row means Yuyu's email.

### The template language

| Syntax | Meaning |
| --- | --- |
| <code v-pre>{{name}}</code> | Insert a value. Three braces behave the same: the value's **type** decides how it is written |
| <code v-pre>{{#if name}}…{{else}}…{{/if}}</code> | Keep the inside when the value is on (a true flag, or non-empty) |
| <code v-pre>{{#unless name}}…{{/unless}}</code> | The opposite |

Anything else starting with <code v-pre>{{</code> is an error, and so is a value the kind does not offer. Lists arrive as ready-made `html` blocks, not loops.

| Type | Allowed only in |
| --- | --- |
| `text` | Text between tags, readable attributes (`alt`, `title`), the subject |
| `url` | A **whole** `href`, visible text, the subject |
| `secretUrl` | A **whole** `href` or visible text. Never the subject, `<title>`, any other attribute, or part of an address |
| `imageUrl` | A whole `src` |
| `html` | Between tags |
| `flag` | Conditions only; never printed |
| `color` | `style`, `bgcolor` and `color` attributes, a `<style>` block |

### Sanitising and checking

`checkEmailTemplate` runs on every save, preview and test, and again before every send:

1. Template tags are swapped for inert tokens so the sanitiser keeps them.
2. CSS is cleaned by linear scanners: declarations that could run code, bind behaviour or load from anything but absolute `https`/`http` are dropped. In `<style>` blocks only plain rules, `@media` and `@supports` stay; `@import`, `@font-face` and rules that select on `href` or `src` are dropped, because an attribute selector with a background image could reveal a private link.
3. `sanitize-html` keeps the email-safe allowlist (`allowlist.ts`). Scripts, forms, frames, SVG, event handlers, external stylesheets, comments (including Outlook conditional comments), relative or protocol-relative links and `data:` images are removed, and each kind of removal is shown in the editor as "Cleaned up when saved".
4. The cleaned source is parsed, and **every value's placement is checked with both branches of every condition expanded**, against the type table above. Condition tags must sit between tags in text, never inside a tag, attribute, `<style>` or `<title>`, so leaving out a branch at send time cannot produce markup that was never checked. Conditions nest at most 20 deep; at most 25 errors are reported.
5. The kind's required value must be **shown**, and the layout must show <code v-pre>{{content}}</code>. A required value counts only where it is inserted as visible text or as a whole link destination (`href`), on a path that renders whenever the value is set: outside any condition, inside a condition on that same value (<code v-pre>{{#if ticketUrl}}…{{/if}}</code>, or the <code v-pre>{{else}}</code> of <code v-pre>{{#unless ticketUrl}}</code>), or in both branches of a condition on another value (`shownWheneverSet` in `engine.ts`). Only testing it (<code v-pre>{{#if ticketUrl}}</code> with no insert), inserting it only in the <code v-pre>{{else}}</code> of its own condition, only under a condition on another value, or only in the `<title>` is an error whose message names the value and says it must be shown, not only tested (`requiredValueMessage` in `sanitize.ts`). The same rule covers required blocks (`shifts`, `shift`) and the layout's <code v-pre>{{content}}</code>.

Errors stop a save. Warnings (missing alt text, a complete document that skips the layout, a missing <code v-pre>{{unsubscribeUrl}}</code>) and cleaned notes do not.

### Rendering and delivery

`composeTemplatedEmail` renders the content (the organisation's template or the kind's **Standard** preset, which keeps Yuyu's wording) with the recipient's values, renders the subject as one line of plain text, and places a fragment where the layout (the organisation's, or the Standard layout with the instance header and footer) has <code v-pre>{{content}}</code>; a complete document (`<html>` or `<body>`) is sent as it is. The plain-text part is made from the content. Organisation values (`organisation`, `organisationUrl`, `platformName`, `accentColor`, `accentTextColor`) always win over a kind's. As a last layer, `verifyRenderedEmail` sanitises the finished email again and looks for each private link (also lower-cased, percent-decoded and by its last path segment) anywhere but a whole `href` or visible text; if it finds one, the built-in email is sent. Delivery also confirms that each required value really appears in the rendered content and that the content appears in the rendered layout: a link that is not a valid `http(s)` address renders as nothing, so that email falls back to the built-in one. Checked templates are cached per process by a digest of their source.

At delivery the outbox passes `OutboxMessage.organisationId` to the sender, which calls `organisationEmail()`. It reads only that organisation's layout and kind rows in one indexed query and returns null, so the sender keeps its built-in HTML, when there is no template, a template no longer passes, a required value is empty, or anything fails. It never throws and never logs template content or values.

### The unsubscribe link

The opt-out kinds (`optOut: true` in the catalogue: `event-invite`, `attendance-check`, `results-published`, `follower-new-event`, `crew-shift-schedule` and `crew-shift-change`) and the layout offer <code v-pre>{{unsubscribeUrl}}</code>, a `secretUrl` holding the recipient's [preferences page](/features/email-preferences). The renderer passes it to the layout only for those kinds, so elsewhere <code v-pre>{{#if unsubscribeUrl}}</code> hides the link. Every layout preset includes it. When a design leaves it out, the check warns and the sender's `withUnsubscribeFooter` adds Yuyu's footer line; the `List-Unsubscribe` headers are added whatever the design.

### The editor

`/dashboard/:orgSlug/settings/email-templates` lists the layout and every kind. A saved template that no longer passes the check (for example one saved before the required-value rule above) is marked **Needs attention** with a note that Yuyu's own email, or for the layout Yuyu's design, is used until it is fixed; `needsAttention` in `management.ts` uses the same `prepareTemplate` decision as delivery, and opening the template shows the error. `…/email-templates/:kind` is the editor: presets, `.html` upload (300 KB) and download, a value inserter, the layout's brand colour, a live preview rendered by the server (sandboxed `srcdoc` iframe at desktop and phone widths, plus the plain-text part), errors with line links, **Send test to me** and reset. The list marks a kind **Draft to review** when an AI assistant connected through MCP has saved a draft (`OrganisationEmailTemplateDraft`); the editor's **Review draft** loads it without saving, and only a normal save by a member puts it in use. Delivery never reads drafts.

### Access, limits and audit

- The `emailTemplates.manage` permission (owners and admins, or a custom role that grants it; `canManageEmailTemplates`), resolved from the organisation slug on the server for every action.
- Rate limits: `emailTemplateManage` (30 a minute, saves and resets), `emailTemplatePreview` (120 a minute), `emailTemplateTest` (10 an hour).
- Tests render sample values, never real links, and go only to the member's own verified address as `email-template-test` (essential).
- Audited `EMAIL_TEMPLATE_CREATED`, `EMAIL_TEMPLATE_UPDATED`, `EMAIL_TEMPLATE_RESET`, `EMAIL_TEMPLATE_TEST_SENT` (and the draft actions) with the kind and size only, never template text.

### The agent reference

`docs/agents/email-templates.md` is written for an agent that has only that page: coding agents changing Yuyu, and assistants helping an organisation draft templates. It covers the language, every kind and value, what the sanitiser keeps, private links, the unsubscribe link and footer fallback, mail-client rules, the subject, worked examples (including mistakes the check catches), a pre-flight checklist and how to validate a draft. `docs/agents/README.md` lists the agent references and the rules for writing a new one.

- **Generated tables.** The parts between `<!-- BEGIN:generated:… -->` and `<!-- END:generated:… -->` markers (kinds, values, common and layout values, opt-out kinds, the allowlist and the limits) are written by `npm run docs:agents` from `lib/emailTemplates/agentGuide.ts`.
- **Kept true by a test.** `tests/unit/agent-email-template-guide.test.ts` fails when the generated tables disagree with the code, and runs every worked example through `checkEmailTemplate`, so the guide cannot teach a template that does not pass.
- **Command-line check.** `npm run email-template:check -- <kind|layout> <file.html|-> [--subject "…"] [--layout layout.html] [--preview out.html] [--json]` runs the real check on local files and prints each issue as `ERROR`, `WARNING` or `CLEANED` with its line; `--preview` renders the draft with the catalogue's sample values. It exits 0 when the draft can be saved, 1 when it has errors and 2 on a usage error. It sends nothing, and needs Node.js 22.18 or later because it loads the TypeScript sources with Node's type stripping.
- Through MCP the guide is also served as the `yuyu://guides/email-templates` resource.

## Invariants

- **A private link is only ever a whole `href` or visible text.** Checked on the template with both branches expanded, and again on the finished email.
- **Any failure sends the built-in email**, never a broken or partial one. `organisationEmail()` never throws.
- **A required value is shown, not only tested**, on every path that renders while it is set; checked on save and before every send, and confirmed in the rendered email.
- **Never log template content or recipient values**, and audit kind and size only.
- **Organisation values win over kind values**, so a kind cannot spoof the organisation's name or colour.
- **Delivery never reads drafts.**

## Making changes

- **A new organisation email** needs a catalogue kind, a Standard content preset that keeps the built-in wording, and a sender that passes `organisationId` from the outbox to `organisationEmail()`.
- **After changing `catalog.ts`, `allowlist.ts` or a limit**, run `npm run docs:agents` and commit the updated guide; the unit test fails until you do.
- **When you change a rule in `sanitize.ts`, `engine.ts` or `render.ts`**, update the guide's prose and worked examples; the test runs every example.

## Testing

| File | Covers |
| --- | --- |
| `tests/unit/email-templates.test.ts` | The language, sanitising, placement checks (including required values that are only tested or only shown on some paths), rendering and the last check of a finished email |
| `tests/unit/email-template-senders.test.ts` | Senders using an organisation's template, and falling back to the built-in email |
| `tests/unit/agent-email-template-guide.test.ts` | Generated tables match the code; every worked example passes or fails as the guide says |
| `tests/unit/email-unsubscribe-templates.test.ts` | <code v-pre>{{unsubscribeUrl}}</code> placement, warnings and the footer fallback |
| `tests/integration/email-templates.db.test.ts` | Saving, permissions, tenant isolation, audit, and a template saved under the old required-value rule falling back to the built-in email at send |
| `tests/e2e/email-templates.spec.ts` | The editor in a browser |

```bash
npx vitest run tests/unit/agent-email-template-guide.test.ts
npm run email-template:check -- layout layout.html
```

## Further reading

- [docs/EMAIL_TEMPLATES.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/EMAIL_TEMPLATES.md), [docs/agents/email-templates.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/agents/email-templates.md)
- [Email and broadcasts](/features/email-and-broadcasts), [Email preferences](/features/email-preferences), [Use with AI agents](/design/ai-agents)
