# Accessibility

Accessibility is a design principle, not a final pass: WCAG AA contrast, real form controls, keyboard access, and a layout that works at 360px wide. Most of the rules are built into the primitives in `components/ui`, so using them is the main thing a contributor has to do. This page lists the rules, where they are implemented, and the tests that pin them.

## Key files

| Path | Role |
| --- | --- |
| `app/globals.css` | Global focus ring, skip link, reduced-motion rules, selection colour |
| `app/styles/tokens.css` | `--yy-focus` and contrast-checked text tokens |
| `components/ui/button.tsx` | `IconButton` with a required `label` |
| `components/ui/field.tsx` | Label, helper and error wiring |
| `components/ui/dialog.tsx` | `role="alertdialog"` confirmations, always-present dialog description |
| `components/ui/table.tsx`, `tabs.tsx`, `page-number-pager.tsx`, `use-load-more-focus.ts` | Named regions, tab hints, `aria-current`, focus after load more |
| `components/feedback/ToastProvider.tsx` | Live-region announcements |
| `components/event-dashboard/analytics/AnalyticsSections.tsx`, `components/org-analytics/OrgAnalyticsSections.tsx`, `components/analytics/PageVisitsCard.tsx` | Charts with `sr-only` data tables, sortable table headers, comparison deltas in words |
| `components/event-dashboard/analytics/TimingSection.tsx`, `components/org-analytics/TimingCards.tsx` | Sign-up heatmaps: a real table on the event tab, a drawn grid with an `sr-only` table on organisation analytics |
| `components/event-dashboard/analytics/LiveDoorCard.tsx` | Polling counts announced through one polite live region |
| `components/org-analytics/FilterBar.tsx` | Native `<details>` disclosures, labelled GET forms, removable filter chips with spoken names |
| `lib/theme/accent.ts` | Contrast guard for organiser colours |
| `tests/unit/frontend-boundaries.test.ts`, `accent-tokens.test.ts`, `brand-dot-grid.test.ts`, `tests/e2e/org-analytics.spec.ts` | Tests that enforce the rules below |

## The checklist

| Rule | How it is met |
| --- | --- |
| Text contrast is at least 4.5:1 (3:1 for text of 24px or more) | Tokens are chosen to pass. `--yy-text-muted` is the lightest allowed body text. Organiser accents go through `getAccentTokens` |
| Status is never colour alone | `Chip` and `Callout` carry a word or an icon. Status backgrounds always pair with a strong foreground |
| Every input has a label | `Field` renders a `<label htmlFor>` and wires `aria-describedby` and `aria-invalid` |
| Real controls | Interactive elements are `<button>` and `<a href>`. Tabs use Radix (`role="tab"`, `aria-selected`), toggles use `aria-pressed`, navigation uses `aria-current` |
| Visible focus on everything | One global `:focus-visible` rule plus the input styles |
| Touch targets of at least 44px | `Button` `md` is 44px, `IconButton` `md` is 44px, tabs are 44px, pager buttons are 44px. Kiosk keys are larger (the brief says at least 64px) |
| Live regions | Check-in results, toasts and live analytics counts announce. See below |
| Works at 360px | No horizontal page scroll. Tables scroll in their own box, and page roots set `wrap-anywhere` so long user-written text breaks |
| Charts have a text equivalent | Drawn charts are `aria-hidden` and followed by an `sr-only` table with the same numbers. See below |
| Reduced motion | See below |
| Colour mode | `prefers-color-scheme` drives the default theme, with a manual toggle |

## Focus rings

`app/globals.css` applies one rule to everything:

```css
:focus-visible {
  outline: 2px solid var(--yy-focus);
  outline-offset: 2px;
}
```

- `--yy-focus` is `--yy-primary` by default (ink in light mode, near-white in dark).
- Inside `.yy-accent-scope` it becomes `--yy-accent-text`, so event pages get an accent ring that is already contrast-checked.
- Inputs use the same colour (`focus-visible:outline-[var(--yy-focus)]`) and also change their border. `PrefixInput` uses `focus-within`.
- Never add `outline-none` without an equivalent replacement. The components that remove the default (`Dropdown` items, `MenuItem`, the dialog panel) do so because a highlighted state or a focus-managed container takes over.

