# Wallet passes

Guests can keep a confirmed ticket, or an event-group pass, in Apple Wallet or Google Wallet. Passes are built on request from the ticket (version 1, static). When a super admin turns on **live updates** (version 2), passes handed out from then on update themselves when the event's time or place changes, and are voided when the ticket is cancelled or used at the door.

Three switches must all be on before a guest sees a button: the super admin has set up at least one wallet, the organisation turned on **Offer wallet passes**, and the ticket is eligible. With no wallet set up, nothing changes anywhere.

## Key files

| Path | Role |
| --- | --- |
| `lib/wallet/source.ts` | `ticketWalletEligible` and the loaders that turn a ticket or pass token into `WalletPassContent` |
| `lib/wallet/apple.ts`, `cms.ts`, `zip.ts` | The `.pkpass`: `pass.json`, PNG images, `manifest.json` (SHA-1 digests), a detached CMS signature (SHA-256, signed attributes, the pass certificate and the WWDR intermediate) and the zip. Node's `crypto` and `zlib` only |
| `lib/wallet/google.ts` | The "Save to Google Wallet" JWT (RS256 with the service account key, signed with `jose`) holding an event ticket class and object |
| `lib/wallet/images.ts`, `app/api/wallet/images/` | PNG renditions of public event covers and organisation logos for Google's image fetcher |
| `lib/wallet/settings.ts`, `credentials.ts`, `lib/core/walletSettings.ts`, `app/actions/wallet-settings.ts` | Instance credentials (super admin) |
| `lib/core/organisationWallet.ts` | `setOrganisationWalletPasses`, `getOrganisationWalletAvailability` |
| `lib/wallet/live.ts` | Recording a live pass (`WalletPass`) and its authentication tokens |
| `lib/wallet/updates.ts` | The update worker (`runWalletUpdates`) |
| `lib/wallet/apns.ts`, `googleApi.ts` | Apple pass pushes over HTTP/2 and Google class/object patches |
| `lib/wallet/webService.ts`, `app/api/wallet/apple/v1/` | The PassKit web service Apple devices call |
| `lib/wallet/pushTokens.ts` | Encrypting Apple device push tokens |
| `prisma/migrations/20270201140000_wallet_passes`, `20270205153140_wallet_pass_updates` | Settings columns, venue coordinates, the live-update tables and triggers |

## How it works

### Who gets a pass

`ticketWalletEligible` (shared by the ticket page and the routes) requires all of:

- the event's or series' organisation turned wallet passes on (`Organisation.walletPassesEnabled`, default off);
- a `CONFIRMED` registration that is an ordinary ticket (an event-group pass registration uses its pass instead);
- an event or series that is not cancelled;
- not yet used at the door, unless the event checks guests in each day ([Per-day check-in](/features/daily-check-in)).

An event-group pass gets one wallet pass when it has at least one confirmed place at an event that isn't cancelled; its QR is the pass scan code. Every child has their own ticket or pass, so their own wallet pass. A crew ticket says so on the pass.

The buttons appear on the ticket page, the pass page (`/pass/:viewToken`), the confirmation email (including each confirmed child's ticket in a parent's email) and the crew ticket email.

### Routes

| Route | Credential | Answer |
| --- | --- | --- |
| `GET /api/ticket/:token/wallet/apple` | Ticket token in the path | A signed `.pkpass` |
| `GET /api/ticket/:token/wallet/google` | Ticket token in the path | `303` to Google's save link |
| `GET /api/pass/:viewToken/wallet/apple` and `/google` | Pass view token in the path | The same for a group pass |
| `GET /api/wallet/images/:variant/<key>.png` | None | A public cover or logo rendition |
| `/api/wallet/apple/v1/…` | A live pass's authentication token | The PassKit web service (below) |

- Every refusal (unknown or malformed token, an ineligible ticket, an organisation with passes off, an unknown or unconfigured provider) is the same plain `404`.
- `Cache-Control: private, no-store`, `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex`.
- Rate limits per client address: `walletPass` 60 a minute, `walletImage` 120 a minute.
- Credentials that can't be decrypted (a changed `MFA_ENCRYPTION_KEY`) or a signing failure give a plain `503` and a redacted operational alert with `source: wallet`, never the token.
- The image route accepts only event-cover and organisation-logo derivatives (files `/api/uploads` already serves publicly) and renders them under the shared heavy-image slots.

### Organisation switch

**Settings → Wallet passes → Offer wallet passes**, for `org.settings` holders. `setOrganisationWalletPasses` validates, rate limits, checks the membership and records `ORGANISATION_WALLET_PASSES_UPDATED` (`{ enabled }`). Every surface reads the flag per request, so turning it off hides the buttons and refuses new passes at once. Passes already on phones still scan, because they carry the same QR value as the ticket page.

