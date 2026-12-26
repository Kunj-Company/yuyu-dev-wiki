---
aside: false
---

# Upcoming features

This board shows work that is **not built yet**. Most cards come from Yuyu's own list of future work, [`docs/FUTURE_PHASES.md`](https://github.com/twilighty-abhi/yuyu/blob/main/docs/FUTURE_PHASES.md), which holds only things that are not currently implemented. Cards marked with an issue number are follow-ups tracked as open [issues in the Yuyu repository](https://github.com/twilighty-abhi/yuyu/issues). For what already works, see [What Yuyu can do](/features/feature-list). For what shipped in each release, see the [Changelog](/changelog).

::: warning The priorities are a suggestion
Yuyu's list does not rank its items, and nothing here is a promise or a date. The High, Medium and Low columns are this wiki's own judgement: High means security, privacy and gaps in features that already ship, Medium means planned work with a clear need, and Low means nice to have or only if organisers ask. Change a card's column by editing `docs/.vitepress/theme/roadmap.json`.
:::

<RoadmapBoard />

## How items leave this board

Yuyu moves an item out of its future-work list only once the code, migrations, tests, configuration and operational requirements are all done. When that happens, the item moves to the [feature pages](/features/feature-list) and appears in the [Changelog](/changelog), and its card here should be removed. A card for an issue is removed when the issue is closed.

For the 2027 roadmap release (Yuyu `feat/roadmap-2027` at `a7f87413`), the shipped cards were removed: self-service account deletion, calendar feeds, the machine API for concrete consumers, tenant retention policies and custom roles. "Scheduled reminders and unsubscribe management" became "Scheduled reminders", because unsubscribe and email preferences shipped and reminders did not. "Cache judging aggregates for large hackathons" was removed too: it shipped earlier (#139) and its card had been left behind. Two items that `docs/FUTURE_PHASES.md` gained with session check-in were added: places per session and offline list and session check-in in the apps. Earlier, at `0906edfe` (2026-12-24), when the card "Email reach in the mobile API" was added, the one new item in `docs/FUTURE_PHASES.md`; nothing on the board shipped in the analytics release. At `21952ef7` the card "Cross-event and organisation analytics" was replaced by "Organisation analytics in the machine and mobile APIs", the item that `docs/FUTURE_PHASES.md` now lists in its place. At `b770fe66` (2026-12-23) the card "One-time inbox verification for certificates" was removed: a certificate requested by typing an email address is now sent as a signed link to the registration's own address, although `docs/FUTURE_PHASES.md` still lists the item.