## Names for icon-only controls

An icon-only button has no text, so it has no name unless you give it one. Use `IconButton`, whose `label` prop is required and is rendered as `aria-label` and `title`:

```tsx
<IconButton label="Previous month" variant="secondary" size="sm" onClick={prevMonth}><ChevronLeft /></IconButton>
```

Other conventions:

- Decorative icons are `aria-hidden`. `Button` wraps `startIcon` and `endIcon` that way.
- State toggles carry state: `PasswordInput`'s toggle has `aria-label` that flips between "Show password" and "Hide password", plus `aria-pressed`. `FilterChip` sets `aria-pressed`.
- `SegmentedControl` requires `ariaLabel` for the group, and an option may set its own `ariaLabel`.
- `NavTabs` and `PageNumberPager` require a `label` for their `nav` landmark. `Table` takes `label` for a scrollable region.
- A link that opens a new tab says so in `sr-only` text: "(opens in a new tab)".
- `Avatar` includes an `sr-only` name. `DateBlock` is `aria-hidden`, so keep the date in text beside it.
- The brand mark is an image named "Yuyu" (`role="img"`) unless a visible wordmark names it. Dot faces and icons are decorative unless given a `label`.

## Forms

- Label above the field, never floating. Optional fields say "Optional", required fields use `required`.
- Errors are linked: `Field` sets `aria-invalid` on the control and `aria-describedby` to the error or helper. The error text has an icon as well as danger colour.
- A form-level error uses `Callout tone="danger" role="alert"`. The toast also announces.
- Inputs are 16px so iOS doesn't zoom.
- `Dropdown` keeps a hidden native `select` so `required` and form posts work, and passes `aria-invalid`, `aria-describedby` and `aria-required` to the visible trigger. The `id` you pass goes to the visible trigger, so a `<label htmlFor>` (from `Field`) points at the control people use. The hidden select gets its own generated id (`useId`), so browsers don't flag it as a form field without an id or name when no `name` is passed. An id never changes what a form submits.
- The organisation analytics filter bar uses native `<select>` and `type="date"` inputs inside GET forms, each with a visible `<label htmlFor>`. The date range hint is linked to both date inputs with `aria-describedby`, and the inputs carry `required`, `min` and `max`, so the browser checks the dates before the form is sent; a bad hand-edited date in the address falls back to the last 12 months with a notice.

## Live regions

| Where | Announcement |
| --- | --- |
| `ToastProvider` | `role="alert"` with `aria-live="assertive"` for errors. `role="status"` with `aria-live="polite"` for everything else |
| `LiveTicket` | A polite `role="status"` region announces the check-in |
| Check-in result panel (`EventCheckInClient`) | `role="status"`, which is polite |
| `DotLoader` | `role="status"` with a screen-reader label ("Loading" by default) |
| `Spinner` | `role="status"` only when given a `label`. Otherwise decorative |
| Publishing summary | `role="status"` on the live summary line |
| `DoorStationControls` | A polite, `sr-only` line while the station updates |
| `PhoneNumberInput` country search | A polite, `sr-only` count of the countries found as you type |
| `LiveDoorCard` (event Analytics tab, *Live now*) | A polite, `sr-only` sentence ("212 checked in so far of 340 going. 9 check-ins in the last 15 minutes."), read only when the counts change, not on every 15-second poll |
| Organisation analytics | A polite, `sr-only` summary of the result ("Showing 12 events, Last 12 months, 2 filters on.") after the filter bar |

Don't use `alert()`. Use `useToast` or an inline `Callout` with a `role`.

A region that polls must not chatter. Announce one short sentence that sums up the numbers, keep its text unchanged when nothing changed (so nothing is read), and keep status words such as "Paused while this tab is in the background" as visible text rather than announcements.

## Keyboard

