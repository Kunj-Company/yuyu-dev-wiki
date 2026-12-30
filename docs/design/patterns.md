# UI patterns

Primitives are the parts. Patterns are how they are assembled for the jobs that recur across Yuyu: a form that saves, a table that scrolls, a dialog that confirms, an empty list, a loading screen, a tabbed dashboard, an event page in the organiser's colour, text that can be any length, numbers shown as charts, numbers that update live, and filters kept in the address bar. Each section names the real files to copy from.

## Key files

| Path | Role |
| --- | --- |
| `app/actions/org.ts` | `ActionResult<T>` type returned by every Server Action core |
| `components/feedback/ToastProvider.tsx` | `ToastProvider` and `useToast` |
| `components/series/EditSeriesForm.tsx` | A complete form, with dirty guard and delete confirmation |
| `components/forms/useUnsavedChangesGuard.ts` | Warns before leaving a dirty form |
| `components/event-dashboard/EventDashboardTabs.tsx`, `SubTabs.tsx` | The event dashboard's tab system |
| `components/event-dashboard/PanelErrorBoundary.tsx` | Isolates a failing panel |
| `components/dashboard/home/DotCharts.tsx` | Small dot charts for dashboard home |
| `components/super-admin/Sparkline.tsx`, `Histogram.tsx` | Ink charts for super-admin pages |
| `components/event-dashboard/analytics/AnalyticsSections.tsx` | The event Analytics tab's cards, the shared `card` shell, `CardHeading`, `Bar` and `ShareRow` |
| `components/event-dashboard/analytics/TimingSection.tsx`, `ComparisonSection.tsx` | Sign-up heatmap as a real table, lead time, sign-up pace with an estimate, and the comparison table |
| `components/event-dashboard/analytics/DoorOpsSection.tsx`, `LiveDoorCard.tsx` | "How the door ran", and the polling "Live now" card with a polite live region |
| `components/event-dashboard/analytics/StatusHistorySection.tsx` | Sign-ups above a line and cancellations below it, then cancellation, waitlist, approval and no-show blocks |
| `components/event-dashboard/analytics/EmailReachCard.tsx`, `components/event-dashboard/emails/BroadcastReachLine.tsx` | Email reach on the Analytics tab, and one line per sent email in the Emails tab |
| `components/analytics/FormFunnelCard.tsx`, `FieldDropOffCard.tsx` | The registration form funnel and "Where people stop", scoped to an event or an event group |
| `components/analytics/PageVisitsCard.tsx` | The "Page visits" card, scoped to an event or an event group |
| `components/org-analytics/FilterBar.tsx` | Organisation analytics filter bar: `<details>` disclosures, GET forms, removable filter chips |
| `components/org-analytics/OrgAnalyticsSections.tsx` | Organisation analytics card shell, `DeltaNote`, `BarChart`, repeat attendance and the sortable events table |
| `components/org-analytics/AudienceCards.tsx`, `TimingCards.tsx`, `CompareCards.tsx`, `TrafficCard.tsx` | `BarList` with small-group masking, the CSS heatmap, top events and group tables, the Page visits tab |
| `components/event-groups/GroupAnalyticsSection.tsx` | "How the group is going" on an event group's dashboard page |
| `lib/orgAnalyticsMetrics.ts` | `SMALL_GROUP`, `guardSmall`, `suppressSplit`, `countDelta`, `rateDelta` and `deltaWords` |
| `app/super-admin/adoption/page.tsx` | A table with grouped rows |
| `app/dashboard/(home)/loading.tsx` | The loading-screen pattern |
| `components/dashboard/EventManageHeader.tsx`, `components/event/EventWebsiteShell.tsx` | Accent scope in use |

## Forms and ActionResult

Server Actions return a discriminated union, defined in `app/actions/org.ts`:

```ts
export type ActionResult<T = void> =
  | { ok: true; data?: T }
  | {
      ok: false;
      error: string;
      fieldErrors?: Record<string, string[]>;
      needsForce?: boolean;
      reauthRequired?: boolean;
      code?: ActionErrorCode;
    };
```

`error` is written to be UI-safe, so show it as is. `fieldErrors` maps field names to messages. How cores produce results is covered in [Mutation cores](/architecture/mutation-cores).

```mermaid
flowchart LR
  A["User submits"] --> B["startTransition: pending state"]
  B --> C["Server Action returns ActionResult"]
  C --> D{"ok?"}
  D -->|"yes"| E["Success toast, router.refresh or navigate"]
  D -->|"no"| F["Error toast plus inline Callout"]
```

The pattern, from `components/series/EditSeriesForm.tsx`:

```tsx
const { showToast } = useToast();
const [error, setError] = useState<string | null>(null);
const [pending, startTransition] = useTransition();

onSubmit={(e) => {
  e.preventDefault();
  setError(null);
  const fd = new FormData(e.currentTarget);
  startTransition(async () => {
    const res = await updateEventSeriesMeta({ /* fields from fd */ });
    if (!res.ok) {
      setError(res.error);
      showToast(res.error, "error");
      return;
    }
    showToast("Series saved", "success");
    setDirty(false);
    router.refresh();
  });
}}
```