### Instance settings

Super admin → Settings → **Wallet passes** (MFA step-up):

| Provider | Entered | Stored |
| --- | --- | --- |
| Apple Wallet | Pass type ID, team ID, the Pass Type ID certificate (PEM), its private key (PEM, optional passphrase), the Apple WWDR intermediate (PEM) | `appleWalletPassTypeId`, `appleWalletTeamId`, `appleWalletCertExpiresAt` in plain columns; certificate, key and WWDR as one AES-GCM ciphertext in `appleWalletKeysEncrypted`. The passphrase is used once and not kept |
| Google Wallet | Issuer ID and the service account key file (JSON) | `googleWalletIssuerId`, `googleWalletAccountEmail`; only the account's address and private key are kept, in `googleWalletKeyEncrypted` |

On save the server checks the Apple key belongs to the certificate, that WWDR issued it, that it is current, and that its UID and OU match the pass type and team IDs. The ciphertexts use the domain-separated instance key (`lib/instanceConfigSecrets.ts`). The form is write-only. An expired Apple certificate hides the Apple button until a new one is saved. Audited as `WALLET_SETTINGS_UPDATED` (provider and identifiers only) and `WALLET_SETTINGS_REMOVED`.

### Venue coordinates

`Event.latitude` and `Event.longitude` (both or neither, CHECK `Event_venue_coordinates`) are set in **Details → Venue coordinates**. They are optional, cleared for online events, copied when an event is cloned, not part of any public page or API, and used only for wallet pass locations (Apple suggests the pass near the venue). A group pass lists up to ten of its confirmed events' coordinates.

### Static passes

- Apple: an event ticket with `sharingProhibited`, relevant dates, up to 10 locations and the QR barcode; no `webServiceURL`, so it never calls back. Adding it again replaces the old copy (same serial number).
- Google: class and object ids are `<issuer>.yuyu-…-<id>-<digest of the shown details>`, so a changed event is saved as a new pass. Ids never carry the QR value. Yuyu makes no call to Google; the guest's browser opens the save link.

### Live updates

A super admin turns on **Keep wallet passes up to date** (`InstanceSetting.walletLiveUpdatesEnabled`, audited as `WALLET_LIVE_UPDATES_UPDATED`). Only passes handed out while it is on update; earlier ones stay static. An organisation that turns passes off gets no new passes and no more updates.

| Change | Apple Wallet | Google Wallet |
| --- | --- | --- |
| Time, date, time zone, place, online/in person, coordinates, title, cover, colour, organisation name or logo, holder's name, a group pass's places | Push; the device downloads the new pass (date, time and venue changes show a lock-screen message) | Class and object patched |
| Registration cancelled, declined, waitlisted or deleted; event, series or every place of a group pass cancelled | Pass voided ("Cancelled", no QR) | Object `INACTIVE` |
| Ticket used at check-in (single-use events only) | Pass voided ("Checked in", no QR) | Object `COMPLETED` |

**Recording.** A download while live updates are on upserts one `WalletPass` per ticket or group pass (serial `ticket-<rsvpId>` or `pass-<passId>`) with the source link, the event, series or group key, a snapshot of the title, dates and time zone, `contentVersion` (a digest of what the pass shows), `deliveredVersion` and `changedAt`. A live Apple pass gets `webServiceURL = <NEXT_PUBLIC_BASE_URL>/api/wallet/apple` and a fresh random 256-bit `authenticationToken` per download, stored only as a SHA-256 digest in `WalletPassToken` (the newest ten per pass stay valid). Apple needs https, so without a public https address Apple passes stay static. A live Google save link uses stable ids (`<issuer>.yuyu-live-ticket-<rsvpId>`, class `<issuer>.yuyu-live-e-<eventId>` and so on).

**Change triggers.** The trigger function `wallet_pass_mark_changed` marks matching `WalletPass` rows due (`refreshAt`) after a shown column changes on `RSVP`, `Event`, `EventPage`, `EventInstance`, `EventSeries`, `EventGroup`, `Organisation` and `Pass`. A deleted registration or group pass clears the row's link (`ON DELETE SET NULL`) and a `BEFORE UPDATE` trigger on `WalletPass` marks it due, so a cancellation is delivered as a voided pass built from the snapshot. The triggers only write `WalletPass`, catch every error (logged as a SQLSTATE warning) and never fail the original write.

**Worker** (`lib/wallet/updates.ts`). Runs every minute on its own timer beside the outbox drain, and in `POST /api/internal/outbox`, only while the switch is on:

