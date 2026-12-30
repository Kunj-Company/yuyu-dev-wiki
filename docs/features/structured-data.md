# Structured data for search engines

Public pages that search engines may index carry [schema.org](https://schema.org) JSON-LD, so an event can appear as a rich result with its date, place and "free" label (roadmap 2027, item 3.1). There is no setting and no schema change: the markup follows the event's existing **Who can find it?** choice, so an organisation that keeps its events unlisted sees nothing new.

The one idea to keep: **structured data appears exactly where indexing is allowed, and says only what the page already shows.**

## Key files

| Path | Role |
| --- | --- |
| `lib/structuredData.ts` | Pure builders with no database access: `eventJsonLd`, `sessionJsonLd`, `groupJsonLd`, `seriesDateJsonLd`, `organisationJsonLd`; the gates `eventPageEmitsStructuredData` and `eventPageTakesRegistration`; `eventPageDescriptionSource`, `plainTextSummary`, `structuredDate` (local time with the event zone's offset), `absoluteImageUrl`, `serializeJsonLd` |
| `lib/structuredDataPages.ts` | Page helpers that read: `richTextSummarySource` (About HTML to plain text) and `loadIndexableGroupEvents` (a group's events that may be indexed on their own) |
| `components/seo/JsonLd.tsx` | Renders one `<script type="application/ld+json">` with the request's CSP nonce, or nothing for `null` |
| `lib/eventVisibility.ts` | `shouldIndexPublicEvent`, the same rule the robots meta tag and discovery use |
| `app/[orgSlug]/[eventSlug]/page.tsx`, `sessions/[sessionSlug]/page.tsx`, `app/[orgSlug]/g/[groupSlug]/page.tsx`, `app/[orgSlug]/i/[instanceId]/page.tsx`, `app/[orgSlug]/page.tsx` | The five pages that emit it |
| `lib/featureAdoption.ts` | Super admin → Adoption: organisations with events **Listed for search engines** |

## How it works

### What each page emits

| Page | JSON-LD |
| --- | --- |
| Event page `/:orgSlug/:eventSlug` | `Event` with `name`, `url`, `startDate`/`endDate` (with the event time zone's offset), `eventStatus`, `eventAttendanceMode` and `location` (`Place` with the venue text and a safe map link, or `VirtualLocation` pointing at the event page), `image` (the uploaded cover only), plain-text `description` (up to 1,000 characters), `organizer`, `isAccessibleForFree: true`, `offers` (price 0, `InStock` or `SoldOut`), `performer` (published speakers while the **Speakers** section is on, at most 100) and `superEvent` for an event in a published group |
| Session page `/:orgSlug/:eventSlug/sessions/:sessionSlug` | `Event` at the session's effective (delayed) times, its published speakers as `performer`, and the event as `superEvent` |
| Event group page `/:orgSlug/g/:groupSlug` | `Event` with the listed events that may be indexed on their own as `subEvent` (at most 100). Attendance mode is mixed only when the group has both online and in-person parts |
| Series date `/:orgSlug/i/:instanceId` | `Event` with an `EventSeries` as `superEvent`. No location (a series has none), and no offer for a past date |
| Organisation page `/:orgSlug` | `Organization`: name, page, uploaded logo, description |

- **Description.** While the **About** section is shown, the About text (as plain text, cut at a word boundary); while it is off, only the page's own 160-character meta description (`eventPageDescriptionSource`).
- **Offers.** Left out whenever the page offers no way to register (`eventPageTakesRegistration`): sign-ups closed, the event ended, a walk-in-only event, or a grouped event whose group page isn't published. A grouped event's offer links to the group page, where it registers.
- **Status.** `EventScheduled`, or `EventCancelled` should a cancelled event ever be public.

### When nothing is emitted

- Event and session pages emit only when `eventPageEmitsStructuredData` holds: `shouldIndexPublicEvent` (published and listed: **Everyone**, or **Approval required** with public listing) and a released website.
- Series dates need a live public series, and group pages a published group.
- Hidden-link, unlisted approval, invite-only, draft, offline and cancelled pages emit nothing, and neither does an organiser's preview of an unpublished page or group.

### Output safety

`serializeJsonLd` writes `<`, `>`, `&`, U+2028 and U+2029 as JSON unicode escapes, so a title containing `</script>` cannot end the element, while the parsed value stays the same. The block carries the request's nonce from `proxy.ts`, so the Content Security Policy never has to allow an inline script without one ([Architecture overview](/architecture/overview#what-proxy-ts-does)). Images are used only when the stored value is a plain upload delivery path, rebased on the current origin (`absoluteImageUrl`), and outside links go through `safeHttpUrl`.

## Invariants

- **Only where indexing is allowed.** Gate every new JSON-LD block on the same indexability rule as the page's robots tag. Never emit it for a preview.
- **Only what the page shows.** Never put a ticket, check-in, certificate, pass or other bearer link, an email address, a registration count, or an online event's meeting link (its location field) into structured data. That link is only on a confirmed guest's ticket ([Online meeting links](/features/tickets-and-check-in#online-meeting-links)). The builders take explicit inputs, so a page cannot pass a whole record by accident.
- **Builders stay pure.** `lib/structuredData.ts` reads nothing; pages load data and decide visibility.

## Making changes

**Add a property**: add it to the input type and builder in `lib/structuredData.ts`, pass it from the page only when the page itself renders the value, and extend `tests/unit/structured-data.test.ts`. Check the result with a rich-results validator before merging.

## Testing

| Test | Covers |
| --- | --- |
| `tests/unit/structured-data.test.ts` | Builders, escaping, dates with offsets, offers, descriptions, the gates |
| `tests/integration/structured-data.db.test.ts` | Which pages emit, group sub-events, hidden and preview cases |
| `tests/e2e/event-structured-data.spec.ts` | The rendered block on live pages and its absence on unlisted ones |

## Further reading

- [Events and websites](/features/events-and-websites) for page visibility and `shouldIndexPublicEvent`
- [Calendar feeds](/features/calendar-feeds), the other way public events reach outside tools
- Yuyu's [FEATURES.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/FEATURES.md) ("Structured data for search engines")