Rules:

- **Label above, one `Field` per control.** Use `optional` for optional fields. `Field` links helper and error text with `aria-describedby`.
- **One primary action per form.** Put `Button type="submit" variant="primary" loading={pending}` at the end. Keep the width while loading.
- **Pending state is required.** Disable the submit while pending and use `loading` so the label swaps for a spinner.
- **Show errors twice, in different places.** A toast reports the result and an inline `Callout tone="danger" role="alert"` stays visible near the form. Per-field problems go in `Field`'s `error` prop, using `fieldErrors`.
- **Refresh after success.** `router.refresh()` re-runs the server components, or navigate with `router.push`.
- **Warn before losing work.** `useUnsavedChangesGuard(dirty && !pending)` registers `beforeunload` and intercepts in-app link clicks while a form is dirty. Set `dirty` from `onChangeCapture` on the form and clear it after a successful save.
- **Name the action.** "Save", "Create event series", "Delete series". Not "Submit".
- **Use native types** (`type="datetime-local"`, `inputMode="numeric"`). Inputs are 16px so iOS doesn't zoom.

For instant settings, use `SwitchRow` and call the action on change, rather than a form with a Save button. For multi-field settings pages, use `SettingsRow` (label column on the left, fields on the right) with Save and Discard at the bottom right.

### Toasts

`useToast().showToast(message, severity, action, durationMs)`:

- Severities: `success`, `error`, `info` (the default) and `warning`. Errors use `role="alert"` and `aria-live="assertive"`, the rest are polite.
- One toast at a time, bottom-center on mobile, bottom-left from `md`. The default duration is 5000ms.
- An optional single action, such as Undo, is passed as `{ label, onClick }`. Destructive actions that can be undone should offer it. Email broadcasts use a visible 5-second countdown with Undo instead.
- Messages are plain sentences. Never put raw error objects or secrets in a toast.

## Tables

Use `Table` with `THead`, `TBody`, `TR`, `TH` and `TD`:

