# Badges & bulk printing

Badges (ID cards) are printed in the venue from the check-in desk. Each badge carries the attendee's scannable check-in QR, generated in the browser. Three layers build on each other:

- **Badge designer and one-at-a-time printing** after a check-in (layout maths in `lib/idCardPrint.ts`, see [Tickets & check-in](/features/tickets-and-check-in#badge-printing)).
- **Shared badge designs** (`EventBadgeDesign`): one design per event on the server, used by every desk and the PIN door station.
- **Bulk badge printing** (`BadgePrint`, `BadgePrintItem`): print runs of up to 5,000 badges from a filtered list, in batches.

Badges print on **blank paper** (Yuyu prints the whole badge) or on **pre-printed cards** (only each guest's details print onto cards that already carry the artwork). Nothing is emailed and no print file is kept on the server: a PDF is the browser's own **Save as PDF**. The only file the server keeps is an optional background image the designer uploads.

## Key files

| Path | Role |
| --- | --- |
| `lib/idCardPrint.ts` | Templates, paper presets, stocks (`ID_CARD_STOCKS`, `settingsForStock`, `layoutForPaper(…, stock)`), `isBadgeBackgroundUrl`, `normalizeIdCardPrintSettings`, `fitTextSizePt`, merge fields |
| `lib/badgeDesignSchema.ts` | `badgeDesignSettingsSchema` (the designer's own limits), `saveBadgeDesignSchema`, `BADGE_DESIGN_MAX_BYTES = 32_768` |
| `lib/core/badgeDesigns.ts` | `loadSharedBadgeDesign`, `saveBadgeDesignForUser`, `uploadBadgeBackgroundForUser` |
| `app/actions/badge-design.ts` | Thin Server Actions for **Save for all desks** and the background upload (`uploadBadgeBackground`) |
| `components/checkin/id-card/` | `IdCardDesigner` (the Card and Content steps), `BadgeCanvas` (the card drawn to scale), `printCards.ts` (the print document), `QuickPrintSheet` |
| `lib/badgePrint.ts` | Pure rules: `BADGE_PRINT_BATCH_SIZE = 200`, `MAX_BADGES_PER_RUN = 5_000`, `BADGE_PRINT_RUN_OPEN_MS` (24 hours), filters, sorts, layouts, sheet fitting |
| `lib/core/badgePrints.ts` | `findBadgeCandidates`, `listBadgePrintRuns`, `createBadgePrintRunForUser`, `loadBadgePrintBatchForUser` |
| `app/actions/badge-print.ts` | Thin Server Actions for starting a run and fetching a batch |
| `app/dashboard/[orgSlug]/event/[eventId]/check-in/badges/page.tsx` | **Print badges in bulk** |
| `app/dashboard/[orgSlug]/event/[eventId]/check-in/page.tsx`, `app/[orgSlug]/[eventSlug]/check-in/page.tsx` | The desk and the station; both load the shared design |
| `prisma/migrations/20270201120000_event_badge_designs`, `20270204120100_badge_print_runs` | The three tables |

## How it works

### Blank paper and pre-printed cards

The designer's **Card** step starts with **What are you printing on?**, stored as `stock` in the design:

| | `blank` (default) | `preprinted` |
| --- | --- | --- |
| What prints | The whole badge | Only the items switched on, normally the name, answers and QR |
| Template | Classic, Bold or Minimal | Always Minimal: no frame, rule or band prints over the artwork (`normalizeIdCardPrintSettings` forces it) |
| Background image | Printed behind everything, edge to edge (an `<img class="bg">` in the print document, so economy colour mode does not drop it) | A guide only: drawn faded behind the layout at `backgroundOpacity` (20–100%) while designing, at full strength in previews, never in the print document |
| Starting layout | The template's layout | `layoutForPaper(…, "preprinted")`: name, email and answers centred; the QR centred below them on portrait cards (ending at 85% of the height at most, clear of a footer band) or at the bottom right on landscape cards |

`settingsForStock` switches between the two: a fresh layout for the paper, and heading, badge label, footer, logo and email hidden for pre-printed cards (shown again for blank paper). The background image and paper size stay.

Other design settings added with the two stocks:

- `showHeading` and `showQr`: the heading and the check-in QR can be hidden like the other items.
- `elementAlign`: `left`, `center` or `right` per text box. Centred and right-aligned answers print as "Label: answer"; left keeps label and answer at opposite ends, as before.
- `printOffsetXMm`, `printOffsetYMm`: **Printer alignment**, ±10 mm. The print document wraps each page in `<div class="shift">` translated by the offset, so cards and crop marks move together. The designer never shows it.

The preview outlines each item's box while designing, snaps a dragged item to the card's centre line (not arrow-key nudges, which would otherwise never leave the centre) and puts a resize handle on the selected item.

### Background images

`uploadBadgeBackgroundForUser` takes a JPEG, PNG or WebP of up to 5 MB from anyone who could save the design (the same `CHECK_IN` check), counts against the `upload` rate limit, re-encodes it with `createSafeWebpDerivative(BADGE_BACKGROUND_DERIVATIVE)` (2,400 px on the long side, lossy quality 88) and stores it as `organisations/<id>/badge-backgrounds/<uuid>.webp` (a public derivative key, served by `/api/uploads`). It is audited as `BADGE_BACKGROUND_UPLOADED` (the event only) and returns the site-relative path, which goes into the design as `backgroundImageUrl`.

- `isBadgeBackgroundUrl` accepts only that path shape; normalising drops anything else (an outside URL, another folder, a query or dot segments).
- Saving refuses a background that is not this organisation's or whose `Asset` row is gone ("The background image is no longer available. Upload it again, or remove it.").
- After a save commits, a replaced or removed background goes through `releaseUploads`. `EventBadgeDesign.design` is one of the image columns in `lib/uploadCleanup.ts`, so the hourly sweep keeps any background a shared design uses, and removes an upload that was never saved after a day.
- The PIN door station cannot upload (it has no signed-in user); it prints with the shared design's background like any desk.

### Shared badge design

| `EventBadgeDesign` field | Notes |
| --- | --- |
| `eventId` | Unique: one design per event; cascades with the event |
| `design` | JSONB, the designer's settings (the design file's `settings`). CHECKs: a JSON object, at most 32,768 bytes |
| `version` | Starts at 1, incremented on every save (CHECK `>= 1`) |
| `updatedByUserId` | `ON DELETE SET NULL` |

- **Save for all desks** in the designer calls `saveBadgeDesignForUser`: the `badgeDesign` rate limit (30 a minute per user), the event resolved inside the organisation, then `CHECK_IN` on the event (`canAccessEvent`, so organisation `events.manage` or `guests.manage` also pass). Someone who can open the dashboard but lacks the permission is told so; anyone else gets "Event not found."
- The design is parsed against the designer's own limits and normalised before it is stored. It holds layout, organiser text and optionally the organisation's background image path, never guest data. The settings added with the two stocks are optional in `badgeDesignSettingsSchema`, so a desk still running the previous page can save during a rollout; an older release drops them when it normalises a newer design.
- **Saves are compare-and-set.** The caller sends the `expectedVersion` its changes were made on. Under `SELECT … FOR UPDATE` on the row, a different current version refuses the save and returns the current design as `conflict`; the designer then offers **Use theirs** or **Save mine instead**. Two first saves racing on an empty event meet the unique `eventId`, and the loser gets the same conflict.
- Every desk keeps a working copy in its browser. A desk picks up a newer shared design when its page refreshes (about every 30 seconds); a newer shared design replaces unsaved local changes, and **Use shared design** drops them by hand. A design kept only in a browser from before sharing is offered for saving the first time the designer opens.
- The PIN door station only reads the design.
- Cloning an event does **not** copy its badge design, because answers on a badge refer to the source event's registration form.
- Audited as `BADGE_DESIGN_SAVED` with the event id, version, template, paper size, stock and whether there is a background; never the text or the image path.

### Bulk printing

**Print badges in bulk** on the desk opens `/dashboard/:orgSlug/event/:eventId/check-in/badges` for anyone who can run the desk.

- **Who to print** filters by registration status (confirmed by default, waitlisted, pending approval, or all three), crew, checked in or not (any day on per-day events), team, in or not in one of the event's check-in lists, and **Not printed yet** (in no run yet) or printed before. **Sort** by last name, first name, team or registration order; names compare without case or accents, ties by registration order. Filters and sort live in the page address.
- **Paper and design** uses the desk's badge design (the shared one, or this device's changes, which the page names), as **One badge per page** (badge stock and label printers) or on **A4** or **Letter** sheets: as many whole badges as fit inside a 10 mm margin, turned to landscape when that holds more, with crop marks. A badge too big for a sheet greys that option out.
- The page lists names, teams, states and when each badge was last printed, never a QR value. A guest who gave no name is listed by email, as at the desk.

**Starting a run** (`createBadgePrintRunForUser`, `badgePrintRun` limit, 10 a minute): the matching people, or an earlier run's people for **Print again**, in print order, at most 5,000. One transaction writes a `BadgePrint` row (`printedByUserId`, `badgeCount` 1–5,000, `layout` `single`/`a4`/`letter`, `sort`) and one `BadgePrintItem` per badge (`position` 0–4,999, unique per run and per RSVP in the run, cascading with the run and the RSVP). It is audited as `BADGES_PRINTED` with counts, layout, sort and filter names only. A registration deleted while the run was being written answers "Some registrations changed… Try again." **Print again** leaves out registrations rejected since.

**Fetching a batch** (`loadBadgePrintBatchForUser`, `badgePrintBatch` limit, 120 a minute): the browser prints the run in batches of 200, each in its own print window, and fetches each batch's badges, QR values included, only when it prints. A batch is returned only:

- to the person who started the run (someone else's run is "not found");
- while they still have check-in access on the event;
- for 24 hours after the run started (**Show batches** brings the buttons back within that time).

The QR value is `badgeQrValue`: the registration's check-in code (`RSVP.scanCode`), or for an event-group pass registration the pass scan code. It is never the ticket token, so a badge only lets check-in staff check its wearer in ([Tickets & check-in](/features/tickets-and-check-in#ticket-token-and-check-in-code)). Badges printed before check-in codes existed hold the ticket token and still scan; reprinting prints check-in codes. Badges printed one at a time at the desk are not recorded as runs.

### Permissions

| Action | Who |
| --- | --- |
| Design, upload a background, save the shared design, print one at a time, bulk print | `CHECK_IN` on the event, or organisation `events.manage` / `guests.manage` |
| Read the shared design | Every desk and the unlocked PIN station |

## Invariants

- **A badge QR is the guest's ticket**, a bearer value. It never appears on the list page, in a URL, an audit row or a stored file, and only the run's creator can fetch it, for 24 hours.
- **The shared design never holds guest data**, and stays within 32 KB (checked before the database CHECK would refuse it).
- **A background is always this organisation's own re-encoded upload.** Keep the path check in normalising and the ownership check on save.
- **A pre-printed card's background never prints.** Only blank stock puts it in the print document.
- **Desks never overwrite each other silently.** Keep the version check.
- **Nothing automatic.** No email, no stored PDF.

## Testing

| Test | Covers |
| --- | --- |
| `tests/unit/badge-design.test.ts`, `tests/unit/badge-print.test.ts`, `tests/unit/id-card-print.test.ts` | Design schema and normalising (stocks, backgrounds, offsets, alignment), filters, sorting, sheet fitting, the print document |
| `tests/integration/badge-designs.db.test.ts` | Saving, version conflicts, permissions, foreign ids, background uploads and ownership, deleting replaced backgrounds |
| `tests/integration/badge-prints.db.test.ts` | Runs, batches, creator-only and 24-hour rules, reprints |
| `tests/e2e/badge-designs.spec.ts`, `tests/e2e/bulk-badge-print.spec.ts` | Designer (including pre-printed cards with a card photo; the upload steps run only where files are stored in the database) and bulk printing end to end |

## Further reading

- [FEATURES.md, "Badge printing"](https://github.com/twilighty-abhi/yuyu/blob/main/docs/FEATURES.md)
- [Tickets & check-in](/features/tickets-and-check-in), [Event groups](/features/event-groups) (pass scan codes)
