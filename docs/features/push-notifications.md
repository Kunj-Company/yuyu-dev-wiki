# Push notifications

People can turn on notifications in their browser, the installed web app or the Yuyu apps, and hear at once when something changes for them. Push only ever repeats something the person can also see by email or in Yuyu; email keeps arriving as before. There are three channels: **web push** (VAPID), the **Android app** (Firebase Cloud Messaging HTTP v1) and the **iOS app** (APNs with token authentication). All are off until a super admin sets them up.

## Key files

| Path | Role |
| --- | --- |
| `lib/push/settings.ts`, `appSettings.ts`, `secrets.ts`, `lib/core/pushSettings.ts`, `app/actions/push-settings.ts` | Instance settings: the VAPID key pair, the FCM service account, the APNs signing key; encryption with a purpose prefix |
| `lib/core/push.ts`, `app/actions/push.ts` | Devices (subscribe, choose categories, remove) for accounts, ticket holders and the apps; **Send push** |
| `lib/push/categories.ts`, `kinds.ts` | Categories, kinds and text limits (`PUSH_TITLE_MAX = 120`, `PUSH_BODY_MAX = 300`, `EVENT_PUSH_MESSAGE_MAX = 180`) |
| `lib/push/notify.ts`, `queue.ts` | Queueing a notice in the transaction of the change it describes |
| `lib/push/worker.ts` | `runPushDelivery`, `queueApprovalDigests`, `purgePushData` |
| `lib/push/send.ts`, `appTransport.ts`, `webPushCrypto.ts`, `fcm.ts`, `apns.ts` | Delivery per channel |
| `lib/push/endpoint.ts`, `appDevice.ts` | Validating browser endpoints and app device tokens |
| `lib/push/browser.client.ts`, `/sw.js` | The browser side and the service worker |
| `app/account/notifications/page.tsx` | Account → Notifications |
| `components/push/SendPushCard.tsx` | **Send push** on the event's Emails tab |
| `components/super-admin/AppPushSettingsForm.tsx` | The app channel settings |
| `app/api/mobile/v1/me/push-devices/` | Mobile API 1.10.0 |
| `prisma/migrations/20270209080000_push_notifications`, `20270210180000_push_app_channels` | Tables and settings columns. No enum values |

## How it works

### Turning it on

In **Super admin → Settings → Push notifications** (MFA step-up):

- **Web push.** Yuyu generates the VAPID key pair (P-256) itself. The public key is shown (`webPushPublicKey`); the private key is stored only as AES-GCM ciphertext under the domain-separated instance key (`webPushPrivateKeyEncrypted`) and decrypted only by the worker. Then **Turn push notifications on** (`webPushEnabled`). An optional **contact for push services** (`webPushSubject`, `mailto:` or `https:`); blank uses the public base URL when it is https, otherwise the worker sends nothing and the form warns. **Replace key pair** and **Remove key pair** delete every browser device, because a subscription only works with its key. Audited as `WEB_PUSH_SETTINGS_UPDATED`.
- **Android app.** The service account key file of the Firebase project the app is built with. Yuyu keeps `fcmProjectId` (shown) and the account's address and RSA key as ciphertext (`fcmServiceAccountEncrypted`); `token_uri` in the file is ignored. Switch `fcmEnabled`.
- **iOS app.** Team ID, Key ID, bundle ID (shown), the `.p8` signing key (`apnsPrivateKeyEncrypted`; a blank key keeps the saved one only while the Team ID and Key ID are unchanged), and **Apple's development service** (`apnsSandbox`) for Xcode builds. Switch `apnsEnabled`.
- A device token belongs to one Firebase project, or one bundle ID and APNs environment, so saving a different one, or removing the credentials, deletes that platform's phones. App channel changes are audited as `APP_PUSH_SETTINGS_UPDATED` with the channel, identifiers and devices removed, never a key.

Push is **on** when any channel is: notices are queued (only for devices of channels that are on), Account → Notifications opens, and organisers see **Send push**. Browsers can subscribe only while web push is on.

### Data

**`PushSubscription`**: one browser or phone with exactly one owner (CHECK `PushSubscription_one_owner`).

| Column | Notes |
| --- | --- |
| `userId` or `rsvpId` | An account, or one registration of a guest without an account (from the ticket page). Cascades |
| `mobileSessionId` | The app session that registered a phone; cascades, so signing the app out deletes the device. App platforms and accounts only (CHECK `PushSubscription_app_session`) |
| `platform` | `web`, `android` or `ios` (CHECK) |
| `endpointEncrypted` | The endpoint with its `p256dh` and `auth` keys, or the FCM/APNs device token, as AES-GCM ciphertext with a purpose prefix. A bearer value |
| `endpointHash` | Hex SHA-256 of the endpoint, or of `<platform>:<token>` (CHECK on shape). Unique per owner; finds a re-subscription |
| `sessionVersion` | The account's `sessionVersion` when subscribed. After **Sign out everywhere**, a password change and similar, the device gets nothing and is not listed |
| `mutedCategories` | Categories this device turned off (CHECK: known ones only) |
| `label` | "Firefox on Android", or the app's device name and app; never a version string |
| `lastSuccessAt`, `failureCount` | Delivery state |

