# Feedback, certificates and reports

After an event, organisers collect feedback, optionally issue participation certificates, and pull data out of Yuyu. This module covers the per-event feedback form, its audience and its two privacy modes, how certificates are issued to the registration they belong to, the layered certificate designer and the `sharp` renderer, the post-event PDF report, the streamed CSV exports, and saved views (named filter sets on the dashboard's long lists). The common thread is a privacy line. Anonymous feedback stays anonymous, a typed email never identifies anyone, reports count answers without copying them, exports are uncached and audited, and a saved view never grants access.

## Key files

| Path | Role |
| --- | --- |
| `lib/feedback.ts` | `canReachFeedbackForm`, `feedbackCertificateIdentity`, `submitFeedback` (validation, certificate identity and response creation in one locked transaction), `claimFeedbackCertificate` |
| `lib/feedbackCertificateMail.ts` | `isCertificateEligible`, the `feedback-certificate` outbox kind |
| `lib/feedbackCertificateClaim.ts` | Signed 14-day claim links |
| `lib/feedbackTemplates.ts` | Starter forms `QUICK_PULSE`, `EVENT_REVIEW`, `CONTENT_REVIEW` |
| `lib/core/feedbackSettings.ts` | `saveFeedbackSettingsWithAccess` (shared with the mobile `feedback/state` route) |
| `app/actions/feedback-form.ts` | Settings, fields, templates, `loadFeedbackResponsesPage` |
| `lib/eventDashboard/feedbackResponses.ts` | Paged responses (`FEEDBACK_RESPONSES_PAGE_SIZE` = 25) |
| `app/api/feedback/route.ts` | Public `POST /api/feedback` |
| `app/api/feedback/certificate/claim/route.ts`, `app/[orgSlug]/[eventSlug]/feedback/certificate/page.tsx` | Claim a certificate from the emailed link. The route reads its JSON body through `readBoundedJson` (`lib/boundedBody.ts`) with a 2 KiB cap, like the other public JSON routes, and answers an oversized body with the same 400 as an invalid one |
| `lib/certificateTemplate.ts` | Template schema (layers, merge tags, fonts), legacy upgrade |
| `lib/certificateAssets.ts` | `certificateImagesAreOwned` |
| `lib/renderCertificate.ts` | `renderCustomCertificate`, `defaultCertificateSvg`, `certificateMergeValues` |
| `lib/imageWork.ts` | Heavy image slots and in-process render caches |
| `app/actions/certificate.ts` | Upload background and layer images, `previewCertificate` |
| `app/api/feedback/certificate/[token]/route.ts` | Certificate JPEG download |
| `lib/eventReport.ts` | Metrics for an event or occurrence, `isReportAvailable`, `summariseQuestions` |
| `lib/eventReportPdf.ts` | `createEventReportPdf` (pdf-lib) |
| `app/api/reports/event/[eventId]/route.ts`, `app/api/reports/instance/[instanceId]/route.ts` | Report downloads |
| `lib/csv.ts`, `lib/csvExport.ts` | Formula-safe CSV cells and the streaming export helpers |
| `app/api/exports/events/[eventId]/*/route.ts` | Attendee, attendee-email, teams, judging and feedback exports |
| `lib/savedViews.ts`, `lib/core/savedViews.ts`, `app/actions/saved-views.ts` | Saved views |

## How it works

### Feedback forms

Data model: `EventFeedbackForm` (one per event: `isOpen`, `title`, `thankYouMessage`, `certificateEnabled`, `certificateRequiresCheckIn`, `certificateTemplate`), `EventFeedbackField` (questions, typed like registration fields), `EventFeedbackResponse` and `EventFeedbackAnswer`. Each answer keeps an immutable snapshot of the field's key, label and type, so old answers stay meaningful after the form is edited.

Organisation owners and admins manage the form (`feedbackAccessForUser`). Changes share the `feedback` action bucket and are audited as `FEEDBACK_FORM_UPDATED`. Opening a form emails nobody, so organisers share the link themselves, for example with the <code v-pre>{{feedbackUrl}}</code> broadcast placeholder, which is each confirmed recipient's personal link.

**Who can reach the form.** The public page `/:orgSlug/:eventSlug/feedback`, the mobile feedback form endpoint and `POST /api/feedback` all use `canReachFeedbackForm`: the event must be `PUBLISHED`, and then either the viewer passes the event page's own audience rule (`resolvePublicEventAccessForUser`: released website, and an invitation or organiser access for invite-only events), or the request carries a **personal feedback link**, `?t=<ticket token>` of a confirmed registration of this event. The ticket page has a **Give feedback** button with that link, so invited guests without an account can answer. Anyone else gets the same answer as for an event that does not exist. There is no organiser preview of a draft's feedback form.

### Certificate modes

| Mode | Identity stored | Response row |
| --- | --- | --- |
| Certificates off | None | `rsvpId` and `certificateToken` both null. Repeat responses are allowed |
| Certificates on, guest identified and eligible | The registration | `rsvpId` and a 64-hex-character `certificateToken` both set. The certificate is returned at once |
| Certificates on, guest identified but not eligible | None | Answers kept without identity, and the answer says why there is no certificate (`certificateNotice: "checked-in-only"`) |
| Certificates on, typed email | None | Answers kept without identity. A claim link may be emailed (below) |

A guest is **identified** only by their personal feedback link or, when signed in, by their own confirmed registration of the event (not an event-group pass registration): `feedbackCertificateIdentity` returns `"ticket"`, `"account"` or `"email"`. A guest is **eligible** when the registration is `CONFIRMED` and, if the organiser turned on **Only for guests who checked in** (`certificateRequiresCheckIn`, off by default), has checked in (`isCertificateEligible`).

**A typed email never identifies anyone.** Every address gets the same answer, and the answers are stored without identity. When the address belongs to an eligible registration (an own registration first; a single pass registration if there is no own one; several pass registrations sharing the address are ambiguous and get nothing), the **registration's own address** is queued a `feedback-certificate` email, recorded under the registration's organisation (event or series) so it takes that organisation's turn in the outbox. Its payload holds ids only, and at send time it carries a link signed with `AUTH_SECRET` and valid for 14 days (`lib/feedbackCertificateClaim.ts`). The link opens a page that changes nothing until the guest confirms. Confirming (`POST /api/feedback/certificate/claim`, the `feedback` bucket per IP, same-origin only) links the anonymous response to the registration and issues the token, and claiming again returns the same certificate. Abuse is bounded the same way for every address: no new link is sent while an earlier one to the same mailbox for the event from the last day is unclaimed, and at most 3 a day per mailbox and event (`certificateMail`).

`POST /api/feedback` refuses cross-site requests and bodies over 128 KB (`413`), applies the `feedback` bucket (8 per minute) per IP and, when an email is sent, per hashed email too. `submitFeedback` then:

1. Finds the published event and its form, and checks `canReachFeedbackForm`.
2. Opens a transaction that takes `SELECT … FOR UPDATE` on the `Event` row and then the `EventFeedbackForm` row, and re-checks that the event is published and the form is open.
3. Validates typed answers against the current fields.
4. In certificate mode, resolves the identity as above and generates the token only for an identified, eligible guest. The current `certificateTemplate` is snapshotted onto the response.
5. Creates the response and answers, then after commit emits the `feedback.submitted` webhook (which carries no answers) and, for a typed email, queues the claim link if allowed.

### Certificates

- **Template** (`certificateTemplateSchema`): a `backgroundKey` plus up to 20 layers. Text layers hold up to 300 characters with merge tags <code v-pre>{{name}}</code>, <code v-pre>{{event}}</code>, <code v-pre>{{eventDate}}</code>, <code v-pre>{{organisation}}</code> and <code v-pre>{{issueDate}}</code>, a font (`serif`, `sans` or `mono`, all DejaVu), size, colour, bold, italic, uppercase, letter spacing and alignment. Image layers hold logos, signatures or seals. Boxes are percentages of the image. Templates in the older single name-area format are upgraded by `upgradeLegacyTemplate`.
- **Uploads**: JPEG, PNG or WebP up to 5 MB, re-encoded by `createSafeWebpDerivative` to **lossy** WebP (quality 90, effort 2) at A4 print size: backgrounds within 3508 px (`CERTIFICATE_BACKGROUND_DERIVATIVE`) and layer images within 2000 px (`CERTIFICATE_ASSET_DERIVATIVE`), never enlarged. They are stored under `organisations/<orgId>/certificate-backgrounds/` and `organisations/<orgId>/certificate-assets/`, and share the `upload` bucket.
- **Ownership**: on save and on preview, `certificateImagesAreOwned` requires every referenced key to be a `image/webp` `Asset` of the same organisation.
- **Preview**: `previewCertificate` renders the exact JPEG on the server and returns a data URL, so fonts and fitting can be checked before saving.
- **Rendering**: a custom design always renders on an A4-at-300-dpi canvas (3508 px on the long side; smaller backgrounds are scaled up for text, larger ones down) as JPEG quality 90. The built-in certificate (when no design was set) fits its title, organisation, name and event line inside its frame, shrinking long text and shortening it with an ellipsis below a minimum size. Dates, including the issue date, use the event's time zone.
- **Bounded image work**: rendering and upload re-encoding take one of two heavy-image slots per process (`withHeavyImageSlot` in `lib/imageWork.ts`, two libvips threads each). Up to 32 jobs wait; beyond that the download answers `503` with `Retry-After`, and an upload says the server is busy. Rendered certificates are cached in process (24 entries, 32 MB, 30 minutes), keyed by everything that goes into the image, so an edited name or design renders anew.
- **Download**: `GET /api/feedback/certificate/:token` validates the token shape, loads the response, and returns `404` unless it has a token and a still-`CONFIRMED` RSVP. Only cache misses count against the `certificateDownload` limit (120 renders a minute per IP), so a venue behind one address is not refused. It renders the snapshotted template with `renderCustomCertificate`, or the built-in certificate. The response is `image/jpeg` with `Cache-Control: private, no-store` and `Referrer-Policy: no-referrer`.

### Post-event PDF report

`GET /api/reports/event/:eventId` and `GET /api/reports/instance/:instanceId` (Node runtime) authorise on one row **before** loading any report data: they return `404` unless the caller is signed in, the event or occurrence has ended (`isReportAvailable`), and the caller is an organisation owner or admin. They then apply the `report` limit (10 an hour per user, `429` with `Retry-After`). The metrics come from `getEventReportMetrics` or `getOccurrenceReportMetrics`, and `createEventReportPdf` draws the sign-up timeline, arrivals by time and device, per-day entry check-ins for events with per-day check-in, programme, speakers and sponsors, answer counts, emails sent, and team. `summariseQuestions` gives per-option counts for choice questions, but typed answers (free text, email, phone, "Other") are only **counted**. Downloads are audited as `EVENT_REPORT_DOWNLOADED` or `EVENT_OCCURRENCE_REPORT_DOWNLOADED`.

### Exports

| Route | Who | Audit |
| --- | --- | --- |
| `/api/exports/events/:eventId/attendees` | Owner, admin, or `MANAGE_REGISTRATIONS` | `ATTENDEE_LIST_EXPORTED` |
| `/api/exports/events/:eventId/attendee-emails` | `canManageRegistrationsFor` | `ATTENDEE_LIST_EXPORTED` |
| `/api/exports/events/:eventId/teams` | `resolveOrganiserEvent` (`lib/core/teams.ts`) | `TEAM_LIST_EXPORTED` |
| `/api/exports/events/:eventId/judging` | `resolveJudgingOrganiser` (`lib/judgingAccess.ts`) | `JUDGING_SUBMISSIONS_EXPORTED`, `JUDGING_SCORES_EXPORTED` |
| `/api/exports/events/:eventId/feedback` | Owner or admin | `FEEDBACK_RESPONSES_EXPORTED` |
| `/api/exports/account` (JSON, not CSV) | The signed-in user, after a sign-in within the last 10 minutes (otherwise `403`; `dataExport` bucket, 5 per hour) | `ACCOUNT_DATA_EXPORTED` |

For the CSV routes, every cell goes through `escapeCsvCell`. It prefixes formula-like values (`=`, `+`, `-` or `@`, even after leading whitespace or control characters) with `'`, and does the same for a sigil after `;` or TAB, because spreadsheet readers that split on those characters start a new cell there. Cells containing `;` or TAB are quoted as well as those with the RFC 4180 characters. `csvByteStream` and `csvStreamResponse` stream rows in bounded batches. On the CSV routes, every denial and every malformed request gets the same empty `404` with `EXPORT_NO_STORE_HEADERS` (`private, no-store`, `no-referrer`, `nosniff`). Audit metadata records filter **names** only (`exportFilterNames`), never search text. The attendee CSV adds one column per day for per-day check-in events, and booking columns for event groups.

### Saved views

The event dashboard's long lists keep filters in the URL. Each surface (`GUESTS_PEOPLE`, `GUESTS_TEAMS`, `JUDGING_SUBMISSIONS`, `JUDGING_RESULTS`, `JUDGING_PROGRESS`) has an allow-list of keys and values in `SURFACE_PARAMS`, including pattern-checked values such as a check-in `day` (`YYYY-MM-DD`) and an event-group `answer`. `sanitizeViewParams` drops unknown keys, unknown values and defaults. A `SavedView` stores a name (up to 60 characters), the params and a `shared` flag, scoped to its organisation, event and surface. The limits are 50 views per user per list (`SAVED_VIEWS_PER_USER_LIMIT`) and 100 views shown in a menu (`SAVED_VIEWS_LIST_LIMIT`). `resolveSavedViewAccess` re-checks the list's own permission on every call. Create, delete, share and unshare are audited (`SAVED_VIEW_*`) with the surface only.

## Invariants

- **Identity and certificate travel together.** The check constraint `EventFeedbackResponse_identity_capability_pair` allows either both `rsvpId` and `certificateToken` to be null, or both to be set. Never write one without the other. `certificateToken` has no schema default.
- **A typed email never identifies a guest.** Only the personal feedback link or the signed-in viewer's own registration links a response. A typed address gets the same answer and timing whatever it matches, and any certificate goes to the registration's own inbox.
- **The form follows the event's audience.** New feedback surfaces must use `canReachFeedbackForm`, and refuse like a missing event.
- **Submission is serialised per event and form.** Keep the `FOR UPDATE` locks on `Event` and `EventFeedbackForm` in `submitFeedback`, so a mode switch cannot interleave with a submission.
- **Answers are snapshots.** `EventFeedbackAnswer` keeps `fieldKey`, `fieldLabel` and the type. The `EventFeedbackAnswer_typed_value` constraint requires exactly the matching value column.
- **Certificate layouts are snapshots.** Edits affect only new submissions. Issued certificates are not revoked when the form mode changes later.
- **Certificate images must belong to the organisation.** Always call `certificateImagesAreOwned` before saving or rendering a template.
- **Heavy image work goes through `lib/imageWork.ts`.** Never call `sharp` for a large render outside a heavy-image slot.
- **Reports and webhooks never copy typed answers**, emails or phone numbers. Reports authorise before loading data.
- **Exports are uncached, audited, and refuse with a bare `404`.** Never return a `403` that confirms the event exists.
- **A saved view never grants access.** Params are re-sanitised on write and on read, and the list re-checks its permission.

## Making changes

- **Add a merge tag.** Extend `certificateMergeTags` and the `MERGE_TAG` pattern in `lib/certificateTemplate.ts`, fill the value in `certificateMergeValues` (`lib/renderCertificate.ts`), and extend `tests/unit/certificate-template.test.ts`.
- **Add a feedback starter template.** Add it to `lib/feedbackTemplates.ts`, widening the `id` union.
- **Add a report section.** Add the metric to `EventReportMetrics` and both loaders in `lib/eventReport.ts`, draw it in `createEventReportPdf`, and keep it aggregate-only. Test in `tests/unit/eventReport.test.ts`.
- **Add an export.** Create `app/api/exports/events/[eventId]/<name>/route.ts`. Use `exportNotFound` for every refusal, `csvStreamResponse` with `exportFilename`, record an audit event with `exportFilterNames`, and add a route test modelled on `tests/unit/attendee-export-route.test.ts`.
- **Add a saved-view filter.** Add the key and choices (or a pattern) to `SURFACE_PARAMS` (and a preset to `VIEW_PRESETS` if useful) in `lib/savedViews.ts`. The server list must compute the filter itself.

## Testing

| File | Covers |
| --- | --- |
| `tests/unit/feedback.test.ts`, `feedback-route.test.ts`, `feedback-form-actions.test.ts`, `event-dashboard-feedback-settings.test.ts` | Validation, modes, route limits, settings actions |
| `tests/integration/feedback.db.test.ts` | Locked submission, constraint, certificate linkage |
| `tests/integration/feedback-audience.db.test.ts`, `feedback-certificates.db.test.ts` | Audience rule, personal links, claim links, checked-in-only switch, mail limits |
| `tests/unit/certificate-template.test.ts`, `certificate-download.test.ts`, `image-work.test.ts` | Layer schema, merge tags, download rules, slots and caches |
| `tests/unit/eventReport.test.ts`, `event-report-route.test.ts` | Metrics and access |
| `tests/unit/csv.test.ts`, `filtered-exports.test.ts`, `attendee-export-route.test.ts`, `feedback-export-route.test.ts` | CSV safety and export guards |
| `tests/unit/saved-views.test.ts`, `saved-views-actions.test.ts`, `tests/integration/saved-views.db.test.ts`, `tests/e2e/saved-views.spec.ts` | Saved views |

```bash
npx vitest run tests/unit/feedback.test.ts tests/unit/certificate-template.test.ts tests/unit/csv.test.ts tests/unit/image-work.test.ts
TEST_DATABASE_URL="postgresql://yuyu:yuyu_dev@localhost:5432/yuyu_test" npm run test:integration -- tests/integration/feedback.db.test.ts tests/integration/feedback-certificates.db.test.ts
```

## Further reading

- [docs/FEATURES.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/FEATURES.md) (Feedback and certificates, Event analytics, Saved views)
- [Analytics](/features/analytics) for the event Analytics tab, organisation analytics and page visits
- [docs/SECURITY.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/SECURITY.md) ("Data privacy" for certificate identity)
- [Storage and media](/features/storage-and-media)
- [Registration and RSVP](/features/registration-and-rsvp)
- [Email and broadcasts](/features/email-and-broadcasts) for the `feedback-certificate` kind
- [Webhooks](/api/webhooks)