- **Skip link.** `ChromeSwitch` renders `<a class="skip-link" href="#main-content">Skip to main content</a>` for all three chrome kinds, hidden until focused. `AppShell` and `OrganiserChrome` render the `<main id="main-content" tabIndex={-1}>` target it points at. A unit test pins this.
- **Radix primitives** handle dialogs (focus trap and return, Escape), menus, selects, tabs (arrow keys), switches, radios and accordions. Don't reimplement them.
- **Tabs.** Arrow keys move between tabs. The hidden scroll-hint buttons are `tabIndex={-1}` so they don't add stops. `useActiveTabIntoView` scrolls the row, never the page.
- **Tables** with a `label` are focusable regions, so keyboard users can scroll sideways.
- **Load more.** `useLoadMoreFocus` moves focus to the first new row after a "Load more", because the pressed button disables or disappears and focus would otherwise drop to the document.
- **Colour picker.** The saturation and brightness area works with arrow keys, and the hue is a Radix slider.
- **Photo editor, badge designer, calendar.** Drag interactions have keyboard equivalents (arrow keys, Shift for bigger steps). The calendar's month buttons are `IconButton`s and its day cells set `aria-pressed`.
- **Destructive dialogs** use `role="alertdialog"`. The type-to-confirm field is auto-focused.
- **Disclosures.** The organisation analytics filter bar opens its panels with native `<details>` and `<summary>`, so Enter and Space open and close them without any script. Choices inside are links with `aria-current="true"` on the current one, and `tests/e2e/org-analytics.spec.ts` opens Compare with Enter and picks "Previous period" with the keyboard.

## Charts and data tables

Analytics draws numbers as bars and columns, but the picture is never the only copy:

- **Charts are decorative.** Bars, columns and dot charts are `aria-hidden`. Dot charts sit next to the number they illustrate, and each analytics chart is followed by a `<table className="sr-only">` with a `caption`, `th scope="col"` headers and a `th scope="row"` for each period, so a screen reader reads the data as a table. A `title` on each column gives the exact numbers to pointer users.
- **Key figures are definition lists.** Stats above a chart are a `dl` with `dt` (label) and `dd` (number). They are shown number-first with `flex-col-reverse`, but read label-first.
- **Colour has a label.** Every tone in a chart sits next to a written label and count, and each chart's caption says what the bars measure ("Each bar is measured against everyone who responded").
- **Sortable columns** set `aria-sort` on the `TH` (`descending` on the sorted column, `none` on the others), with the sort control inside it. The arrow icon is `aria-hidden`.
- **Grouped rows** use a heading row whose `TH` has `scope="colgroup"`, so assistive technology can tie each cell to its group.
- **Truncated text keeps its full value** in a `title`, in table cells, sidebar rows, menus and one-line chips.
- **A heatmap is a table.** The event sign-up heatmap is a real `<table>` with a `caption`, weekdays as `th scope="row"` (short names shown, full names in `sr-only` text) and hours as `th scope="col"` (a visible label every 6 hours, the rest `sr-only`). Each cell holds its count as `sr-only` text and a `title`. The organisation heatmap is a drawn grid, so it is `aria-hidden` and followed by an `sr-only` table, where hidden small counts read "fewer than 5".
- **Two-sided charts name both sides.** The status history chart (sign-ups above a line, cancellations below) says so in its caption, repeats the colours in a labelled legend, and gives each side its own column in the `sr-only` table.
- **Changes are spoken, not coloured.** A `DeltaNote` hides its arrow and "+12%" from screen readers and reads words instead ("up 12 percent", "down 4 points", "no change"), followed by the period it compares with. Up and down use the same text colour.
- **Removable chips say what they remove.** Each active filter chip is a link named "Remove filter Tag: meetup" (its `X` icon is `aria-hidden`), so the name says the action, not just the value.
- **Hidden numbers say why.** A suppressed small count reads "fewer than 5" or "hidden", and a caption explains the rule, so a missing bar is never silent.

## Contrast

