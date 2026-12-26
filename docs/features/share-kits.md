# Share kits

Each published speaker and sponsor gets a **share kit**: an image in three sizes, post text and a tracked link to the event page, for them to post (roadmap 2027, item 3.4). Confirmed guests get a smaller "I'm going" card on their ticket page. Kits are off by default, so an organisation that never turns them on sees nothing new.

The ideas to keep: **a kit shows only what the public event page shows**, **reach is measured with the existing page-visit counts** (utm parameters, no new tracking), and **a guest's card never identifies the guest unless they ask**.

## Key files

| Path | Role |
| --- | --- |
| `lib/shareKits.ts` | Pure rules: kinds (`speaker`, `sponsor`), `SHARE_KIT_FORMATS`, backgrounds, utm values (`shareKitLink`, `attendeeShareLink`, `shareKitCampaign`, `shareKitCampaignOwner`), `sharePostText`, `shareKitEmailRecipient` |
| `lib/shareKitData.ts` | What a card is drawn from: `shareableEventWhere`, `loadShareKitCard`, `loadSpeakerShareCard`, `loadSponsorShareCard`, `loadAttendeeShareCard`, `shareKitAvailability` |
| `lib/og/shareKitCard.tsx`, `lib/og/shareKitRender.tsx` | The card layout (the same next/og renderer as the event link card) and `shareKitResponse` with its per-process render caches |
| `lib/core/shareKits.ts`, `app/actions/shareKits.ts` | `updateShareKitSettingsForUser`: **Offer share kits** and the background |
| `app/api/share-kit/[kind]/[id]/route.ts` | Public speaker and sponsor images |
| `app/api/ticket/[token]/share-card/route.ts` | The guest's card |
| `lib/eventDashboard/shareKitReach.ts`, `components/event-dashboard/analytics/ShareKitReachCard.tsx` | **Sign-ups by speaker and sponsor links** on the Analytics tab |
| `components/share-kit/*`, `components/event-dashboard/event-page/ShareKits.tsx` | The kit dialog, the ticket page panel, the settings card |
| `prisma/migrations/20270201120500_share_kits/migration.sql` | `EventPage.shareKitsEnabled` (default false), `EventPage.shareKitBackground` (default `ink`, CHECK `EventPage_share_kit_background_known`) |

## How it works

### The kit

- **Sizes:** square 1080×1080, story 1080×1920, landscape 1200×627 (`?format=square|story|landscape`, `&download=1` for an attachment).
- **Speaker card:** photo, name, first published session (or headline), the event and its date ("I'm speaking at …"). **Sponsor card:** logo on a white panel ("Proud partner of …"). Both carry the instance logo or Yuyu lockup.
- **Background:** ink, the event colour (`accent`), light, or the event's cover under a dark scrim (`cover`).
- **Tracked link:** `/:orgSlug/:eventSlug?utm_source=speaker&utm_medium=social&utm_campaign=sp-<speakerId>`, or `utm_source=sponsor` and `sn-<sponsorId>`. Page visits count it like any other source ([Analytics](/features/analytics#page-visits)), and `loadShareKitReach` groups those counts per speaker and sponsor (counts only).
- **Post text** (`sharePostText`) names the event, date and session, with the link.

Organisers open a kit with **Share kit** on a speaker or sponsor row in **Event page → Page & programme**. Kits can also be emailed: sponsors' to their [sponsor portal](https://github.com/twilighty-abhi/yuyu/blob/main/docs/SPONSOR_PORTAL.md) contacts, speakers' to their private address from the [speaker portal](/features/speaker-portal); both are organiser-pressed, and `shareKitEmailRecipient` decides the address.

### The guest's card

Confirmed guests see **Share that you're going** on their ticket page: an "I'm going to …" card in the same sizes, post text, and a link tagged only `utm_source=attendee&utm_medium=social` (no campaign, so nothing identifies the guest). The image never contains the QR code or anything from the ticket; it shows the guest's name only with **Show my name** (`name=1`), and only a name they gave, never one made from their email address.

### Serving images

| Route | Who | Headers |
| --- | --- | --- |
| `GET /api/share-kit/{speaker\|sponsor}/:id?format=` | Public. Only published speakers and sponsors of a published, released, non-invite-only event with kits on (`shareableEventWhere`) | `public, max-age=300`, so turning kits off takes effect within minutes |
| `GET /api/ticket/:token/share-card?format=` | Holder of a confirmed ticket for such an event | `no-store`, `Referrer-Policy: no-referrer` |

Every refusal on either route is the same empty `404`. Renders are cached per process by a hash of everything drawn (`lib/og/shareKitRender.tsx`), and only renders that miss the cache count against the per-address `ogImage` limit (60 a minute).

### Settings

**Offer share kits** and the background are an `EDIT_DETAILS` setting (`updateShareKitSettingsForUser`), audited as `EVENT_SHARE_KITS_UPDATED` with `enabled` and `background`. While kits are off the images `404` and guests see no share option. The dashboard explains why a kit can't be served yet (`shareKitAvailability`).

## Invariants

- **Public content only.** Cards are drawn from explicit selects of public page fields and upload keys; never an email, answer or token.
- **No guest identity by default.** The attendee link has no campaign, and the name appears only when the guest ticks it.
- **Same refusal for everything.** Unknown ids, drafts, hidden records, invite-only or unreleased events and kits turned off all answer the same `404`.

## Testing

| Test | Covers |
| --- | --- |
| `tests/unit/share-kits.test.ts`, `tests/unit/share-kit-routes.test.ts` | Links and utm values, post text, formats, route refusals and headers |
| `tests/integration/share-kits.db.test.ts` | Availability rules, the attendee card, reach counts |
| `tests/e2e/share-kits.spec.ts` | Turning kits on, previews and downloads, the ticket page card |

## Further reading

- [Analytics](/features/analytics) for page visits and traffic sources
- [Speaker portal](/features/speaker-portal), where speakers pick up their kit
- Yuyu's [FEATURES.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/FEATURES.md) ("Share kits")