- Always pass `label` so an overflowing table is a focusable, named scroll region.
- A person cell is avatar, name, then email, never the email twice.
- Timestamps are relative for under 7 days ("2 min ago", "Yesterday"), otherwise "13 Oct 2026", through `lib/format/datetime.ts`.
- Undo actions in rows are `quiet` buttons, not coloured links.
- Lists are paged on the server and never capped in the browser. Choose between "Load more" (`useLoadMoreFocus` keeps focus on the first new row) and numbered pages (`PageNumberPager`), and show "Showing 1 to 50 of N".
- Filters belong in the address bar so back and bookmarks work. The Views menu (`components/event-dashboard/views/SavedViewsMenu.tsx`) builds on that, and so does the organisation analytics filter bar ([Filters in the address bar](#filters-in-the-address-bar)).
- A table that is empty becomes an `EmptyState`, not an empty header row.
- **Sortable columns** put the control inside the `TH` and set `aria-sort` on the `TH`: the sorted column is `descending`, the others `none`. The organisation analytics table (`SortHeader` in `components/org-analytics/OrgAnalyticsSections.tsx`) uses links that set `?sort=` with `scroll={false}`, so the sort is in the address bar like a filter. The sorted header turns ink and shows a small `ArrowDown`, and the caption above the table says how to sort and what each derived column means.
- **Grouped rows** give each group its own `TBody`, opened by a heading row: a `TH` with `scope="colgroup"` spanning every column, styled `bg-subtle text-overline text-ink-muted`. Super admin → Adoption groups features this way (Registration, Organising, On the day, After the event, Organisation-wide).
- **Long values in cells.** `Table` sets `overflow-wrap: break-word`, so an unbroken name or email breaks inside its cell. A one-line cell that truncates instead carries a `title` with the full text.

## Dialogs and confirmation

- **Confirm every consequential action** with `ConfirmDialog` (or its wrapper `ConfirmationDialog`). Destructive is the default: `danger` confirm button, label naming the action ("Delete series"), and a message that says what is lost and whether it can be undone.
- **Type to confirm** the worst cases. `confirmText` keeps the confirm button disabled until the exact text is typed (organisation deletion uses the name).
- **Forms in dialogs** use `Dialog`, `DialogContent`, `DialogHeader`, `DialogBody` and `DialogFooter`. Put an inline `Callout role="alert"` for errors inside `DialogBody`, as `CreateSeriesDialog` does. Dialogs are at most 480px by default, with `size` for larger editors.
- **Review before send** for irreversible bulk actions such as email broadcasts. The dialog summarises recipients and subject, requires a checkbox before the primary button enables, and confirming starts a 5-second undo window rather than acting at once.
- **Tests guard it.** `frontend-boundaries.test.ts` asserts that the series, feedback-question and event-page-content editors keep their confirmation titles.
- Open and close animations, and focus return, come from Radix. Don't build your own overlay.

## Empty states

`EmptyState` is a bordered card with a one-line title, one sentence of explanation and, whenever possible, a next step.

- Say what to do: "Copy the invite link above to bring in your team."
- On Yuyu's own screens add a `mood`: `sleepy` for empty lists, `sad` for errors and not-found. Organiser-facing public pages leave faces out.
- Success and error messages in a card use the same component.
- An empty dashboard list should not look broken. A short inline sentence in a card (as `WaitingForYou` does with "No one is waiting for approval.") is fine for quiet panels.

## Loading

| Situation | Use |
| --- | --- |
| Route transition | `loading.tsx` rendering `PageLoader` |
| Button action in flight | `Button loading` with a label such as "Saving…" |
| Inline content placeholder | `Skeleton` |
| Panel that may fail | `PanelErrorBoundary` around it |

```tsx
import { PageLoader } from "@/components/brand/DotLoader";

export default function Loading() {
  return <PageLoader />;
}
```

From `app/dashboard/(home)/loading.tsx`.

::: warning
Only add a `loading.tsx` below a layout that has already awaited the page's access check (`lib/dashboardGuards.ts`), and scope it with a route group such as `(overview)`. There is no root, dashboard-wide or organisation-wide `loading.tsx`, and `tests/unit/dashboard-loading-boundaries.test.ts` fails if one appears somewhere unreviewed. Details are on [Architecture overview](/architecture/overview#rendering-model).
:::

## Dashboard tabs

The event dashboard is a Radix `Tabs` set built by `EventDashboardTabs`:

- `EVENT_TABS` lists the tabs: Overview, Guests, Event page, Emails, Check-in, Judging, Feedback, Analytics and Settings. `hidden` drops tabs that do not apply (Judging is hidden on ordinary events), so most events show eight. A link to a hidden tab opens Overview.
- **Panels are server-rendered** and passed in as props. The client component only switches between them.
- **Deep links** use `?tab=` and `?sub=`. Switching writes the query with `history.replaceState`, drops a stale `?sub=` and clears list filters. Legacy ids (`details`, `registration`, `invites`) map to their new tab and sub-tab.
- **Badges** (`badges` prop) render a warning pill with an `sr-only` "need attention" suffix.
- **`openTab(tab, sub)`** switches from anywhere. `OpenTabButton` wraps it for server-rendered panels.
- **`SubTabs`** adds a segmented pill row inside a tab (Guests: People and Invites), honours `?sub=`, keeps the active pill in view on phones, and reacts to `openTab` requests aimed at it.
- **Each panel is wrapped in `PanelErrorBoundary`** so one failing panel doesn't take down the page.
- Never decide permissions in the tab component. Panels receive the capability object from the server ([Permissions](/architecture/permissions#capability-object-ui-parity)).

For plain route navigation (account tabs, the organisation workspace) use `NavTabs`, which is link-based and sets `aria-current="page"`.

## Event page accent theming

An event or organisation has an accent colour. Event-facing pages wrap their content in a root that applies it.

```tsx
<div style={accentStyle(event.page?.accentColor)} className="yy-accent-scope flex flex-col gap-6">
```

From `app/[orgSlug]/[eventSlug]/schedule/page.tsx`. `EventWebsiteShell`, `EventManageHeader`, the ticket, feedback, attend and submit pages use the same two pieces.

1. `accentStyle(hex)` returns eight inline variables: the accent, soft, on-accent and accent-text values for both light and dark.
2. `.yy-accent-scope` in `globals.css` assigns `--yy-accent`, `--yy-accent-soft`, `--yy-on-accent` and `--yy-accent-text` from the pair that matches the current colour mode, and sets `--yy-focus` to the accent text so focus rings follow the accent.
3. Everything inside uses the normal classes: `bg-accent text-on-accent` for the `accent` button, `bg-accent-soft text-accent-text` for accent chips, `text-accent-text` for accent text.

What the accent drives: the event title (display type), the Register button, the date-block header, the progress fill, the active section-nav underline, accent chips and speaker initials. `.yy-cover-placeholder` draws the cover when none is uploaded: solid accent with a soft dot grid, never a broken image.

Covers are 16:7 on the event page, on the event-group page banner and on the organisation page's event rows (`PublicEventRow` in `components/events/PublicEventCard.tsx`, full width on phones and 240px wide from the `sm` breakpoint). Event cards (`PublicEventCard`) keep a fixed 150px cover band that crops to fit. The event page banner, the organisation page rows and the group banner show the whole cover with `WholeCoverImage` (`components/media/WholeCoverImage.tsx`): a cover of another shape is never cropped, and the space it leaves in the frame is filled with a blurred copy of the same image. The caller sizes and rounds the frame, for example `aspect-[16/7] w-full rounded-xl`.

Rules:

- Never put the raw accent on text. Use `text-accent-text`.
- Never use white text on the accent by hand. Use `text-on-accent`.
- Yuyu's chrome (app shell, marketing pages, auth) never takes an accent. In the dashboard, an event's accent appears only inside its own `yy-accent-scope` (its date block, header and progress bar). `DateBlock` accepts an explicit `color` (validated hex) for rows in a list.
- Validate the hex on the server. `accentStyle` already normalises through `normalizeAccentHex`, so unvalidated strings never reach CSS.
- Check the page in dark mode and with a pale accent such as yellow.

The derivation and contrast guarantees are on [Design tokens](/design/tokens#accent-colours-and-contrast).

## Stat tiles and charts

- **`StatTile`** is a label over a large number, with an optional hint and progress bar. `tone="attention"` gives the warm "needs you" variant. Pass `href` to make it a link. Every number comes from a real query. There are no invented scores. The organisation analytics Overview and Super admin → Adoption open with a row of four. On organisation analytics each tile's `hint` holds a short line and, when a comparison is on, a `DeltaNote` ([Comparisons](#comparisons)).
- **Dot charts** (`DotColumns` in `components/dashboard/home/DotCharts.tsx`) are stacked dots per value on dashboard home. They are `aria-hidden` and always sit next to the number they illustrate. Tones are `ink`, `marigold`, `success` and `amber`.
- **Super-admin charts** (`SparklineCard`, `Histogram` in `components/super-admin`) are small ink charts. `SparklineCard` builds an accessible description from its points ("title: n points from a to b, total, peak, latest").
- **Funnels and bars** use `ProgressBar` or sized rounded bars, with the number beside the bar and a plain-language hint.

Rules: put the number in text, never only in a graphic. Keep colour meaning paired with a label. No colour moments in super-admin pages.

## Analytics cards

Analytics appear in three places: the event Analytics tab, "How the group is going" on an event group's dashboard page, and organisation analytics (`/dashboard/:org/analytics`, owners and admins). They share one card shell: `rounded-xl border border-line bg-canvas p-5 sm:p-6` with a `gap-4` column, a `text-h4` heading linked by `aria-labelledby`, and a `text-caption` line under it that says what is counted. Most files declare that string as their own `card` constant. The cards are server components (counts in, markup out), except the polling `LiveDoorCard` and two small client pieces of the filter bar (`CopyLinkButton`, `ViewerZoneLink`). They are page-specific, so they are not in the component library. The patterns below are what to reuse.

### Bars measured against a stated whole

A bar is only meaningful next to what it is a share of, so every bar chart names its whole in words:

- The funnel says "Each bar is measured against everyone who responded." The per-day rows under *At the door* say "Each bar is measured against everyone going." *Check-in lists* measures each list against the guests who can be checked into it and shows "{n} of {eligible}". *Are you still coming?* measures against the guests who were asked. The group funnel *From pass to activity* says "Each bar is measured against every pass."
- `ShareRow` (in `AnalyticsSections.tsx`) is the reusable row: the label (truncated, with a `title`), then the count in bold and its share in muted text ("12 · 40%"), then a full-width bar on its own line. The fill is capped at the whole and the percentage at 100%, so a count larger than its whole never draws past the end. *How far ahead people sign up* uses the same row and adds "· N% came" once check-in has started.
- `Bar` draws a rounded `bg-track` track with a filled share. A count above zero is drawn at least 2% wide so it stays visible. Bars are `aria-hidden`: the number beside them is the content. Group analytics and the organisation `BarList` draw the same bar inline.
- Colour follows meaning across the cards, and every tone sits next to its label, never alone:
  - `bg-success-solid` for check-ins, "Still coming" and registered; `bg-danger-solid` for "Not coming" and cancellations.
  - `bg-accent` for check-in lists, lead time and pre-booked places; `bg-primary` (ink) for registration answers, page views and people splits.
  - Marigold (`bg-brand-marigold`) for sign-ups over time, feedback responses, walk-ins and offline check-ins.
  - *How check-ins were made* gives each source a dot: desk `bg-accent`, app `bg-primary`, door station `bg-success-solid`, offline marigold.
  - The registration form funnel's steps run from `bg-ink-muted` (page views) through `bg-primary`, `bg-accent` and marigold to `bg-success-solid` (registered).
- A stacked bar shows two numbers against one whole, always with a caption or legend saying which is which. The organisation `BarChart` takes an `inner` value and draws it darker inside the bar: people going (`bg-accent-soft`) with checked in (`bg-accent`), registrations made with confirmed, page views with visitors. The form funnel's daily chart overlays registered (`bg-success-solid`) on started (`bg-accent-soft`).
- A split bar shows parts of one total side by side. *Walk-ins and pre-booked* on the group page is one `bg-track` bar split by `flex-grow` into accent and marigold parts, each at least 6px wide, with the three numbers in a `dl` under it.

### Funnels

A funnel is one row per step: the label (with a one-line hint where it helps), a bar, and the number in display type with a percentage under it.

- **Event funnel** ("From sign-up to thank-you"): Responded, Going, Checked in, Feedback, each measured against everyone who responded, with "{n}% of {previous}" never over 100%.
- **Registration form** (`FormFunnelCard`): Page views, Opened the form, Started, Sent and Registered, each bar measured against the first step. The text under the number says "N% of the step before". A step can be larger than the one before (a tab can send the form twice, or someone opens it in one tab and registers in another), so such a step says "More than the step before" and a caption explains why, rather than showing a percentage over 100. Six stats follow in a `dl`: completed after starting, left without registering, needed a fix, refused (with the reasons in the label), already registered, and registered on a phone. On an event group's page (`scope="group"`) the same card speaks of bookings: "Booked out of started", "Sent with an email that already has a booking", "Of new bookings", and a caption line saying each booking counts once, however many people or events it holds. The group's *Where people stop* adds that each child's name, age and events count together under Children.
- **Group funnel** (*From pass to activity*): each step measured against every pass, with "N% of passes".

### Column charts over time

*When people signed up*, *At the door*, *Bookings over time* (group), *Responses by day* (feedback), the form funnel's daily chart, the 30-day page-visits chart and the organisation `BarChart` (*Guests over time*, *Sign-ups over time*, *Registrations over time*, *Page views*) are rows of rounded columns scaled to the largest value. Each column has a `title` with its exact numbers, and an empty period is a short `bg-track` stub rather than a gap. Most print the count above each column that has one, in small `tabular-nums` text; `BarChart` does so only when there are at most 24 columns. Axis labels are kept sparse: first, middle and last on the event charts, first and last on page visits and bookings, and on `BarChart` every label up to 8 columns, otherwise about six. *At the door* picks its window from how long check-in ran (15, 30, 60, 120 or 240 minutes, else 8 hours) and names it in the caption ("Check-ins per 30 minutes, in the event's timezone"). On long spans one column covers several days, and the caption and the table caption name the interval.

### Above and below a line

*Sign-ups, cancellations and the waitlist* (`StatusHistorySection`) puts two opposite counts on one chart: each column is split at a horizontal `border-line` rule, with marigold sign-ups growing up from the line and `bg-danger-solid` cancellations and removals growing down from it, both scaled to the same largest value so their sizes compare. The count sits at the outer end of each bar. The caption says "sign-ups above the line, cancellations and removals below", a legend repeats the two colours with labels, and the `sr-only` table has one column for each. Below the chart, *Cancellations* lists the reasons with a coloured dot each and a small table by how long before the start; *Waitlist*, *Approvals* and *No-shows* are blocks of stats. These inner blocks are `rounded-lg border border-line p-4` sections with an `h3`, inside the outer card.

### Heatmaps

Both sign-up heatmaps show seven weekdays by 24 hours, darker for more.

- **Event** (*Day and hour of sign-ups*, `TimingSection.tsx`) is a real `<table>`: weekdays are `th scope="row"` (short names shown, full names `sr-only`), the 24 hours are `th scope="col"` with a visible label every 6 hours and the rest `sr-only`, and each cell holds its count as `sr-only` text plus a `title` ("Tuesday, 7 PM – 8 PM: 4 sign-ups"). Cells step through five classes (`bg-track`, then `bg-primary` at 15, 35 and 60%, then solid `bg-primary`), so the scale follows ink and inverts in dark mode. A sentence names the busiest hour, a `dl` gives the total, busiest day and busiest hour, and an `aria-hidden` "Fewer … More" legend shows the five steps.
- **Organisation** (*When people sign up*, `HeatmapCard` in `TimingCards.tsx`) is an `aria-hidden` CSS grid (`grid-cols-[2.5rem_repeat(24,minmax(0,1fr))]`) whose cells are `bg-primary` at an opacity proportional to the count (at least 0.15), followed by an `sr-only` table of the same numbers. With the children filter on, cells under 5 show as empty and read "fewer than 5".

Both scroll sideways inside their card on narrow screens (`overflow-x-auto` around a `min-w-[34rem]` table or a `min-w-[36rem]` grid), so the page itself never scrolls.

### An accessible table behind every chart

The drawn chart is `aria-hidden`, and the same numbers follow it as a `<table className="sr-only">` with a `caption` ("Check-ins per 30 minutes, earliest first"), `th scope="col"` headers and a `th scope="row"` per period. Screen-reader users get the data as a real table rather than a description of a picture. The event heatmap needs no copy, because it is already a table. Key figures above a chart are a `dl` (`dt` label, `dd` number), so they are read in label-then-value order even though `flex-col-reverse` (or `order-first` on the `dd`, in the status history card) shows the number first.

### Comparisons

A number on its own does not say whether it is good. Two patterns put it next to something to compare with:

- **A comparison table.** *Compared with your other events* (event Analytics tab, organisation owners and admins only, because it shows other events' titles) is a compact table: one row per measure (registrations at the same point before the start, at 30, 14, 7 and 1 days before and on the day, then going, turnout and feedback as they apply), with *This event* in bold ink, *Last event* with its title and date under the heading (truncated, with a `title`), and *Your usual* as the median of up to 10 recent finished events, shown once there are 3. A point still ahead, or with nothing to compare, is "—", and a caption says so. One plain sentence above the table sums it up ("Turnout is 72%, 4 points above your usual 68%").
- **A delta under a key number.** On organisation analytics, with Compare set to the previous period or the same period last year, each `StatTile` hint ends with a `DeltaNote` (`OrgAnalyticsSections.tsx`): an arrow icon (`ArrowUpRight`, `ArrowDownRight` or `ArrowRight`), the amount ("+12%", "−4 pts", "No change"), then "vs {period}" in muted text. Counts change by a relative percentage and rates by percentage points. The arrow and amount are `aria-hidden` and an `sr-only` span says the same in words ("up 12 percent", from `deltaWords`). Up and down are the same `text-ink-secondary`: direction is never shown by colour, and never judged as good or bad. When the earlier count, or the base of the earlier rate, is under 5, the note says "Too few to compare" instead of a misleading swing. If the period still has unfinished events, a caption warns that some numbers are still growing.

### Estimates

A projection is always worded and marked as an estimate. *Sign-up pace* shows two stats (places taken in the last 7 days, days with sign-ups) and one sentence ("At this pace the event will be full around {date}." or "about {n} of {capacity} places will be taken by the start"). Whenever it projects, a neutral **Estimate** pill (`rounded-full bg-muted text-caption`) sits beside the heading, and a caption says it is a straight line from the last 7 days, not a promise. Without enough recent sign-ups it says what it needs instead of guessing. It projects only before the start and never on team events, where capacity counts teams.

### Numbers that update live

The *Live now* card (`LiveDoorCard`, a client component) is the one analytics card that updates on its own. It appears from 2 hours before the start until the end, above *How the door ran*.

- **Server first, then poll.** The server renders it with current counts, then it asks `GET /api/events/:eventId/analytics/live` every 15 seconds. It polls only while the tab is visible and the browser is online, asks once more on return (`visibilitychange` and `online`), and stops for good after the event ends or on a 404 (access removed). A 429 waits a minute; any other failure retries after 30 seconds. A request is never sent while one is in flight.
- **Restart-safe.** Each effect run owns its timer and an `active` flag and clears both on cleanup, so React's double-invoked effects in development never leave two pollers running.
- **Say what state it is in.** A dot before the heading is `bg-success-solid` with `motion-safe:animate-pulse` while live and `bg-track` otherwise. A caption beside the heading says "Updated 6:42 PM · refreshes every 15 seconds while this tab is open", "Paused while this tab is in the background", or, once stopped, that the page needs a reload.
- **Announce changes politely.** An `sr-only` paragraph with `aria-live="polite"` holds one sentence ("212 checked in so far of 340 going. 9 check-ins in the last 15 minutes."). Screen readers hear it only when the text changes, not on every poll.

Copy this shape for any future live count: render on the server, poll a narrow counts-only endpoint, pause in the background, back off on 429, and announce one sentence.

### Counts, never names, and small groups

Analytics shows counts only. These rules keep a count from pointing at a person:

- **Small groups are hidden.** Any split of people on organisation analytics and the group page shows a group of 1 to 4 (`SMALL_GROUP = 5`, in `lib/orgAnalyticsMetrics.ts` and `lib/eventGroupAnalyticsMetrics.ts`) as "fewer than 5" in muted text and draws no bar. A group of zero shows 0. The other bars are measured against the groups that are shown.
- **Hide one more when the total would tell.** `suppressSplit` also hides the smallest other part when only one part is hidden and the total is known, because the total minus the others would give it away. That part reads "hidden", and `BarList` drops the percentages and adds a caption explaining both rules.
- **Stricter for children.** With the people filter set to children, heatmap cells and lead-time buckets under 5 are hidden too, and if fewer than 5 children match at all, the page shows an `EmptyState` ("Fewer than 5 people match") instead of any numbers.
- **Questions with few stops are added up.** *Where people stop* counts questions where fewer than 3 people stopped or needed a fix under "Other questions" (muted), and says "Not enough people have left the form or needed a fix yet" until there are 3.
- **Free text is counted, never shown.** In *What guests told you*, typed-in answers to choice questions are one "Other" count, and the caption says so. The registration form funnel never records answers.
- **Names only where the viewer already sees them.** *Who checked people in* under *How the door ran* lists team members for organisation owners and admins only, folds the rest into "N other people", and says "Only organisation owners and admins see names here." The *Emails* card lists email subjects only for viewers who can open the Emails tab.

Approximations are stated: the repeat-attendance caption says people are told apart by account or guest email, "so these numbers are close, not exact".

### Cards that appear only with data

An analytics page should not be a wall of zeros.

- With no responses, the event Analytics tab shows one `EmptyState` ("No responses yet"). The status history, page visits, emails and registration form cards below it still appear once they have something to show.
- The deeper event cards render only when they have something to show: *At the door* once someone is checked in (with "Each day" only on events with a check-in each day), *Are you still coming?* once guests were asked, *Check-in lists* when there are open lists, *Teams* on team events, *What guests told you* when the form has choice questions, *Day and hour of sign-ups* and *How far ahead* once there are sign-ups to place, *Compared with your other events* once the organisation has a finished event to compare with, *How the door ran* once there are check-ins, undos or check-in list activity, *Sign-ups, cancellations and the waitlist* once a change has been recorded, *Emails* once an email was sent, *Registration form* once anything was counted, and *Where people stop* once someone has started the form. A grouped event shows neither: in their place a small card headed *Registration form* says its form numbers are counted for the whole group, with a "See them on the group's page" link for owners and admins (others are told owners and admins can see them there). On the group's page the two form cards follow the same rule, under *How the group is going*. Two-column grids (`grid gap-5 lg:grid-cols-2`) close up around the cards that are present.
- Inside a card, sub-blocks follow the same rule: *Waitlist*, *Approvals* and *No-shows* appear in the status history card only when they have numbers.
- *Page visits* appears once a visit has been counted. If a super-admin has turned counting off, it still shows the earlier numbers with a line saying counting is off. The *Emails* and *Registration form* cards say the same.
- A group with no bookings shows one bordered `bg-subtle` paragraph ("No one has registered through this group yet") in place of the cards; its events table still lists the events, with draft and cancelled ones muted and marked "not in totals".
- Organisation analytics has an `EmptyState` with a `BarChart3` icon for each empty case, each saying why: "Nothing matches these filters" (with **Clear filters** and **Try the last 12 months** links), "No events in this period" (drafts and cancelled events are left out), "No sign-ups in this period" (under *Activity in*), "Fewer than 5 people match", and "No page visits counted".
- A value that cannot exist yet is "—" with a hint saying when it will ("Shows once check-in starts", "Shows once someone gets a place"), not a misleading 0.

### Page visits and email reach

`PageVisitsCard` takes a `scope` and changes its words, not its layout:

| Scope | Where | Caption counts | Fourth stat | Sign-up column |
| --- | --- | --- | --- | --- |
| `event` | Event Analytics tab | The event's public page, programme, speaker and session pages | Short link visits | Sign-ups |
| `group` | Event group page | The group's public registration page; each booking counts once however many people or events it holds | Short link visits | Bookings ("Booked during a visit") |
| `organisation` | Supported by the component; organisation analytics now uses its own *Page visits* tab (`TrafficCards`) instead | The events' public pages, and their groups' pages when `withGroups` is set | On a phone | Sign-ups |

The organisation *Page visits* tab shows the same four stats, a `BarChart` of views and visitors in buckets sized to the period (days, weeks, months or years), and the sources table, always in UTC days because visits are stored as UTC daily totals.

Email reach is shown in two places, with the same delivery words from `components/event-dashboard/emails/reach.ts`:

- The *Emails* card on the Analytics tab: four stats (emails sent, delivered of the tracked recipients, visits from emails, sign-ups from emails), a line for failed and skipped messages and for older emails sent before delivery was counted, and, for viewers who can send emails, the latest emails with a link to the Emails tab. Its caption says opens and clicks are not tracked.
- `BroadcastReachLine` under each email in the Emails tab's sent list: "405 delivered · 4 failed · 3 skipped · 5 sending" (delivered always, the others only when there are any), a one-line explanation for failed and skipped, "37 visits and 9 sign-ups from this email's links", and the `utm_campaign` tag in `font-mono`. An older email says "Delivery not tracked".

### Filters in the address bar

Organisation analytics keeps its whole state in the URL: period, custom dates, basis, comparison, time zone, every filter, the view tab and the sort. `orgAnalyticsHref` builds every link from the current filters plus one change, so a view can be bookmarked, shared with **Copy link**, and reloaded, and the CSV download takes the same parameters.

The filter bar (`FilterBar.tsx`) is a `section aria-label="Filters"` (`rounded-xl border border-line bg-subtle/40`) made of server-rendered links and GET forms inside native `<details>` disclosures, so every control works without JavaScript except the two that need the browser (Copy link, and the link to the viewer's own time zone):

- **Disclosures.** Each `<summary>` is a pill (`rounded-full border`, `min-h-9`, the marker hidden, a `ChevronDown` that turns with `group-open:rotate-180`) and opens an absolutely positioned panel `w-[min(22rem,calc(100vw-2.5rem))]` with `shadow-lg`. Choices inside are links, with `aria-current="true"` and `bg-muted` on the current one.
- **Period.** Presets (Last 30 days, Last 90 days, Last 12 months, This year, Last year, All time) as links, then a "Custom dates" GET form with native `type="date"` inputs for From and To, both `required`, bounded by `min` and `max` (no later than today, or up to a year ahead when counting events held in the period; a period may span at most five years), and a hint linked by `aria-describedby` ("Both days are included, in Europe/London").
- **Count by.** A segmented `nav aria-label="Count by"` of two links, *Events held in* and *Activity in*, with the current one raised (`bg-canvas shadow-segment`) and a `title` explaining each.
- **Compare.** Off, previous period, or the same period last year. For All time the disclosure is replaced by the text "Comparison needs a start date".
- **Time zone.** A quiet text summary, "Dates in Europe/London · Change", offering the events' own zone, the viewer's browser zone (`ViewerZoneLink`, rendered only after hydration because only the browser knows it) and UTC.
- **Filters.** "Filters (n)" opens a GET form: tags as checkbox pills (`has-[:checked]:bg-primary`), labelled selects for format, privacy, kind, registration, event group, audience size, who, crew, and new or returning, a nested `<details>` for an exact number of people, and **Apply filters**. Each form carries every other current parameter as hidden inputs, so applying one form never resets another.
- **Active filters** follow as a `ul aria-label="Active filters"` of removable chips: links styled `bg-accent-soft text-accent-text` with an `X` icon and `aria-label="Remove filter {name}"`, each linking to the same view without that filter, then **Clear all**.
- **Views, Copy link and CSV** sit at the right: ready-made views as links (with a note that a bookmark or Copy link keeps your own), a secondary button that copies the address and confirms with a toast, and **Download CSV** when there are rows.

Under the bar, an `sr-only` `aria-live="polite"` line summarises the result ("Showing 12 events, Last 12 months, 2 filters on."). A corrected or out-of-range parameter shows a `Callout` notice rather than an error. `NavTabs` (`label="Analytics sections"`) switch between Overview, Audience, Timing, Events and Page visits with `?view=`, and each view runs only its own queries. If the viewer reloads too fast or the period is too large to count in time, a warning `Callout` says what to do instead of failing. A short list of captions under the tabs states what is left out (crew, series dates, anonymous feedback under people filters).

The filter bar is the one place in the app with a native `<select>`: its selects sit in plain GET forms, beside native date inputs, so the filters work before, or without, JavaScript. They are styled with the shared `controlClasses` and each has a visible `label`. Everywhere else, dropdowns go through `Dropdown` ([Components](/design/components#dropdown-select)).

## Long text

Titles, names, emails, addresses and URLs are written by users. They can be long, have no spaces, or use other scripts such as Malayalam. Every page must still fit a 360px screen.

- **Page roots wrap anywhere.** The site and auth `main` in `ChromeSwitch`, the organiser `main` in `OrganiserChrome`, and `EventWebsiteShell` (which also covers embeds) set `wrap-anywhere`, so any unbroken string breaks instead of widening the page. Don't override it with `break-words` inside those pages. Dialogs render in a portal outside the page root, so `DialogContent` sets `wrap-anywhere` itself, as do `Field` and the labels in `components/ui/choice.tsx`.
- **Grids start from one column.** A responsive grid begins with `grid-cols-1` rather than an implicit column, and a flex child that holds text gets `min-w-0`, so content can shrink below its natural width.
- **Truncate only in one-line places**: table cells, breadcrumbs, header organisation names, card footers and sidebar rows. Always pair `truncate` with a `title` holding the full text. `Chip` adds that `title` itself when its label is plain text.
- **Never truncate a call to action.** Full-width and large buttons wrap their label inside the button (see [Components](/design/components#button)).
- **Menus cap their width.** The account and organisation menus use `max-w-[min(20rem,calc(100vw-1rem))]` and truncate long names, with a `title`.

## Invariants

- **One result shape.** Handle `ActionResult` and show `error` as is. Don't invent a second error format in the UI.
- **Every async action has a pending state and visible feedback.**
- **Confirm before destroying.** And name the consequence.
- **Server decides, client reflects.** UI flags only hide controls. The Server Action re-checks.
- **Empty is a state to design**, not an absence.
- **Accent only inside `yy-accent-scope`.**
- **A chart is a picture of numbers that are also in text.** Draw it `aria-hidden`, follow it with an `sr-only` table, and name the whole every bar is measured against.
- **Counts, never names**, and no group small enough to point at a person.
- **A change is shown in words, not colour.** A delta carries an arrow, an amount and `sr-only` words, and says "Too few to compare" rather than swing on a tiny base.
- **Projections say "Estimate".**
- **Live numbers poll politely.** Only while the tab is visible and online, back off on 429, stop when the event ends, and announce one sentence through a polite live region.
- **Filters live in the URL.** Every filter, period and view is a link or a GET form, so it survives a reload and can be shared.
- **Long text wraps; it never widens the page.**

## Further reading

- [Components](/design/components), [Design tokens](/design/tokens), [Accessibility](/design/accessibility), [Brand and dot sign](/design/brand)
- [Frontend](/architecture/frontend), [Mutation cores](/architecture/mutation-cores), [Add a server action](/guides/add-a-server-action), [Add a page or route](/guides/add-a-page-or-route)
- [Analytics](/features/analytics), for what each card counts and who may see it
- [DESIGN.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/DESIGN.md), sections 4 (including 4.1a, long text) and 5 (5.4 covers the Analytics tab cards)