- Neutral tokens are paired to pass AA: for example `--yy-text-muted` (`#5f5e5a`) on white and `#a1a1aa` on `#111113`.
- `--yy-text-disabled` is for placeholders and disabled labels only. It is not for readable content.
- Status chips pair a soft background with a strong foreground, in both modes.
- White on `--yy-success-solid` (`#15803d`) is about 5.0:1, so text on the solid check-in panel stays readable.
- **Organiser accents** can be any colour, so `getAccentTokens` computes `--yy-on-accent` and `--yy-accent-text`, and checks the text against both the canvas and the soft tint at 4.5:1. Details are on [Design tokens](/design/tokens#accent-colours-and-contrast).
- Marigold is never used for text. It is for dots and fills only.
- QR codes always sit on a white plate, in dark mode too.

::: warning
When you add a colour pairing, check both modes. Dark mode is a full theme with its own values, not an inverted copy.
:::

## Reduced motion

`app/globals.css` contains a global rule:

```css
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    scroll-behavior: auto !important;
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
  }
}
```

On top of that:

- **Content is visible by default.** Scroll-reveal animation may only enhance, never hide content.
- The *Live now* dot pulses with `motion-safe:animate-pulse`, so it is still with reduced motion; the caption beside it says whether the numbers are live.
- `DotLoader` dots rest on the baseline. `DotFace` hover motion applies only with `(hover: hover)` and no reduced-motion preference, and faces are fully still otherwise.
- Tab scrolling, dashboard tab switching and scroll hints use instant scrolling (`behavior: "auto"`) when reduced motion is set. `AppShell`'s sidebar width transition has `motion-reduce:transition-none`.
- The colour-mode switch is instant (no circular reveal) when reduced motion is set.
- Physical-object animations have reduced versions: the live ticket stub fades instead of ripping, the 404 has no tilt, drag or stamp animation, and the About building note skips straight to the letter.
- Success moments use a single 360ms scale-in, with no confetti.
- Imperative animation sequences must be restart-safe, because React runs effects twice in development. See [Frontend](/architecture/frontend#invariants).

## Tests that enforce it

| Test | What it checks |
| --- | --- |
| `tests/unit/frontend-boundaries.test.ts` | `IconButton` renders `aria-label={label}`, and the calendar buttons are named "Previous month" and "Next month" and use `type="button"` and `aria-pressed`. The skip link target `id="main-content"` exists in `ChromeSwitch`, `AppShell` and `OrganiserChrome`. `prefers-reduced-motion` appears in `globals.css` and `NotFoundPet`. Destructive editors keep their confirmation titles. Error boundaries log only a category in production |
| `tests/unit/accent-tokens.test.ts` | Hex normalisation rejects CSS injection. For nine accents in both schemes, text colours meet 4.5:1 against canvas and soft tint, and white is never used on a light accent |
| `tests/unit/brand-dot-grid.test.ts` | The grid is decorative by default and an image when labelled. The mark is named "Yuyu" unless a wordmark does. Mark sizes follow the 48px, 32px and 16px rules. Hover motion is switchable |
| `tests/unit/chrome-switch.test.ts` | Capability pages get the site chrome, with a main landmark |
| `tests/unit/dashboard-loading-boundaries.test.ts` | `loading.tsx` only where it is safe, so access checks still produce real 404 and redirect responses |
| `tests/unit/color-space.test.ts` | The colour picker's maths, including keyboard nudges staying inside the square |
| `tests/unit/event-analytics-door.test.ts` | `shouldPollLive`: the *Live now* card polls only while the tab is visible, the browser is online and the event has not ended |
| `tests/e2e/org-analytics.spec.ts` | Organisation analytics: typed custom dates survive a reload, a tag filter becomes a chip named "Remove filter …", every view tab renders (including the heatmap's `sr-only` table, found by its caption), and Compare opens and changes from the keyboard |

At the verified commit there is no automated axe or Lighthouse accessibility scan in `package.json`. Manual checks matter: tab through the page, test with a screen reader where the change is about structure or announcements, and view the result in light and dark and at 360px.

## Invariants

- **Use `IconButton`** for icon-only buttons. A bare icon `<button>` is a bug.
- **Use `Field`** for labelled controls.
- **Keep the global focus rule.** Don't override outlines without a replacement.
- **Never convey state by colour alone.** That includes up and down in a comparison.
- **A polling region announces a summary**, politely, and only when it changes.
- **Respect reduced motion** in every new animation, and never hide content behind it.
- **One `main-content` landmark** per page, reachable from the skip link.

## Further reading

- [Design principles](/design/principles), [Components](/design/components), [Design tokens](/design/tokens), [UI patterns](/design/patterns)
- [Frontend](/architecture/frontend), [Testing](/reference/testing)
- [DESIGN.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/DESIGN.md), sections 7 and 8