At most 20 devices per account and 5 per ticket (the oldest go first).

**`PushMessage`**: the queue, one row per notification and device, outside the email outbox and its send rate. `organisationId` (no foreign key, for turn-taking), `kind` and `category` (CHECKs), `title` and `body` (CHECK `PushMessage_text_length`), `url` (CHECK `PushMessage_site_path`: a path on this site, never absolute or protocol-relative, never a bearer link), `dedupeKey` (unique per device), the `OutboxStatus` delivery columns, and `expiresAt`.

### Categories and what is pushed

Categories are chosen **per device**, separately from email preferences, and every one can be turned off:

| Category | Means |
| --- | --- |
| `essential` | Your registrations: approved or off the waitlist, an event cancelled or moved, a starred session moved or running late |
| `event_messages` | Messages from organisers (**Send push**) |
| `org_announcements` | Organisations you follow: a new event announced |
| `organiser` | For organisers: new sign-ups waiting for approval |

A ticket-page device offers only `essential` and `event_messages`.

| Kind | When | Who |
| --- | --- | --- |
| `registration-approved` | Wherever the registration status email is queued (approvals, team approvals, waitlist promotions) | The registration's account and its ticket-page devices |
| `event-cancelled` | A live event set to Cancelled (`updateEvent`) | Everyone confirmed, waitlisted or pending |
| `event-moved` | A live, not-ended event's start, end, place or online switch changes, once per save that changes them | The same |
| `session-moved` | A starred, published session of a live event moves or runs late before it starts (an edit, or a live delay on web or mobile, carried to later sessions of the track) | Registrations that starred it |
| `event-message` | **Send push** | The chosen guests |
| `follower-new-event` | An organiser announces an event to followers | Confirmed followers with an account |
| `approval-digest` | At most once an hour per live event with new pending sign-ups | Holders of `guests.manage` or `events.manage` (owners, admins, custom roles) and co-organisers with **Manage registrations** |

Every notice is queued in the transaction of the change it describes (`lib/push/notify.ts`), only while push is on, only to devices that take its category and whose account has not signed out everywhere since or asked to be deleted. A browser that is both an account's and a ticket's device gets one copy. The digest counts registrations only, never names; one replica claims each hour through the `push-approval-digest` row of `OperationalHeartbeat`.

### Send push

On the event's **Emails** tab: `guests.email` in the organisation (a co-organiser grant is not enough, as for broadcasts). The organiser picks guests by status and writes up to 180 characters of plain text; the title is the event's title and the link its public page, which the organiser cannot change. The card shows how many devices it reaches first; each press carries an idempotency key. Rate limit `eventPush` (10 an hour per organiser); audited as `EVENT_PUSH_QUEUED` with the device count and filters, never the text.

### Delivery

`runPushDelivery` (`lib/push/worker.ts`) runs every minute on its own timer beside the email drain, and in `POST /api/internal/outbox`:

- Claims due rows with `FOR UPDATE SKIP LOCKED` under a five-minute lease, taking turns between organisations (`DeliveryTurn`, queue `push`). Only rows of devices whose channel is on are claimed. Ten sends at a time, 100 per batch, at most 30 seconds per pass.
- At delivery a message is dropped when its device has turned the category off or the account signed out everywhere or asked to be deleted, and failed when it expired.
- **Web push**: encrypted to the browser's key (RFC 8291, `aes128gcm`) and signed with VAPID (RFC 8292, ES256, 12-hour tokens), on Node's crypto only (`lib/push/webPushCrypto.ts`). `TTL` is the time left; `essential` goes with `Urgency: high`.
- **FCM**: an OAuth access token from `oauth2.googleapis.com` (scope `firebase.messaging`, cached), then one `POST` per message to `fcm.googleapis.com/v1/projects/<project>/messages:send` with `data` (`url`, `kind`, `tag`), `android.priority` and `android.ttl`. No redirects, 10-second timeout.
- **APNs**: one HTTP/2 connection per pass to `api.push.apple.com` (or the sandbox), an ES256 provider token reused for 50 minutes, `apns-topic` (the bundle ID), `apns-push-type: alert`, `apns-priority` and `apns-expiration`.
- Gone answers (`404`/`410`, FCM `UNREGISTERED`) delete the device; `429` and `5xx` retry (30 s, 2 m, 10 m, 30 m, or `Retry-After`; `PUSH_MAX_ATTEMPTS = 5`); five final failures in a row delete the device. A failure caused by our own credentials or settings (`channelFault`, such as a web push `401`/`403` or a refused APNs provider token) fails the message without counting toward deleting devices, so a configuration mistake never wipes every phone. Only FCM's error code or Apple's `reason` is kept in `lastError`.

