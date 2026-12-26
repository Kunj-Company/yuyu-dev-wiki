# Yuyu developer wiki: agent guide

This repository is the public developer wiki for Yuyu
([twilighty-abhi/yuyu](https://github.com/twilighty-abhi/yuyu)), built with
VitePress and deployed by Cloudflare from `main`. Read the README in full
before you change anything: it covers the layout, writing rules, the component
library, search and hosting. This file holds the rules agents most often need.

## Where changes come from

Most changes here go with a change in the Yuyu repository, normally checked out
beside this one at `../yuyu`. Yuyu's `AGENTS.md` ("Developer wiki") asks every
agent that changes Yuyu to update this wiki in the same piece of work. When you
do:

- Check every statement against the Yuyu code on the branch being merged. Where
  Yuyu's own `docs/` disagree with its code, follow the code and record the
  disagreement in `DECISIONS.md`.
- Update every page the change affects: the feature page, and the architecture,
  API, deploy, reference, design and guide pages that mention the same files,
  routes, settings or rules (`grep -rn "<name>" docs`). Update the release
  digest in `docs/changelog.md` (the "Unreleased" section) when Yuyu's
  `CHANGELOG.md` gained an entry, `docs/features/feature-list.md` for a new
  feature, and the roadmap board (`docs/.vitepress/theme/roadmap.json`) when a
  card's feature ships.
- Run `npm run library:sync` when Yuyu's shared components, tokens or styles
  changed, and add or update the library catalog and examples for a new
  reusable component.
- Add a row to "Changes to this wiki" at the end of `docs/changelog.md` that
  names the Yuyu pull request, and record non-obvious choices in
  `DECISIONS.md` (newest first, what was decided and why).
- Do not move `SOURCE_COMMIT` (in `docs/.vitepress/config.mts`) or the
  commit in the "About these docs" note of `docs/start/codebase-tour.md` for a
  single change. Those record a full re-verification of the whole wiki against
  one Yuyu commit, which the README describes.

## Public content rules

The wiki is public, and production can lag behind Yuyu's `main`.

- Describe only behaviour that is merged into Yuyu's `main`.
- Describe security fixes by their behaviour and the files that implement them,
  never as steps to exploit the old behaviour.
- Say nothing about open security work, unpublished advisories or unfixed audit
  findings, and give them no roadmap card until they are merged.
- Never copy values from any `.env` file, real hostnames, credentials or
  personal data.

## Writing

- New pages go in `docs/<section>/<slug>.md` and must be added to the sidebar
  lists at the top of `docs/.vitepress/config.mts`.
- Link between pages with absolute paths and no extension, for example
  `[Mutation cores](/architecture/mutation-cores)`.
- Mermaid is strict: in sequence diagrams avoid `;` and `#` in message text, and
  in flowcharts quote labels with brackets or punctuation.
- VitePress reads `{{ ... }}` as Vue syntax, even inside inline code: write
  `<code v-pre>{{ ... }}</code>` for inline code that contains `{{`, or use a
  code fence.
- Plain, direct British English, matching the existing pages.

## Checks, branches and pull requests

- Run `npm ci` once, then `npm run build` before every pull request. It must
  pass: it fails on dead internal links, and it also builds the component
  library. Run `npm run typecheck:library` when you change library examples.
- Work on a `docs/<short-name>` branch from the latest `main`, in its own
  worktree when other sessions may be working
  (`git worktree add ../yuyu-dev-wiki-<short-name> -b docs/<short-name> origin/main`).
  Never commit straight to `main`.
- Commit with explicit paths. Open a pull request into `main` that links the
  Yuyu pull request it documents, and link back to it from the Yuyu pull
  request.
- Merge with a merge commit (`gh pr merge --merge`, never squash or rebase),
  and only once the Yuyu pull request it documents is merged. Delete branches
  only when asked.