- Claims due rows with `FOR UPDATE SKIP LOCKED` under a five-minute lease, rebuilds each pass and compares a digest (status included). Only a real change moves `changedAt` and is delivered. The digests also carry a constant that says which kind of value the QR holds (`TICKET_QR_GENERATION` in `lib/wallet/content.ts`, never the value): migration `20270212070000_ticket_scan_code` marks the live passes of confirmed registrations due, and the worker delivers each one again, once, with the check-in code in its barcode, at this same pace.
- Apple: an empty push to each registered device over HTTP/2 to `api.push.apple.com`, with the pass type certificate as the TLS client certificate and the pass type ID as topic. Apple's "gone" answers delete the registration. Pushes are paced at 120 devices per run, so a large event's phones (sharing a venue address) stay under the web service's per-address limit.
- Google: a PATCH of the class (once per class per run) and the object, with a service-account access token (scope `wallet_object.issuer`). A voided object is patched with its state and its stored QR value cleared, so the check-in value is never sent again.
- A 40-second budget per run. Network errors, 429 and 5xx retry after 1 min, 5 min, 15 min, 1 h and 3 h (six attempts), then give up with one warning. A refused certificate, topic or Google permission raises one redacted alert per run.

**PassKit web service** (`/api/wallet/apple/v1/`):

| Route | Credential | Answer |
| --- | --- | --- |
| `POST devices/:device/registrations/:passType/:serial` | `Authorization: ApplePass <token>` of that serial | `201` new, `200` known; body `{ pushToken }` (4 KB cap) |
| `DELETE devices/:device/registrations/:passType/:serial` | The same | `200` |
| `GET devices/:device/registrations/:passType?passesUpdatedSince=<tag>` | None (Apple sends none) | `200 { serialNumbers, lastUpdated }` or `204` |
| `GET passes/:passType/:serial` | The same as `POST` | The pass with `Last-Modified`, or `304` |
| `POST log` | None | `200`; the body is read and discarded, never logged |

With live updates off, Apple not set up, another pass type, a malformed path, a wrong token or an organisation with passes off, the answer is the same `401` (`204` for the serials list). At most ten devices per pass. Rate limit `walletService`, 300 a minute per client address.

### Live-update data

| Table | Holds | Gone when |
| --- | --- | --- |
| `WalletPass` | Serial number, source link, event/series/group key, title, dates, time zone, version digests, `changedAt`, retry state | 30 days after the event ends (`lib/retention.ts`), when its registration is anonymised, or with its organisation |
| `WalletPassToken` | SHA-256 digests of authentication tokens, last use | With its pass; beyond the newest ten |
| `WalletDeviceRegistration` | Wallet's device library id and the push token, AES-GCM encrypted under the instance key with a purpose prefix | When the device unregisters, Apple reports it gone, or with its pass |

None is in the personal export.

### Operating it

- Allow outbound HTTPS to `api.push.apple.com:443`, `oauth2.googleapis.com` and `walletobjects.googleapis.com`.
- The Google service account must be allowed to manage the issuer's passes, with the Google Wallet API enabled in its Cloud project.
- Removing a provider's credentials stops its deliveries; turning the switch off stops the worker and the web service and keeps the rows until they expire.

## Invariants

- **The QR value is the same as on the ticket page**: the registration's check-in code (`badgeQrValue`), or the pass scan code for an event-group pass, never the ticket token that the wallet route takes in its path. Never log, audit or put it in a webhook, an error, an identifier or any URL but the guest's own save link. A voided Google object has its barcode cleared.
- **Passes saved before check-in codes existed** hold the ticket token in their barcode; check-in accepts both. With live updates on they are refreshed once by the update worker. With live updates off, an Apple pass keeps its barcode until the guest adds it again from the ticket page, and a Google pass saved again gets a new object with the check-in code (its id includes the digest).
- **Every refusal looks the same** (`404` on the pass routes, `401` on the web service).
- **Credentials are write-only and encrypted.** Authentication tokens are stored as digests only.
- **Triggers never fail the write that fired them.**
- **No new dependencies**: CMS, ZIP and JWT use Node's `crypto`, `zlib` and the existing `jose`.

## Testing

| Test | Covers |
| --- | --- |
| `tests/unit/wallet-passes.test.ts`, `wallet-test-certificates.test.ts`, `wallet-email.test.ts` | Pass content, signing, the Google JWT, eligibility, email buttons |
| `tests/unit/wallet-pass-updates.test.ts` | Digests, retries, the web service's answers |
| `tests/integration/wallet-passes.db.test.ts`, `wallet-pass-updates.db.test.ts` | Routes, switches, the triggers, the worker, retention |
| `tests/e2e/wallet-passes.spec.ts` | Buttons and downloads end to end |

## Further reading

- [WALLET_PASSES.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/WALLET_PASSES.md)
- [Tickets & check-in](/features/tickets-and-check-in), [Background jobs](/architecture/background-jobs), [Super admin](/features/super-admin)