Clean-up (`purgePushData`, called from `purgeExpiredOperationalData` in `lib/retention.ts` on every scheduler pass): sent and failed rows after 7 days, pending rows past expiry, ticket-page devices 7 days after their event, account devices left stale by a session change for 30 days, and phones whose app session was revoked or can no longer be refreshed.

### Where people turn it on

- **Account → Notifications** (`/account/notifications`): **Turn on notifications** in this browser, and every device of the account with its categories and **Remove**.
- **Ticket page**, for a guest without an account while the registration is not declined and the event has not ended. A ticket that belongs to an account points to Account → Notifications.
- The browser asks for permission only after the button is pressed. On iPhone and iPad, web push needs the site added to the Home Screen.
- Signing out removes the account's device in this browser (`lib/signOut.client.ts`, best effort).
- The service worker (`/sw.js`, scope `/`) opens only a path on this site; anything else opens the home page.

### The Yuyu apps (mobile API 1.10.0)

| Route | What it does |
| --- | --- |
| `GET /api/mobile/v1/me/push-devices` | Which app channels are on, the categories and their wording, and the account's devices with `thisApp` marking this session's phone. Never an endpoint or token |
| `POST /api/mobile/v1/me/push-devices` | Registers this phone: `platform`, `token`, optional `deviceName`. Idempotent for the same token; a new token from the same session replaces the old one; a token another account registered moves to this one. `409 CONFLICT` when the platform's channel is off |
| `PATCH /api/mobile/v1/me/push-devices/{deviceId}` | Sets the categories a device turned off |
| `DELETE /api/mobile/v1/me/push-devices/{deviceId}` | Removes a device |

Each acts on the caller's own devices only (anyone else's is `NOT_FOUND`). Changes use the `pushDevice` limit beside the mobile API's own, and are not audited (personal preferences). The tap target is `data.url` on Android and the top-level `url` on iOS; `tag` is the notification id, so a repeat replaces rather than stacks. See [Mobile API](/api/mobile-api).

### Rate limits

| Bucket | Limit |
| --- | --- |
| `pushDevice` | 30 a minute per account or per ticket |
| `pushDeviceIp` | 3,000 a minute per client address, for ticket holders (venue-sized) |
| `eventPush` | 10 an hour per organiser |

## Invariants

- **Endpoints are input.** A browser endpoint must be on a known push service host (`lib/push/endpoint.ts`: `fcm.googleapis.com`, `android.googleapis.com`, `updates.push.services.mozilla.com`, `web.push.apple.com`, hosts under `.push.apple.com` and `.notify.windows.com`), over HTTPS on the default port, without credentials. Checked on subscribe and before every send; no redirects; 10-second timeout; the response body is never read. App tokens are checked for their platform's shape before they are stored or placed in a request path.
- **Endpoints, device tokens and channel credentials are bearer secrets**: encrypted at rest, never returned to a browser or app, never logged, audited or exported. Devices are named by id.
- **Payloads carry short text and a site path, never a token.** The database refuses any other link.
- **Ownership follows the account and the app session.** A browser another account subscribed becomes the new account's; a phone is deleted when its app session ends. A phone's app token registered by another account is handed over in the same way, on purpose: the token belongs to the app install or browser, not the person, so after someone else signs in to the app (the earlier account's sign-out may never have reached the server) the phone must stop showing the earlier account's notices. Refusing the new account would keep sending them there. Taking a token over needs the token itself and a live app session of the new account (`lib/core/push.ts`, `docs/PUSH_NOTIFICATIONS.md`).
- **No enum values**, so an image-only rollback stays possible.

## Testing

| Test | Covers |
| --- | --- |
| `tests/unit/push-notifications.test.ts`, `push-app-channels.test.ts` | Encryption against RFC 8291's example, VAPID, endpoint and token checks, FCM and APNs answers |
| `tests/integration/push-notifications.db.test.ts`, `push-mobile.db.test.ts` | Queueing per kind, categories, the worker, clean-up, the mobile routes |
| `tests/e2e/push-notifications.spec.ts`, `push-app-settings.spec.ts` | Settings, subscribing, Send push |

## Further reading

- [PUSH_NOTIFICATIONS.md](https://github.com/twilighty-abhi/yuyu/blob/main/docs/PUSH_NOTIFICATIONS.md)
- [Background jobs](/architecture/background-jobs), [Mobile API](/api/mobile-api), [Super admin](/features/super-admin)
